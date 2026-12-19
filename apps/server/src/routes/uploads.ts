import type { FastifyInstance } from 'fastify';
import { createReadStream, existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { requireAuth, requireOrg, can, tokenFromRequest, userForToken } from '../auth.ts';
import { all, one, run, now } from '../db.ts';
import { saveUpload, INLINE_TYPES } from '../files.ts';
import { config } from '../config.ts';
import { bad, conflict, forbidden, notFound, unauthorized } from '../errors.ts';
import { parse, z, idParam } from '../validate.ts';
import { emitTo } from '../realtime.ts';
import { decryptFileStream } from '../seal.ts';

export default async function (app: FastifyInstance) {
  app.post('/api/uploads', { preHandler: requireAuth }, async (req) => {
    const part = await req.file();
    if (!part) throw bad('No file');
    return saveUpload(part, req.user.id, { imageOnly: (req.query as any).image === '1', e2ee: (req.query as any).e2ee === '1' });
  });

  // Files need a signed-in session. Uploaded paths are random, but we still check.
  app.get('/files/:dir/:name', async (req, reply) => {
    if (!userForToken(tokenFromRequest(req.headers, req.cookies) ?? (req.query as any).t ?? null)) throw unauthorized();
    const { dir, name } = req.params as { dir: string; name: string };
    if (!/^[\w-]+$/.test(dir)) throw notFound();
    const rel = `${dir}/${encodeURIComponent(name)}`;
    const f = one('SELECT * FROM files WHERE path = ?', rel);
    const p = normalize(join(config.uploadsDir, dir, name));
    if (!f || !p.startsWith(config.uploadsDir) || !existsSync(p)) throw notFound();
    const inline = INLINE_TYPES.test(f.mime);
    reply.header('Content-Type', inline ? f.mime : 'application/octet-stream');
    reply.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    // private: never stored by Cloudflare or any other shared cache.
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    reply.header('Accept-Ranges', 'bytes');
    // Range requests (Safari and iOS need these for audio and video).
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    let range: { start: number; end: number } | undefined;
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : f.size - Number(m[2]);
      let end = m[1] && m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
      start = Math.max(0, start);
      if (start > end || start >= f.size) { reply.header('Content-Range', `bytes */${f.size}`); return reply.code(416).send(); }
      range = { start, end };
      reply.code(206).header('Content-Range', `bytes ${start}-${end}/${f.size}`);
    }
    reply.header('Content-Length', range ? range.end - range.start + 1 : f.size);
    if (f.enc) return reply.send(await decryptFileStream(p, range));
    return reply.send(createReadStream(p, range));
  });

  // ---- custom emoji ----
  app.get('/api/orgs/:id/emoji', { preHandler: requireAuth }, async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    return all('SELECT id, org_id, name, url, created_by FROM custom_emoji WHERE org_id = ? ORDER BY name', id)
      .map((e) => ({ id: e.id, orgId: e.org_id, name: e.name, url: e.url, createdBy: e.created_by }));
  });

  app.post('/api/orgs/:id/emoji', { preHandler: requireAuth }, async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    let name = '';
    let saved: Awaited<ReturnType<typeof saveUpload>> | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'field' && part.fieldname === 'name') name = String(part.value).trim().toLowerCase().replace(/^:|:$/g, '');
      else if (part.type === 'file') {
        if (!name) throw bad('Send the name field before the file');
        if (!/^[a-z0-9_+-]{1,32}$/.test(name)) throw bad('Emoji names use lowercase letters, numbers, - _ and +');
        if (one('SELECT 1 FROM custom_emoji WHERE org_id = ? AND name = ?', id, name)) throw conflict(`:${name}: already exists`);
        saved = await saveUpload(part, req.user.id, { imageOnly: true });
        if (saved.size > 1024 * 1024) throw bad('Emoji images must be under 1 MB');
      }
    }
    if (!saved) throw bad('No image');
    const { id: eid } = run('INSERT INTO custom_emoji (org_id, name, url, created_by, created_at) VALUES (?,?,?,?,?)', id, name, saved.url, req.user.id, now());
    emitTo(all<{ user_id: number }>('SELECT user_id FROM org_members WHERE org_id = ?', id).map((r) => r.user_id), 'emoji:update', { orgId: id });
    return { id: eid, orgId: id, name, url: saved.url, createdBy: req.user.id };
  });

  app.delete('/api/orgs/:id/emoji/:emojiId', { preHandler: requireAuth }, async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    const e = one('SELECT * FROM custom_emoji WHERE id = ? AND org_id = ?', Number((req.params as any).emojiId), id);
    if (!e) throw notFound();
    if (e.created_by !== req.user.id && !can(id, req.user.id, 'moderation')) throw forbidden();
    run('DELETE FROM custom_emoji WHERE id = ?', e.id);
    emitTo(all<{ user_id: number }>('SELECT user_id FROM org_members WHERE org_id = ?', id).map((r) => r.user_id), 'emoji:update', { orgId: id });
    return { ok: true };
  });

  void z;
}
