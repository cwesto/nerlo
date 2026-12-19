import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth.ts';
import { activeHuddlesFor } from '../realtime.ts';
import { config } from '../config.ts';

export default async function (app: FastifyInstance) {
  app.get('/api/huddles', { preHandler: requireAuth }, async (req) => ({ huddles: activeHuddlesFor(req.user.id), iceServers: config.iceServers }));
}
