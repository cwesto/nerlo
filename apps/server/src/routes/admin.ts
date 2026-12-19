import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { setPassword } from '../kdf.ts';
import { disableTwoFactor } from '../twofactor.ts';
import { all, one, run } from '../db.ts';
import { requireAuth, hashPassword } from '../auth.ts';
import { toUser } from '../model.ts';
import { parse, z, idParam } from '../validate.ts';
import { bad, forbidden, notFound } from '../errors.ts';
import { disconnectUser } from '../realtime.ts';

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);
  app.addHook('preHandler', async (req) => { if (!req.user.isAdmin) throw forbidden('Server admins only'); });

  app.get('/api/admin/users', async () => {
    return all('SELECT *, (SELECT COUNT(*) FROM org_members WHERE user_id = users.id) orgs, (SELECT MAX(last_seen) FROM sessions WHERE user_id = users.id) last_seen FROM users WHERE is_bot = 0 ORDER BY created_at')
      .map((u) => ({ ...toUser(u), email: u.email, isAdmin: !!u.is_admin, disabled: !!u.disabled, createdAt: u.created_at, orgCount: u.orgs, lastSeen: u.last_seen }));
  });

  app.get('/api/admin/stats', async () => ({
    users: one('SELECT COUNT(*) n FROM users WHERE is_bot = 0').n,
    orgs: one('SELECT COUNT(*) n FROM orgs').n,
    messages: one('SELECT COUNT(*) n FROM messages').n,
    files: one('SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM files'),
  }));

  app.patch('/api/admin/users/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ isAdmin: z.boolean().optional(), disabled: z.boolean().optional() }), req.body);
    if (id === req.user.id && (b.isAdmin === false || b.disabled)) throw bad("You can't remove your own admin access");
    if (!one('SELECT 1 FROM users WHERE id = ?', id)) throw notFound();
    if (b.isAdmin !== undefined) run('UPDATE users SET is_admin = ? WHERE id = ?', b.isAdmin ? 1 : 0, id);
    if (b.disabled !== undefined) {
      run('UPDATE users SET disabled = ? WHERE id = ?', b.disabled ? 1 : 0, id);
      if (b.disabled) { run('DELETE FROM sessions WHERE user_id = ?', id); disconnectUser(id); }
    }
    return { ok: true };
  });

  // No email on this server: admins hand out a temporary password instead.
  app.post('/api/admin/users/:id/reset-password', async (req) => {
    const { id } = parse(idParam, req.params);
    if (!one('SELECT 1 FROM users WHERE id = ? AND is_bot = 0', id)) throw notFound();
    const temp = randomBytes(6).toString('base64url');
    await setPassword(id, temp);
    run('DELETE FROM sessions WHERE user_id = ?', id);
    disconnectUser(id);
    return { password: temp };
  });

  // For someone who lost their authenticator and recovery codes.
  app.post('/api/admin/users/:id/reset-2fa', async (req) => {
    const { id } = parse(idParam, req.params);
    if (!one('SELECT 1 FROM users WHERE id = ? AND is_bot = 0', id)) throw notFound();
    disableTwoFactor(id);
    return { ok: true };
  });
}
