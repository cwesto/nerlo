// Installers for the desktop apps, served from data/downloads/<platform>/ (darwin, linux, win32).
// The same folders hold electron-builder's update feeds, so publishing a release updates installed apps too.
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Download } from '@hearth/shared';
import { config } from './config.ts';

export const PLATFORMS = ['darwin', 'linux', 'win32'] as const;

/** What an installer file is, from electron-builder's file names; null for update feeds, blockmaps and zips. */
export function describe(platform: string, name: string): Omit<Download, 'size' | 'url' | 'updatedAt'> | null {
  const version = name.match(/\d+\.\d+\.\d+/)?.[0] ?? '';
  const arm = /arm64|aarch64/.test(name);
  if (platform === 'darwin' && name.endsWith('.dmg')) return { platform: 'mac', kind: 'dmg', arch: arm ? 'arm64' : 'x64', name, version };
  if (platform === 'win32' && name.endsWith('.exe')) return { platform: 'windows', kind: 'exe', arch: 'universal', name, version };
  if (platform === 'linux') {
    const kind = name.endsWith('.AppImage') ? 'appimage' : name.endsWith('.deb') ? 'deb' : name.endsWith('.rpm') ? 'rpm' : null;
    if (kind) return { platform: 'linux', kind, arch: arm ? 'arm64' : 'x64', name, version };
  }
  return null;
}

const newer = (a: string, b: string) => {
  const pa = a.split(/[.-]/).map(Number), pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

/** The newest installer of each kind and architecture. */
export function listDownloads(dir = config.downloadsDir): Download[] {
  const best = new Map<string, Download>();
  for (const platform of PLATFORMS) {
    const folder = join(dir, platform);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder)) {
      const d = describe(platform, name);
      if (!d) continue;
      const st = statSync(join(folder, name));
      const item: Download = { ...d, size: st.size, updatedAt: st.mtimeMs, url: `/downloads/${platform}/${encodeURIComponent(name)}` };
      const key = `${d.platform}:${d.kind}:${d.arch}`;
      const cur = best.get(key);
      if (!cur || newer(item.version, cur.version) || (item.version === cur.version && item.updatedAt > cur.updatedAt)) best.set(key, item);
    }
  }
  return [...best.values()];
}

/** Copy electron-builder output (installers + update feeds) into the server's downloads folders. */
export function publishDownloads(releaseDir: string, dir = config.downloadsDir): string[] {
  const copied: string[] = [];
  const target = (name: string) =>
    /^latest-mac\.yml$|\.dmg(\.blockmap)?$|-mac\.zip(\.blockmap)?$/.test(name) ? 'darwin'
    : /^latest-linux.*\.yml$|\.AppImage$|\.deb$|\.rpm$/.test(name) ? 'linux'
    : /^latest\.yml$|\.exe(\.blockmap)?$/.test(name) ? 'win32' : null;
  for (const name of readdirSync(releaseDir)) {
    const platform = target(name);
    const src = join(releaseDir, name);
    if (!platform || !statSync(src).isFile()) continue;
    mkdirSync(join(dir, platform), { recursive: true });
    cpSync(src, join(dir, platform, name));
    copied.push(`${platform}/${name}`);
  }
  return copied;
}
