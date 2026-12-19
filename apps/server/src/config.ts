import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { IceServer } from '@hearth/shared';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, '../../..');

function loadDotEnv() {
  for (const p of [resolve(ROOT, '.env'), resolve(here, '../.env')]) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}
loadDotEnv();

const env = process.env;
const dataDir = resolve(ROOT, env.HEARTH_DATA_DIR ?? 'data');
mkdirSync(resolve(dataDir, 'uploads'), { recursive: true });
mkdirSync(resolve(dataDir, 'downloads'), { recursive: true });

function secret(): string {
  if (env.HEARTH_SECRET) return env.HEARTH_SECRET;
  const p = resolve(dataDir, 'secret.key');
  if (!existsSync(p)) writeFileSync(p, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(p, 'utf8').trim();
}

function iceServers(): IceServer[] {
  if (env.HEARTH_ICE_SERVERS) {
    try { return JSON.parse(env.HEARTH_ICE_SERVERS); } catch { console.warn('HEARTH_ICE_SERVERS is not valid JSON; ignoring'); }
  }
  // Public STUN lets calls connect across NATs. On a LAN or Tailscale it isn't needed;
  // set HEARTH_ICE_SERVERS='[]' to disable, or add your own TURN server.
  return [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
}

export const config = {
  dev: env.NODE_ENV !== 'production',
  port: Number(env.HEARTH_PORT ?? env.PORT ?? 4000),
  host: env.HEARTH_HOST ?? '0.0.0.0',
  // Header with the visitor's real IP when behind a proxy that sets one (Cloudflare: cf-connecting-ip).
  clientIpHeader: (env.HEARTH_CLIENT_IP_HEADER ?? '').toLowerCase(),
  publicUrl: (env.HEARTH_PUBLIC_URL ?? '').replace(/\/$/, ''),
  dataDir,
  uploadsDir: resolve(dataDir, 'uploads'),
  dbPath: resolve(dataDir, 'hearth.db'),
  downloadsDir: resolve(dataDir, 'downloads'),
  // apps: browsers see only the download page and people chat in the desktop and iOS apps. open: the browser works too.
  browserAccess: (env.HEARTH_BROWSER_ACCESS === 'open' ? 'open' : 'apps') as 'apps' | 'open',
  // Optional link to the iOS app (TestFlight or App Store), shown on the download page.
  iosAppUrl: env.HEARTH_IOS_URL ?? '',
  webDist: resolve(ROOT, 'apps/web/dist'),
  // Each organization runs its own server, so it's closed by default.
  // invite: an account needs an invite link (the first account, the server admin, is always allowed). open: anyone who can reach the server can sign up.
  signup: (env.HEARTH_SIGNUP === 'open' ? 'open' : 'invite') as 'open' | 'invite',
  // admins: only server admins create organizations. anyone: every account may.
  orgCreation: (env.HEARTH_ORG_CREATION === 'anyone' ? 'anyone' : 'admins') as 'admins' | 'anyone',
  // Whether new organizations start with "approve people who join with an invite link" on. Admins can change it per org.
  joinApproval: env.HEARTH_JOIN_APPROVAL !== 'off',
  secret: secret(),
  iceServers: iceServers(),
  maxUploadMb: Number(env.HEARTH_MAX_UPLOAD_MB ?? 50),
  githubPollSeconds: Number(env.HEARTH_GITHUB_POLL_SECONDS ?? 90),
  unfurl: env.HEARTH_UNFURL !== 'off',
  // iOS push (optional): an APNs auth key (.p8) from developer.apple.com → Keys.
  apns: env.HEARTH_APNS_KEY_FILE && env.HEARTH_APNS_KEY_ID && env.HEARTH_APNS_TEAM_ID ? {
    keyFile: resolve(ROOT, env.HEARTH_APNS_KEY_FILE),
    keyId: env.HEARTH_APNS_KEY_ID,
    teamId: env.HEARTH_APNS_TEAM_ID,
    bundleId: env.HEARTH_APNS_BUNDLE_ID ?? 'net.hearth.app',
    production: env.HEARTH_APNS_PRODUCTION === 'true',
  } as { keyFile: string; keyId: string; teamId: string; bundleId: string; production: boolean } | null : null,
  secureCookies: env.HEARTH_SECURE_COOKIES === 'true' || (env.HEARTH_PUBLIC_URL ?? '').startsWith('https://'),
};
