import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { join, extname, basename } from 'node:path';
import type { MultipartFile } from '@fastify/multipart';
import { config } from './config.ts';
import { run, now } from './db.ts';
import { bad } from './errors.ts';
import { encryptFile } from './seal.ts';
import type { Attachment } from '@hearth/shared';

export function safeName(name: string) {
  const n = basename(name).replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').slice(-120);
  return n || 'file';
}

/** Read width/height from PNG, GIF, JPEG or WebP headers. */
async function imageSize(path: string): Promise<{ width: number; height: number } | null> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const b = buf.subarray(0, bytesRead);
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') { const v = b.readUInt32LE(21); return { width: 1 + (v & 0x3fff), height: 1 + ((v >> 14) & 0x3fff) }; }
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const marker = b[i + 1];
        const len = b.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
        i += 2 + len;
      }
    }
  } finally { await fh.close(); }
  return null;
}

export async function saveUpload(part: MultipartFile, userId: number, opts: { imageOnly?: boolean; e2ee?: boolean } = {}): Promise<Attachment> {
  // End-to-end encrypted uploads are opaque to the server: no real name, type or dimensions.
  const name = opts.e2ee ? 'encrypted.bin' : safeName(part.filename);
  const mime = opts.e2ee ? 'application/octet-stream' : part.mimetype || 'application/octet-stream';
  if (opts.imageOnly && !/^image\/(png|jpeg|gif|webp)$/.test(mime)) throw bad('Upload a PNG, JPEG, GIF or WebP image');
  const dir = randomBytes(12).toString('base64url');
  await mkdir(join(config.uploadsDir, dir), { recursive: true });
  const dest = join(config.uploadsDir, dir, name);
  const tmp = `${dest}.part`;
  await pipeline(part.file, createWriteStream(tmp));
  if (part.file.truncated) { await unlink(tmp).catch(() => {}); throw bad(`Files can be at most ${config.maxUploadMb} MB`); }
  const { size } = await stat(tmp);
  const dims = mime.startsWith('image/') ? await imageSize(tmp).catch(() => null) : null;
  if (opts.imageOnly && !dims) { await unlink(tmp).catch(() => {}); throw bad('That image could not be read'); }
  await encryptFile(tmp, dest);
  const rel = `${dir}/${encodeURIComponent(name)}`;
  const { id } = run('INSERT INTO files (user_id, name, mime, size, path, width, height, enc, created_at) VALUES (?,?,?,?,?,?,?,1,?)',
    userId, name, mime, size, rel, dims?.width ?? null, dims?.height ?? null, now());
  return { id, name, mime, size, url: `/files/${rel}`, width: dims?.width, height: dims?.height };
}

export const INLINE_TYPES = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|ogg|wav|webm|mp4|aac)|application\/pdf|text\/plain)$/;
export { extname };
