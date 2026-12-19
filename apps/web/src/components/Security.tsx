import { useEffect, useState } from 'react';
import { Lock, LockOpen, ShieldCheck, ShieldAlert, Copy, Smartphone, AlertTriangle } from 'lucide-react';
import type { Channel, ID, PublicKeys } from '@hearth/shared';
import { api } from '../lib/api';
import { set, useStore, errorToast, toast, displayName } from '../lib/store';
import { useE2ee, unlockWithPassword, resetKeys, safetyNumberWith, markVerified, isVerified, dismissKeyChange, rewrapBackup } from '../lib/e2ee';
import { derivePasswordKeys, kdfSupported, newSalt, KDF_ITERS } from '../lib/crypto';
import { Button, Field, Input, Modal, Segmented } from './ui';
import { relative } from '../lib/time';

// ---------- banner above encrypted DMs ----------
export function EncryptionBanner({ c }: { c: Channel }) {
  const status = useE2ee((s) => s.status);
  const changed = useE2ee((s) => s.changed);
  const meId = useStore((s) => s.me!.id);
  const users = useStore((s) => s.users);
  if (c.kind === 'channel') return null;
  const others = c.memberIds.filter((id) => id !== meId);
  const hasBot = others.some((id) => users[id]?.isBot);
  if (hasBot) return null;
  const changedUser = others.find((id) => changed[id]);

  if (c.e2ee && status === 'locked') return (
    <div className="e2ee-banner warn"><Lock size={15} /><span>Messages here are end-to-end encrypted. Unlock them on this device with your password.</span>
      <Button size="sm" variant="primary" onClick={() => set({ modal: { kind: 'unlock' } })}>Unlock</Button></div>
  );
  if (c.e2ee && status === 'unsupported') return (
    <div className="e2ee-banner warn"><LockOpen size={15} /><span>This browser can’t open end-to-end encrypted messages. Use an HTTPS address or the desktop app.</span></div>
  );
  if (changedUser) return (
    <div className="e2ee-banner alert"><ShieldAlert size={15} />
      <span>{displayName(users[changedUser])}’s security key changed. This is normal after a password reset or new keys, but you can verify it with them.</span>
      <Button size="sm" onClick={() => set({ modal: { kind: 'safety', userId: changedUser } })}>Verify</Button>
      <Button size="sm" variant="ghost" onClick={() => dismissKeyChange(changedUser)}>Dismiss</Button>
    </div>
  );
  if (!c.e2ee) {
    const missing = others.filter((id) => users[id] && users[id].e2ee === false);
    if (status === 'ready' && missing.length) return (
      <div className="e2ee-banner"><LockOpen size={15} /><span>Not end-to-end encrypted yet: {missing.map((id) => displayName(users[id])).join(', ')} hasn’t signed in since encryption was turned on. It switches on automatically.</span></div>
    );
  }
  return null;
}

/** Lock badge in the DM header; opens verification. */
export function EncryptionBadge({ c }: { c: Channel }) {
  const meId = useStore((s) => s.me!.id);
  if (c.kind === 'channel' || !c.e2ee) return null;
  const others = c.memberIds.filter((id) => id !== meId);
  return (
    <button className="e2ee-badge" title="End-to-end encrypted. Click to verify." onClick={() => set({ modal: { kind: 'safety', userId: others[0] ?? meId } })}>
      <Lock size={12} /> Encrypted
    </button>
  );
}

// ---------- unlock / reset ----------
export function UnlockModal({ onClose }: { onClose: () => void }) {
  const me = useStore((s) => s.me)!;
  const [mode, setMode] = useState<'password' | 'reset'>(useE2ee.getState().status === 'ready' ? 'reset' : 'password');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const go = async () => {
    setBusy(true); setErr(null);
    try {
      if (mode === 'password') await unlockWithPassword(me.id, value);
      else await resetKeys(me.id, value);
      toast(mode === 'reset' ? 'New encryption keys created' : 'Encrypted messages unlocked', 'ok');
      onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  return (
    <Modal title="Encrypted messages" onClose={onClose} width={460}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant={mode === 'reset' ? 'danger' : 'primary'} loading={busy} disabled={!value} onClick={go}>
        {mode === 'password' ? 'Unlock' : 'Create new keys'}</Button></>}>
      <div className="stack">
        <Segmented value={mode} onChange={(v) => { setMode(v); setErr(null); }} options={[{ value: 'password', label: 'Unlock' }, { value: 'reset', label: 'Start over' }]} />
        {mode === 'password'
          ? <p className="muted">Your DMs are end-to-end encrypted. Enter your password to unlock them on this device. It never leaves this device.</p>
          : <div className="callout danger"><AlertTriangle size={16} /><p>New keys let you send and receive encrypted messages again, but <strong>encrypted messages sent to your old keys can’t be read anymore</strong>, on any device. People you talk with will see that your key changed.</p></div>}
        <Field label="Password"><Input type="password" autoFocus autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && value && go()} /></Field>
        {err && <div className="form-error">{err}</div>}
      </div>
    </Modal>
  );
}

