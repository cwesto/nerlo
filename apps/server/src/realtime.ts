import { Server } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import type { ServerEvents, ClientEvents, Huddle, ID } from '@hearth/shared';
import { tokenFromRequest, userForToken } from './auth.ts';
import { all, one } from './db.ts';
import { assertCanRead, getChannelRow } from './model.ts';
import { config } from './config.ts';

let io: Server<ClientEvents, ServerEvents>;
const sockets = new Map<number, Set<string>>(); // userId -> socket ids
const huddles = new Map<number, Huddle>(); // channelId -> huddle

export const isOnline = (userId: number) => (sockets.get(userId)?.size ?? 0) > 0;
export const onlineUserIds = () => [...sockets.keys()].filter(isOnline);

export function emitTo<E extends keyof ServerEvents>(userIds: Iterable<number>, event: E, ...args: Parameters<ServerEvents[E]>) {
  if (!io) return;
  const rooms = [...new Set(userIds)].map((id) => `u:${id}`);
  if (rooms.length) (io.to(rooms) as any).emit(event, ...args);
}

function peersOf(userId: number): number[] {
  return all<{ user_id: number }>(
    'SELECT DISTINCT b.user_id FROM org_members a JOIN org_members b ON a.org_id = b.org_id WHERE a.user_id = ?', userId).map((r) => r.user_id);
}

export function broadcastHuddle(channelId: number) {
  const h = huddles.get(channelId);
  let orgId = h?.orgId;
  if (!orgId) { try { orgId = getChannelRow(channelId).org_id; } catch { return; } }
  // Everyone who can see the channel learns a huddle is happening.
  const c = getChannelRow(channelId);
  const audience = c.kind !== 'channel' || c.is_private
    ? all<{ user_id: number }>('SELECT user_id FROM channel_members WHERE channel_id = ?', channelId).map((r) => r.user_id)
    : all<{ user_id: number }>('SELECT user_id FROM org_members WHERE org_id = ?', orgId).map((r) => r.user_id);
  emitTo(audience, 'huddle:state', h ?? { channelId, participants: [] });
}

export function activeHuddlesFor(userId: number): Huddle[] {
  return [...huddles.values()].filter((h) => { try { assertCanRead(h.channelId, userId); return true; } catch { return false; } });
}

function leaveHuddle(userId: number, channelId: number) {
  const h = huddles.get(channelId);
  if (!h) return;
  const before = h.participants.length;
  h.participants = h.participants.filter((p) => p.userId !== userId);
  if (h.participants.length === before) return;
  emitTo(h.participants.map((p) => p.userId), 'huddle:peer-left', { channelId, userId });
  if (!h.participants.length) huddles.delete(channelId);
  broadcastHuddle(channelId);
}

export function initRealtime(server: HttpServer) {
  io = new Server<ClientEvents, ServerEvents>(server, {
    path: '/socket.io',
    cors: config.dev ? { origin: true, credentials: true } : undefined,
    maxHttpBufferSize: 1e6,
  });

  io.use((socket, next) => {
    const token = (socket.handshake.auth as any)?.token ?? tokenFromRequest(socket.handshake.headers);
    const user = userForToken(token);
    if (!user) return next(new Error('unauthorized'));
    socket.data.userId = user.id;
    next();
  });

  io.on('connection', (socket) => {
    const userId: number = socket.data.userId;
    socket.join(`u:${userId}`);
    let set = sockets.get(userId);
    const wasOnline = isOnline(userId);
    if (!set) { set = new Set(); sockets.set(userId, set); }
    set.add(socket.id);
    if (!wasOnline) emitTo(peersOf(userId), 'presence', { userId, online: true });
    const myHuddles = new Set<number>();

    socket.on('typing', ({ channelId, parentId }) => {
      try {
        const c = assertCanRead(Number(channelId), userId);
        const audience = all<{ user_id: number }>('SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id != ?', c.id, userId).map((r) => r.user_id);
        emitTo(audience, 'typing', { channelId: c.id, userId, parentId: parentId ?? null });
      } catch {}
    });

    socket.on('huddle:join', ({ channelId }, ack) => {
      try {
        const c = assertCanRead(Number(channelId), userId);
        // Leave any other huddle first: one call at a time.
        for (const [cid, h] of huddles) if (cid !== c.id && h.participants.some((p) => p.userId === userId)) leaveHuddle(userId, cid);
        let h = huddles.get(c.id);
        if (!h) { h = { channelId: c.id, orgId: c.org_id, startedAt: Date.now(), participants: [] }; huddles.set(c.id, h); }
        if (!h.participants.some((p) => p.userId === userId)) {
          if (h.participants.length >= 12) return ack({ ok: false, error: 'This call is full (12 people max).' });
          h.participants.push({ userId, muted: false, speaking: false, video: false, joinedAt: Date.now() });
        }
        myHuddles.add(c.id);
        ack({ ok: true, iceServers: config.iceServers, huddle: h });
        broadcastHuddle(c.id);
      } catch (e: any) {
        ack({ ok: false, error: e.message ?? 'Could not join' });
      }
    });

    socket.on('huddle:leave', ({ channelId }) => { myHuddles.delete(Number(channelId)); leaveHuddle(userId, Number(channelId)); });

    socket.on('huddle:signal', ({ to, channelId, data }) => {
      const h = huddles.get(Number(channelId));
      if (!h || !h.participants.some((p) => p.userId === userId) || !h.participants.some((p) => p.userId === Number(to))) return;
      emitTo([Number(to)], 'huddle:signal', { from: userId, channelId: h.channelId, data });
    });

    socket.on('huddle:media', ({ channelId, muted, speaking, video }) => {
      const h = huddles.get(Number(channelId));
      const p = h?.participants.find((x) => x.userId === userId);
      if (!h || !p) return;
      const changed = p.muted !== !!muted || p.speaking !== !!speaking || p.video !== !!video;
      p.muted = !!muted; p.speaking = !!speaking; p.video = !!video;
      if (changed) emitTo(h.participants.map((x) => x.userId), 'huddle:state', h);
    });

    socket.on('disconnect', () => {
      set!.delete(socket.id);
      for (const cid of myHuddles) {
        // Only drop the user from the call if no other socket of theirs is in it (e.g. second tab).
        leaveHuddle(userId, cid);
      }
      if (!isOnline(userId)) emitTo(peersOf(userId), 'presence', { userId, online: false });
    });
  });
  return io;
}

export function disconnectUser(userId: number) {
  io?.in(`u:${userId}`).disconnectSockets(true);
}

