import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { IceServer } from '@nerlo/shared';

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

// Servers set up before the rename to Nerlo use HEARTH_* settings: honor them unless a NERLO_* one is set.
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('HEARTH_')) process.env[`NERLO_${k.slice(7)}`] ??= v;

const env = process.env;
const dataDir = resolve(ROOT, env.NERLO_DATA_DIR ?? 'data');
mkdirSync(resolve(dataDir, 'uploads'), { recursive: true });
mkdirSync(resolve(dataDir, 'downloads'), { recursive: true });

function secret(): string {
  if (env.NERLO_SECRET) return env.NERLO_SECRET;
  const p = resolve(dataDir, 'secret.key');
  if (!existsSync(p)) writeFileSync(p, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(p, 'utf8').trim();
}

function iceServers(): IceServer[] {
  if (env.NERLO_ICE_SERVERS) {
    try { return JSON.parse(env.NERLO_ICE_SERVERS); } catch { console.warn('NERLO_ICE_SERVERS is not valid JSON; ignoring'); }
  }
  // Public STUN lets calls connect across NATs. On a LAN or Tailscale it isn't needed;
  // set NERLO_ICE_SERVERS='[]' to disable, or add your own TURN server.
  return [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
}

export const config = {
  dev: env.NODE_ENV !== 'production',
  port: Number(env.NERLO_PORT ?? env.PORT ?? 4000),
  host: env.NERLO_HOST ?? '0.0.0.0',
  // Header with the visitor's real IP when behind a proxy that sets one (Cloudflare: cf-connecting-ip).
  clientIpHeader: (env.NERLO_CLIENT_IP_HEADER ?? '').toLowerCase(),
  publicUrl: (env.NERLO_PUBLIC_URL ?? '').replace(/\/$/, ''),
  dataDir,
  uploadsDir: resolve(dataDir, 'uploads'),
  // A server from before the rename keeps its database file under the old name.
  dbPath: resolve(dataDir, existsSync(resolve(dataDir, 'hearth.db')) && !existsSync(resolve(dataDir, 'nerlo.db')) ? 'hearth.db' : 'nerlo.db'),
  downloadsDir: resolve(dataDir, 'downloads'),
  // apps: browsers see only the download page and people chat in the desktop and iOS apps. open: the browser works too.
  browserAccess: (env.NERLO_BROWSER_ACCESS === 'open' ? 'open' : 'apps') as 'apps' | 'open',
  // Optional link to the iOS app (TestFlight or App Store), shown on the download page.
  iosAppUrl: env.NERLO_IOS_URL ?? '',
  webDist: resolve(ROOT, 'apps/web/dist'),
  // Each organization runs its own server, so it's closed by default.
  // invite: an account needs an invite link (the first account, the server admin, is always allowed). open: anyone who can reach the server can sign up.
  signup: (env.NERLO_SIGNUP === 'open' ? 'open' : 'invite') as 'open' | 'invite',
  // admins: only server admins create organizations. anyone: every account may.
  orgCreation: (env.NERLO_ORG_CREATION === 'anyone' ? 'anyone' : 'admins') as 'admins' | 'anyone',
  // Whether new organizations start with "approve people who join with an invite link" on. Admins can change it per org.
  joinApproval: env.NERLO_JOIN_APPROVAL !== 'off',
  secret: secret(),
  iceServers: iceServers(),
  maxUploadMb: Number(env.NERLO_MAX_UPLOAD_MB ?? 50),
  githubPollSeconds: Number(env.NERLO_GITHUB_POLL_SECONDS ?? 90),
  unfurl: env.NERLO_UNFURL !== 'off',
  // iOS push (optional): an APNs auth key (.p8) from developer.apple.com → Keys.
  apns: env.NERLO_APNS_KEY_FILE && env.NERLO_APNS_KEY_ID && env.NERLO_APNS_TEAM_ID ? {
    keyFile: resolve(ROOT, env.NERLO_APNS_KEY_FILE),
    keyId: env.NERLO_APNS_KEY_ID,
    teamId: env.NERLO_APNS_TEAM_ID,
    bundleId: env.NERLO_APNS_BUNDLE_ID ?? 'net.hearth.app',
    production: env.NERLO_APNS_PRODUCTION === 'true',
  } as { keyFile: string; keyId: string; teamId: string; bundleId: string; production: boolean } | null : null,
  secureCookies: env.NERLO_SECURE_COOKIES === 'true' || (env.NERLO_PUBLIC_URL ?? '').startsWith('https://'),
};