// ---------- verification ----------
export function SafetyNumberModal({ userId, onClose }: { userId: ID; onClose: () => void }) {
  const user = useStore((s) => s.users[userId]);
  const me = useStore((s) => s.me!);
  const status = useE2ee((s) => s.status);
  const [data, setData] = useState<{ digits: string[]; theirs: PublicKeys } | null | undefined>(undefined);
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    if (status !== 'ready') return;
    safetyNumberWith(userId).then(async (d) => { setData(d); if (d) setVerified(await isVerified(userId, d.theirs)); }).catch(() => setData(null));
  }, [userId, status]);
  const self = userId === me.id;
  return (
    <Modal title={self ? 'Your encryption' : `Verify ${displayName(user)}`} onClose={onClose} width={480}
      footer={<>{!self && data && !verified && <Button variant="primary" onClick={async () => { await markVerified(userId, data.theirs); setVerified(true); toast('Marked as verified', 'ok'); }}>Mark as verified</Button>}<Button onClick={onClose}>Close</Button></>}>
      <div className="stack">
        <p className="muted">Messages in your DMs are end-to-end encrypted. To be sure nobody is in the middle, compare this number with {self ? 'the person you’re talking to' : displayName(user)}, in person or on a call. It should match on both screens.</p>
        {status !== 'ready' ? <p>Unlock encrypted messages first.</p>
          : data === undefined ? <p className="muted">Loading…</p>
          : data === null ? <p>{displayName(user)} hasn’t set up encryption yet.</p>
          : (
            <>
              <div className="safety-number">{data.digits.map((g, i) => <span key={i}>{g}</span>)}</div>
              {!self && <p className={verified ? 'verified-line' : 'muted small'}>{verified ? <><ShieldCheck size={15} /> You verified {displayName(user)}’s key.</> : `Key created ${relative(data.theirs.createdAt)}.`}</p>}
            </>
          )}
      </div>
    </Modal>
  );
}

// ---------- settings: Security ----------
export function SecurityTab() {
  return (
    <div className="stack-lg">
      <PasswordSection />
      <TwoFactorSection />
      <EncryptionSection />
    </div>
  );
}

function PasswordSection() {
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const change = async () => {
    if (pw.next !== pw.confirm) return errorToast(new Error('The new passwords don’t match'));
    if (pw.next.length < 8) return errorToast(new Error('Use at least 8 characters'));
    setBusy(true);
    try {
      if (!kdfSupported()) await api.post('/api/me/password', { current: pw.current, next: pw.next, serverKdf: true });
      else {
        const kdf = await api.get<{ salt: string | null; iters: number }>('/api/me/kdf');
        const cur = kdf.salt ? await derivePasswordKeys(pw.current, kdf.salt, kdf.iters) : null;
        const salt = newSalt();
        const next = await derivePasswordKeys(pw.next, salt, KDF_ITERS);
        const e2eeBackup = cur ? await rewrapBackup(cur.encKey, next.encKey) : undefined;
        await api.post('/api/me/password', { current: cur ? cur.authKey : pw.current, next: next.authKey, kdfSalt: salt, kdfIters: KDF_ITERS, e2eeBackup });
      }
      setPw({ current: '', next: '', confirm: '' });
      toast('Password changed. Other devices were signed out.', 'ok');
    } catch (e) { errorToast(e); }
    setBusy(false);
  };
  return (
    <section className="stack">
      <h4 className="section-label">Change password</h4>
      <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
      <div className="settings-grid">
        <Field label="New password"><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
        <Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
      </div>
      <div className="row-end"><Button variant="primary" loading={busy} disabled={!pw.current || pw.next.length < 8} onClick={change}>Update password</Button></div>
    </section>
  );
}

