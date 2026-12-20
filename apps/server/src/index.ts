import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import staticFiles from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from '@nerlo/shared';
import { config } from './config.ts';
import './db.ts';
import { HttpError } from './errors.ts';
import { initRealtime } from './realtime.ts';
import { startPoller, botUserId } from './github/service.ts';
import { startBot } from './github/bot.ts';
import { startPush } from './push.ts';
import auth from './routes/auth.ts';
import me from './routes/me.ts';
import orgs from './routes/orgs.ts';
import channels from './routes/channels.ts';
import messages from './routes/messages.ts';
import groups from './routes/groups.ts';
import uploads from './routes/uploads.ts';
import search from './routes/search.ts';
import admin from './routes/admin.ts';
import github from './routes/github.ts';
import huddles from './routes/huddles.ts';
import e2ee from './routes/e2ee.ts';
import extras from './routes/extras.ts';
import { startJobs } from './jobs.ts';

export async function buildApp() {
  const app = Fastify({
    logger: { level: process.env.NERLO_LOG_LEVEL ?? 'warn' },
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });
  await app.register(rateLimit, { global: false, keyGenerator: clientIp });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    app.log.error(err);
    reply.code(500).send({ error: 'Something went wrong on the server' });
  });

  // Public and credential-free, so the native apps' "connect to a server" screens can check an address.
  app.get('/api/health', async (_req, reply) => {
    reply.header('Access-Control-Allow-Origin', '*');
    return { ok: true, name: BRAND.name };
  });
  for (const r of [auth, me, orgs, channels, messages, groups, uploads, search, admin, github, huddles, e2ee, extras]) await app.register(r);

  // Desktop app builds and their update feeds (see docs/desktop.md): data/downloads/<platform>/...
  await app.register(staticFiles, { root: config.downloadsDir, prefix: '/downloads/', decorateReply: false, index: false, maxAge: '5m' });

  // Serve the built web client in production (or whenever it has been built).
  if (existsSync(join(config.webDist, 'index.html'))) {
    // The page itself is always revalidated, so browsers and the apps pick up a new version on their next load.
    // Vite's assets carry a content hash in their names, so they can be kept for good.
    await app.register(staticFiles, {
      root: config.webDist, wildcard: false, cacheControl: false,
      setHeaders: (reply: any, filePath: string) => reply.header('Cache-Control',
        filePath.endsWith('.html') ? 'no-cache' : /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'),
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/files/') || req.url.startsWith('/socket.io') || req.url.startsWith('/downloads/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const app = await buildApp();
  await app.ready();
  initRealtime(app.server);
  botUserId();
  startPush();
  startJobs();
  startBot();
  startPoller();
  await app.listen({ port: config.port, host: config.host });
  console.log(`\n  ${BRAND.name} server listening on http://localhost:${config.port}${config.dev ? '  (dev)' : ''}\n  data: ${config.dataDir}\n`);
}

/** The visitor's IP (for rate limits): from the configured proxy header, else the socket / X-Forwarded-For. */
export function clientIp(req: { ip: string; headers: Record<string, unknown> }): string {
  const h = config.clientIpHeader && req.headers[config.clientIpHeader];
  return (typeof h === 'string' && h) || req.ip;
}
