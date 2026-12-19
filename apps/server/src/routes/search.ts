import type { FastifyInstance } from 'fastify';
import { all } from '../db.ts';
import { requireAuth, requireOrg } from '../auth.ts';
import { serializeMessages } from '../model.ts';
import { parse, z, idParam } from '../validate.ts';

/** Turn user input into a safe FTS5 query: each word becomes a quoted prefix term. */
function ftsQuery(q: string) {
  return q.replace(/["*^():]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 12).map((w) => `"${w}"*`).join(' ');
}

export default async function (app: FastifyInstance) {
  app.get('/api/orgs/:id/search', { preHandler: requireAuth }, async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    const q = parse(z.object({ q: z.string().max(200).default(''), channelId: z.coerce.number().int().optional(), from: z.coerce.number().int().optional() }), req.query);
    // Filters: in:#channel and from:@user are resolved client-side into channelId / from.
    const match = ftsQuery(q.q);
    if (!match) return { messages: [] };
    const params: any[] = [match, id, req.user.id];
    let extra = '';
    if (q.channelId) { extra += ' AND m.channel_id = ?'; params.push(q.channelId); }
    if (q.from) { extra += ' AND m.user_id = ?'; params.push(q.from); }
    const rows = all(`SELECT m.*
      FROM messages_fts f JOIN messages m ON m.id = f.rowid JOIN channels c ON c.id = m.channel_id
      WHERE messages_fts MATCH ? AND c.org_id = ? AND m.deleted = 0
        AND ((c.kind = 'channel' AND c.is_private = 0) OR c.id IN (SELECT channel_id FROM channel_members WHERE user_id = ?)) ${extra}
      ORDER BY rank LIMIT 50`, ...params);
    const msgs = serializeMessages(rows);
    const terms = q.q.toLowerCase().replace(/["*^():]/g, ' ').split(/\s+/).filter(Boolean);
    return { messages: msgs.map((m) => ({ ...m, snippet: snippet([m.body, m.poll?.question, m.forward?.body].filter(Boolean).join(' '), terms) })) };
  });
}

/** A short excerpt around the first matching word, with matches wrapped in \u0002…\u0003 for the client to highlight. */
export function snippet(text: string, terms: string[], width = 160): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms) { const i = lower.search(new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)); if (i >= 0 && (at < 0 || i < at)) at = i; }
  const start = Math.max(0, at < 0 ? 0 : at - Math.floor(width / 3));
  let out = text.slice(start, start + width);
  if (start > 0) out = '…' + out.replace(/^\S*\s/, '');
  if (start + width < text.length) out = out.replace(/\s\S*$/, '') + '…';
  if (!terms.length) return out;
  const re = new RegExp(`\\b(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[\\p{L}\\p{N}_]*`, 'giu');
  return out.replace(re, (m) => `\u0002${m}\u0003`);
}