function TwoFactorSection() {
  const me = useStore((s) => s.me)!;
  const [state, setState] = useState<{ enabled: boolean; recoveryCodesLeft: number } | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr?: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.get('/api/me/2fa').then(setState).catch(() => {});
  useEffect(() => { load(); }, []);

  const begin = async () => {
    const s = await api.post<{ secret: string; uri: string }>('/api/me/2fa/setup');
    const QR = await import('qrcode');
    setSetup({ ...s, qr: await QR.toDataURL(s.uri, { margin: 1, width: 200 }) });
  };
  const enable = async () => {
    setBusy(true);
    try { const r = await api.post<{ recoveryCodes: string[] }>('/api/me/2fa/enable', { code }); setCodes(r.recoveryCodes); setSetup(null); setCode(''); set({ me: { ...me, twoFactor: true } }); load(); }
    catch (e) { errorToast(e); }
    setBusy(false);
  };
  const disable = async () => {
    const c = prompt('Enter a code from your authenticator app (or a recovery code) to turn off two-factor sign-in:');
    if (!c) return;
    try { await api.post('/api/me/2fa/disable', { code: c }); set({ me: { ...me, twoFactor: false } }); toast('Two-factor sign-in is off'); load(); } catch (e) { errorToast(e); }
  };
  const newCodes = async () => {
    const c = prompt('Enter a code from your authenticator app to make new recovery codes:');
    if (!c) return;
    try { setCodes((await api.post<{ recoveryCodes: string[] }>('/api/me/2fa/recovery-codes', { code: c })).recoveryCodes); load(); } catch (e) { errorToast(e); }
  };

  return (
    <section className="stack">
      <h4 className="section-label">Two-factor sign-in</h4>
      {codes && (
        <div className="callout">
          <div className="stack-sm grow">
            <strong>Save these recovery codes</strong>
            <p className="muted small">Each works once if you lose your phone. They won’t be shown again.</p>
            <div className="recovery-codes">{codes.map((c) => <code key={c}>{c}</code>)}</div>
            <div className="row"><Button size="sm" onClick={() => { navigator.clipboard.writeText(codes.join('\n')).then(() => toast('Copied'), () => {}); }}><Copy size={14} /> Copy</Button><Button size="sm" variant="ghost" onClick={() => setCodes(null)}>Done</Button></div>
          </div>
        </div>
      )}
      {state?.enabled ? (
        <div className="setting-row">
          <span><ShieldCheck size={16} className="ok-icon" /> <strong>On.</strong> <span className="muted">Signing in asks for a code from your authenticator app. {state.recoveryCodesLeft} recovery code{state.recoveryCodesLeft === 1 ? '' : 's'} left.</span></span>
          <span className="row"><Button size="sm" onClick={newCodes}>New recovery codes</Button><Button size="sm" variant="danger" onClick={disable}>Turn off</Button></span>
        </div>
      ) : setup ? (
        <div className="totp-setup">
          {setup.qr && <img src={setup.qr} alt="QR code for your authenticator app" width={200} height={200} />}
          <div className="stack-sm grow">
            <p>Scan this with an authenticator app (1Password, Google Authenticator, Authy, Microsoft Authenticator…), then enter the 6-digit code it shows.</p>
            <p className="muted small">Can’t scan? Enter this key: <code className="selectable">{setup.secret.match(/.{1,4}/g)!.join(' ')}</code></p>
            <div className="row"><Input autoFocus inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && enable()} style={{ maxWidth: 140 }} />
              <Button variant="primary" loading={busy} disabled={code.replace(/\s/g, '').length !== 6} onClick={enable}>Turn on</Button><Button variant="ghost" onClick={() => setSetup(null)}>Cancel</Button></div>
          </div>
        </div>
      ) : (
        <div className="setting-row">
          <span><Smartphone size={16} /> <span className="muted">Add a second step to signing in, with a code from an app on your phone.</span></span>
          <Button size="sm" variant="primary" onClick={() => begin().catch(errorToast)}>Set up</Button>
        </div>
      )}
    </section>
  );
}

function EncryptionSection() {
  const status = useE2ee((s) => s.status);
  const me = useStore((s) => s.me)!;
  return (
    <section className="stack">
      <h4 className="section-label">End-to-end encryption</h4>
      <p className="muted small">Direct messages are encrypted on your devices with keys only you hold, unlocked by your password whenever you sign in. Channels are encrypted on the server’s disk.</p>
      {status === 'ready' && <>
        <div className="setting-row"><span><Lock size={16} className="ok-icon" /> <strong>Active on this device.</strong></span>
          <Button size="sm" onClick={() => set({ modal: { kind: 'safety', userId: me.id } })}>Show my safety number</Button></div>
      </>}
      {status === 'locked' && (
        <div className="setting-row"><span><LockOpen size={16} /> <strong>Locked on this device.</strong></span>
          <Button size="sm" variant="primary" onClick={() => set({ modal: { kind: 'unlock' } })}>Unlock</Button></div>
      )}
      {status === 'unsupported' && <div className="setting-row"><span><LockOpen size={16} /> <span className="muted">Not available in this browser. Use an HTTPS address or the desktop app.</span></span></div>}
      {status === 'ready' && <div className="row-end"><Button size="sm" variant="ghost" onClick={() => set({ modal: { kind: 'unlock' } })}>Reset encryption keys…</Button></div>}
    </section>
  );
}
