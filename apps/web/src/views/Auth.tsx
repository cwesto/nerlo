import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { BRAND, type Me, type Org } from '@hearth/shared';
import { api, ApiError } from '../lib/api';
import { derivePasswordKeys, kdfSupported, newSalt, KDF_ITERS } from '../lib/crypto';
import { setPendingEncKey, initE2ee } from '../lib/e2ee';
import { bootstrap } from '../lib/actions';
import { Button, Field, Input } from '../components/ui';
import { Logo } from '../components/Logo';

export function AuthShell({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-card">
        <div className="auth-brand"><Logo size={30} /><span>{BRAND.name}</span></div>
        {children}
      </div>
      {aside}
      <p className="auth-foot">{BRAND.tagline}</p>
    </div>
  );
}

export function AuthPage({ mode, onDone, inviteCode, orgName }: { mode: 'login' | 'signup'; onDone: () => void; inviteCode?: string; orgName?: string }) {
  const [cfg, setCfg] = useState<{ signup: string; needsSetup: boolean } | null>(null);
  const [form, setForm] = useState({ login: '', password: '', username: '', displayName: '', email: '', code: '' });
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [m, setMode] = useState(mode);

  useEffect(() => { api.get('/api/config').then((c) => { setCfg(c); if (c.needsSetup) setMode('signup'); }).catch(() => {}); }, []);
  useEffect(() => setMode(mode), [mode]);

  const upd = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null); setBusy(true);
    try {
      const r: any = m === 'login' ? await signIn(form.login, form.password, needCode ? form.code : undefined)
        : await signUp({ username: form.username, displayName: form.displayName || form.username, email: form.email, password: form.password, inviteCode });
      // Set up this device's encryption keys before the app opens, so they're saved even if the page reloads right away.
      if (r?.user?.id) await initE2ee(r.user.id).catch((e) => console.warn('encryption setup failed', e));
      await bootstrap();
      onDone();
    } catch (err: any) {
      if (err instanceof ApiError && err.data?.twoFactor) {
        setNeedCode(true);
        if (needCode) setError(err.message);
      } else setError(err.message);
    } finally { setBusy(false); }
  }

  const setup = cfg?.needsSetup;
  const inviteOnly = cfg?.signup === 'invite' && !inviteCode && !setup;

  return (
    <AuthShell>
      {m === 'login' ? (
        <>
          <h1>Welcome back</h1>
          <p className="auth-sub">{orgName ? `Sign in to join ${orgName}.` : 'Sign in to pick up where you left off.'}</p>
          <form onSubmit={submit} className="stack">
            <Field label="Username or email"><Input autoFocus autoComplete="username" value={form.login} onChange={upd('login')} required /></Field>
            <Field label="Password"><Input type="password" autoComplete="current-password" value={form.password} onChange={upd('password')} required /></Field>
            {needCode && (
              <Field label="Two-factor code" hint="The 6-digit code from your authenticator app, or a recovery code.">
                <Input autoFocus inputMode="numeric" autoComplete="one-time-code" value={form.code} onChange={upd('code')} placeholder="123 456" required />
              </Field>
            )}
            {error && <div className="form-error">{error}</div>}
            <Button type="submit" variant="primary" size="lg" loading={busy}>{needCode ? 'Verify and sign in' : 'Sign in'}</Button>
          </form>
          <p className="auth-switch">
            New here? {inviteOnly ? <span className="muted">Ask a teammate for an invite link.</span> : inviteCode ? <button className="link" onClick={() => setMode('signup')}>Create an account</button> : <Link href="/signup">Create an account</Link>}
          </p>
          <p className="auth-switch muted small">Forgot your password? Ask a server admin to reset it.</p>
        </>
      ) : (
        <>
          <h1>{setup ? 'Set up your server' : orgName ? `Join ${orgName}` : 'Create your account'}</h1>
          <p className="auth-sub">{setup ? 'You’re the first one here, so this account becomes the server admin.' : inviteOnly ? 'This server is invite-only. Open an invite link from a teammate to sign up.' : 'It takes a few seconds.'}</p>
          {!inviteOnly && (
            <form onSubmit={submit} className="stack">
              <Field label="Full name"><Input autoFocus value={form.displayName} onChange={upd('displayName')} placeholder="Ada Lovelace" required /></Field>
              <Field label="Username" hint="Teammates mention you with this."><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.replace(/[^a-zA-Z0-9_.-]/g, '').toLowerCase() })} placeholder="ada" autoComplete="username" required minLength={2} maxLength={32} /></Field>
              <Field label="Email" hint="Optional. Lets you sign in with your email too."><Input type="email" value={form.email} onChange={upd('email')} autoComplete="email" /></Field>
              <Field label="Password" hint="At least 8 characters."><Input type="password" value={form.password} onChange={upd('password')} autoComplete="new-password" required minLength={8} /></Field>
              {error && <div className="form-error">{error}</div>}
              <Button type="submit" variant="primary" size="lg" loading={busy}>{setup ? 'Create admin account' : 'Create account'}</Button>
            </form>
          )}
          {!setup && <p className="auth-switch">Already have an account? {inviteCode ? <button className="link" onClick={() => setMode('login')}>Sign in</button> : <Link href="/login">Sign in</Link>}</p>}
        </>
      )}
    </AuthShell>
  );
}

/**
 * Sign in without sending the real password: stretch it here with the account's salt, send the
 * derived auth key, and keep the enc key in memory to unlock encrypted messages on this device.
 */
export async function signIn(login: string, password: string, code?: string) {
  if (!kdfSupported()) {
    // Plain-http browser: no WebCrypto. The server derives the key; encrypted DMs stay locked here.
    return api.post('/api/auth/login', { login, password, serverKdf: true, code });
  }
  const pre = await api.post<{ salt: string | null; iters: number }>('/api/auth/prelogin', { login });
  if (pre.salt) {
    const { authKey, encKey } = await derivePasswordKeys(password, pre.salt, pre.iters);
    const r = await api.post('/api/auth/login', { login, password: authKey, code });
    setPendingEncKey(encKey);
    return r;
  }
  // Account from before this existed: prove the password once and switch it over.
  const salt = newSalt();
  const { authKey, encKey } = await derivePasswordKeys(password, salt, KDF_ITERS);
  const r = await api.post('/api/auth/login', { login, password, code, upgrade: { salt, iters: KDF_ITERS, authKey } });
  setPendingEncKey(encKey);
  return r;
}

export async function signUp(b: { username: string; displayName: string; email: string; password: string; inviteCode?: string }) {
  if (b.password.length < 8) throw new Error('Password must be at least 8 characters');
  if (!kdfSupported()) return api.post('/api/auth/signup', { ...b, serverKdf: true });
  const salt = newSalt();
  const { authKey, encKey } = await derivePasswordKeys(b.password, salt, KDF_ITERS);
  const r = await api.post('/api/auth/signup', { ...b, password: authKey, kdfSalt: salt, kdfIters: KDF_ITERS });
  setPendingEncKey(encKey);
  return r;
}
