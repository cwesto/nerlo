// Link previews. Fetches Open Graph tags for the first few links in a message.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { URL_RE, type Embed } from '@hearth/shared';
import { run } from './db.ts';
import { config } from './config.ts';

const cache = new Map<string, { at: number; embed: Embed | null }>();

function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const l = ip.toLowerCase();
    if (l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80')) return true;
    if (l.startsWith('::ffff:')) return isPrivateAddress(l.slice(7));
    return false;
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

async function safeUrl(raw: string): Promise<URL | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  try {
    const addrs = await lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return null;
  } catch { return null; }
  return u;
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").trim();

function meta(html: string, keys: string[]): string | undefined {
  for (const k of keys) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*>`, 'i');
    const tag = html.match(re)?.[0];
    const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
    if (content) return decode(content);
  }
}

export async function fetchEmbed(raw: string): Promise<Embed | null> {
  const hit = cache.get(raw);
  if (hit && Date.now() - hit.at < 3600e3) return hit.embed;
  let embed: Embed | null = null;
  try {
    let url = await safeUrl(raw);
    // Follow redirects by hand so every hop is checked against private addresses.
    for (let hop = 0; url && hop < 4; hop++) {
      const res = await fetch(url, {
        redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; HearthBot/1.0; link preview)', accept: 'text/html' },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        url = await safeUrl(new URL(res.headers.get('location')!, url).toString());
        continue;
      }
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) break;
      const reader = res.body!.getReader();
      let html = ''; const dec = new TextDecoder();
      while (html.length < 300_000) {
        const { done, value } = await reader.read();
        if (done) break;
        html += dec.decode(value, { stream: true });
        if (/<\/head>/i.test(html)) break;
      }
      reader.cancel().catch(() => {});
      const title = meta(html, ['og:title', 'twitter:title']) ?? decode(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? '');
      if (!title) break;
      let image = meta(html, ['og:image', 'twitter:image']);
      if (image) { try { image = new URL(image, url).toString(); if (!image.startsWith('https://')) image = undefined; } catch { image = undefined; } }
      embed = {
        url: raw, title: title.slice(0, 200), description: meta(html, ['og:description', 'description', 'twitter:description'])?.slice(0, 400),
        image, siteName: meta(html, ['og:site_name']) ?? url.hostname.replace(/^www\./, ''),
      };
      break;
    }
  } catch {}
  cache.set(raw, { at: Date.now(), embed });
  return embed;
}

export async function unfurlMessage(id: number, body: string) {
  if (!config.unfurl) return;
  // Skip links inside code.
  const text = body.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  const urls = [...new Set(text.match(URL_RE) ?? [])].slice(0, 3);
  if (!urls.length) return;
  const embeds = (await Promise.all(urls.map(fetchEmbed))).filter(Boolean) as Embed[];
  if (!embeds.length) return;
  run('UPDATE messages SET embeds = ? WHERE id = ? AND deleted = 0', JSON.stringify(embeds), id);
  const { broadcastMessageUpdate } = await import('./messaging.ts');
  broadcastMessageUpdate(id);
}
