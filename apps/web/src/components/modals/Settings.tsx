import { useEffect, useRef, useState } from 'react';
import { User, Palette, Bell, KeyRound, Check, Monitor, Shield } from 'lucide-react';
import { SecurityTab } from '../Security';
import { DEFAULT_PREFS, type Prefs } from '@nerlo/shared';
import { api } from '../../lib/api';
import { set, useStore, usePrefs, errorToast, toast } from '../../lib/store';
import { updatePrefs } from '../../lib/actions';
import { ACCENTS, FONTS, THEMES } from '../../lib/theme';
import { relative } from '../../lib/time';
import { Avatar, Button, Field, Input, Modal, Popover, Segmented, Switch } from '../ui';
import { EmojiPicker } from '../EmojiPicker';

const TABS = [
  { id: 'profile', label: 'Profile', icon: <User size={16} /> },
  { id: 'appearance', label: 'Appearance', icon: <Palette size={16} /> },
  { id: 'notifications', label: 'Notifications', icon: <Bell size={16} /> },
  { id: 'security', label: 'Security', icon: <Shield size={16} /> },
  { id: 'account', label: 'Devices', icon: <KeyRound size={16} /> },
];

export function SettingsModal({ tab = 'profile', onClose }: { tab?: string; onClose: () => void }) {
  const [t, setT] = useState(tab);
  return (
    <Modal onClose={onClose} width={860} className="settings-modal" title="Preferences">
      <div className="settings">
        <nav className="settings-nav">
          {TABS.map((x) => <button key={x.id} className={t === x.id ? 'on' : ''} onClick={() => setT(x.id)}>{x.icon}{x.label}</button>)}
        </nav>
        <div className="settings-pane">
          {t === 'profile' && <ProfileTab />}
          {t === 'appearance' && <AppearanceTab />}
          {t === 'notifications' && <NotificationsTab />}
          {t === 'security' && <SecurityTab />}
          {t === 'account' && <AccountTab />}
        </div>
      </div>
    </Modal>
  );
}

function ProfileTab() {
  const me = useStore((s) => s.me)!;
  const [form, setForm] = useState({ displayName: me.displayName, username: me.username, email: me.email ?? '', statusText: me.statusText ?? '', statusEmoji: me.statusEmoji ?? '' });
  const [busy, setBusy] = useState(false);
  const [emojiAnchor, setEmojiAnchor] = useState<HTMLElement | null>(null);
  const [clearAfter, setClearAfter] = useState<string>('keep');
  const file = useRef<HTMLInputElement>(null);
  const expiry = (): number | null | undefined => {
    const d = new Date();
    switch (clearAfter) {
      case '30m': return Date.now() + 30 * 60_000;
      case '1h': return Date.now() + 3_600_000;
      case '4h': return Date.now() + 4 * 3_600_000;
      case 'today': d.setHours(23, 59, 0, 0); return d.getTime();
      case 'week': d.setDate(d.getDate() + ((7 - d.getDay()) % 7)); d.setHours(23, 59, 0, 0); return d.getTime();
      case 'never': return null;
      default: return undefined; // unchanged
    }
  };

  const save = async (patch: Record<string, unknown> = { ...form, ...(expiry() !== undefined ? { statusExpiresAt: expiry() } : {}) }) => {
    setBusy(true);
    try { const u = await api.patch('/api/me', patch); set({ me: { ...me, ...u } }); toast('Profile saved', 'ok'); }
    catch (e) { errorToast(e); }
    setBusy(false);
  };
  const uploadAvatar = async (f: File) => {
    try { const a = await api.upload(f, { image: true }); await save({ avatarUrl: a.url }); } catch (e) { errorToast(e); }
  };
  const presets: [string, string, string][] = [['📅', 'In a meeting', '1h'], ['🚌', 'Commuting', '30m'], ['🤒', 'Out sick', 'today'], ['🌴', 'On vacation', 'keep'], ['🎧', 'Heads down', '4h'], ['🏠', 'Working remotely', 'today']];

  return (
    <div className="stack-lg">
      <section className="profile-edit">
        <div className="avatar-edit">
          <Avatar user={me} size={88} />
          <div className="stack-sm">
            <Button size="sm" onClick={() => file.current?.click()}>Upload photo</Button>
            {me.avatarUrl && <Button size="sm" variant="ghost" onClick={() => save({ avatarUrl: null })}>Remove</Button>}
          </div>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => e.target.files?.[0] && uploadAvatar(e.target.files[0])} />
        </div>
        <div className="stack grow">
          <Field label="Full name"><Input value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></Field>
          <Field label="Username"><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.replace(/[^a-zA-Z0-9_.-]/g, '').toLowerCase() })} /></Field>
          <Field label="Email" hint="Optional. Only used for signing in."><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        </div>
      </section>
      <section>
        <h4 className="section-label">Status</h4>
        <div className="status-input">
          <button className="status-emoji" onClick={(e) => setEmojiAnchor(e.currentTarget)}>{form.statusEmoji || '💬'}</button>
          <Input placeholder="What’s your status?" value={form.statusText} maxLength={100} onChange={(e) => setForm({ ...form, statusText: e.target.value })} />
        </div>
        <div className="status-clear">
          <span className="muted small">Clear after</span>
          <select className="input select-sm" value={clearAfter} onChange={(e) => setClearAfter(e.target.value)}>
            <option value="keep">{me.statusExpiresAt ? `Currently: ${new Date(me.statusExpiresAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Don’t clear'}</option>
            {me.statusExpiresAt && <option value="never">Don’t clear</option>}
            <option value="30m">30 minutes</option>
            <option value="1h">1 hour</option>
            <option value="4h">4 hours</option>
            <option value="today">Today</option>
            <option value="week">This week</option>
          </select>
        </div>
        <div className="status-presets">
          {presets.map(([e, t, c]) => <button key={t} onClick={() => { setForm({ ...form, statusEmoji: e, statusText: t }); setClearAfter(c); }}><span>{e}</span>{t}</button>)}
          {(form.statusText || form.statusEmoji) && <button onClick={() => setForm({ ...form, statusEmoji: '', statusText: '' })}>Clear status</button>}
        </div>
      </section>
      <div className="row-end"><Button variant="primary" loading={busy} onClick={() => save()}>Save changes</Button></div>
      {emojiAnchor && <Popover anchor={emojiAnchor} onClose={() => setEmojiAnchor(null)} className="picker-pop"><EmojiPicker onPick={(e) => { if (!e.startsWith(':')) setForm({ ...form, statusEmoji: e }); setEmojiAnchor(null); }} /></Popover>}
    </div>
  );
}

function AppearanceTab() {
  const p = usePrefs();
  const up = (patch: Partial<Prefs>) => updatePrefs(patch);
  return (
    <div className="stack-lg">
      <section>
        <h4 className="section-label">Theme</h4>
        <div className="theme-grid">
          {THEMES.map((t) => (
            <button key={t.id} className={`theme-card${p.theme === t.id ? ' on' : ''}`} onClick={() => up({ theme: t.id })}>
              <span className="theme-preview" style={{ background: t.swatch[0] }}>
                {t.id === 'system' ? <span className="theme-split" /> : null}
                <span className="tp-side" style={{ background: t.swatch[1] }} />
                <span className="tp-lines"><i style={{ background: t.swatch[2] }} /><i style={{ background: t.swatch[2] }} /><i style={{ background: 'var(--accent)' }} /></span>
                {t.id === 'system' && <Monitor size={14} className="tp-icon" />}
              </span>
              <span className="theme-name">{p.theme === t.id && <Check size={13} />}{t.name}</span>
            </button>
          ))}
        </div>
      </section>
      <section>
        <h4 className="section-label">Accent color</h4>
        <div className="accent-row">
          {Object.entries(ACCENTS).map(([id, a]) => (
            <button key={id} className={`accent-swatch${p.accent === id ? ' on' : ''}`} title={a.name} onClick={() => up({ accent: id })} style={{ '--sw': a.light, '--sw-dark': a.dark } as React.CSSProperties}>
              <span />
            </button>
          ))}
        </div>
      </section>
      <section className="settings-grid">
        <div>
          <h4 className="section-label">Sidebar</h4>
          <Segmented value={p.sidebar} onChange={(v) => up({ sidebar: v })} options={[{ value: 'match', label: 'Match theme' }, { value: 'tinted', label: 'Tinted' }, { value: 'dark', label: 'Dark' }]} />
        </div>
        <div>
          <h4 className="section-label">Corners</h4>
          <Segmented value={p.radius} onChange={(v) => up({ radius: v })} options={[{ value: 'sharp', label: 'Sharp' }, { value: 'soft', label: 'Soft' }, { value: 'round', label: 'Round' }]} />
        </div>
        <div>
          <h4 className="section-label">Message density</h4>
          <Segmented value={p.density} onChange={(v) => up({ density: v })} options={[{ value: 'cozy', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
        </div>
        <div>
          <h4 className="section-label">Typeface</h4>
          <Segmented value={p.font} onChange={(v) => up({ font: v })} options={(Object.keys(FONTS) as Prefs['font'][]).map((f) => ({ value: f, label: <span style={{ fontFamily: FONTS[f].stack }}>{FONTS[f].name}</span> }))} />
        </div>
      </section>
      <section>
        <h4 className="section-label">Text size <span className="muted">{p.fontSize}px</span></h4>
        <div className="range-row">
          <span className="small">A</span>
          <input type="range" min={12} max={20} step={1} value={p.fontSize} onChange={(e) => up({ fontSize: Number(e.target.value) })} />
          <span style={{ fontSize: 20 }}>A</span>
        </div>
      </section>
      <section className="stack-sm">
        <Switch label="Show avatars in compact mode" checked={p.showAvatars} onChange={(v) => up({ showAvatars: v })} />
        <Switch label="24-hour clock" checked={p.clock24} onChange={(v) => up({ clock24: v })} />
        <Switch label="Reduce motion" description="Turns off animations and smooth scrolling." checked={p.reduceMotion} onChange={(v) => up({ reduceMotion: v })} />
      </section>
      <div className="row-end"><Button variant="ghost" onClick={() => up({ ...DEFAULT_PREFS, notifications: p.notifications, enterToSend: p.enterToSend })}>Reset appearance</Button></div>
    </div>
  );
}

function NotificationsTab() {
  const p = usePrefs();
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  const native = !!(window as any).nerloNative;
  return (
    <div className="stack-lg">
      <section>
        <h4 className="section-label">Notify me about</h4>
        <div className="radio-list">
          {([['all', 'All new messages', 'Every message in channels you’re in, plus DMs and mentions.'], ['mentions', 'Mentions and direct messages', 'Only when someone @mentions you, messages you directly, or replies to your thread.'], ['none', 'Nothing', 'You’ll still see unread badges.']] as const).map(([v, t, d]) => (
            <label key={v} className={`radio-card${p.notifications === v ? ' on' : ''}`}>
              <input type="radio" name="notif" checked={p.notifications === v} onChange={() => updatePrefs({ notifications: v })} />
              <span><strong>{t}</strong><small>{d}</small></span>
            </label>
          ))}
        </div>
      </section>
      {!native && perm !== 'granted' && (
        <section className="callout">
          <p>{perm === 'denied' ? 'Your browser is blocking notifications for this site. Allow them in the site settings to get desktop alerts.' : 'Allow desktop notifications so you don’t miss messages while this tab is in the background.'}</p>
          {perm === 'default' && <Button variant="primary" onClick={() => Notification.requestPermission().then(setPerm)}>Allow notifications</Button>}
        </section>
      )}
      <section className="stack-sm">
        <h4 className="section-label">Quiet hours</h4>
        <Switch label="Pause notifications on a schedule" description="No alerts or push notifications during these hours. Messages still arrive." checked={p.dndSchedule.enabled} onChange={(v) => updatePrefs({ dndSchedule: { ...p.dndSchedule, enabled: v } })} />
        {p.dndSchedule.enabled && (
          <div className="quiet-hours">
            <label>From <input type="time" value={p.dndSchedule.start} onChange={(e) => e.target.value && updatePrefs({ dndSchedule: { ...p.dndSchedule, start: e.target.value } })} /></label>
            <label>to <input type="time" value={p.dndSchedule.end} onChange={(e) => e.target.value && updatePrefs({ dndSchedule: { ...p.dndSchedule, end: e.target.value } })} /></label>
            <div className="day-picks">
              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => {
                const on = p.dndSchedule.days.includes(i);
                return <button key={i} type="button" className={on ? 'on' : ''} aria-pressed={on} title={['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i]}
                  onClick={() => updatePrefs({ dndSchedule: { ...p.dndSchedule, days: on ? p.dndSchedule.days.filter((x) => x !== i) : [...p.dndSchedule.days, i].sort() } })}>{d}</button>;
              })}
            </div>
          </div>
        )}
        {p.timezone && <p className="muted small">Times are in {p.timezone.replace(/_/g, ' ')}.</p>}
      </section>
      <section className="stack-sm">
        <h4 className="section-label">Sounds &amp; privacy</h4>
        <Switch label="Play a sound for new notifications" checked={p.sounds} onChange={(v) => updatePrefs({ sounds: v })} />
        <Switch label="Read receipts in direct messages" description="Show people when you’ve read their messages. If you turn this off, you won’t see theirs either." checked={p.readReceipts} onChange={(v) => updatePrefs({ readReceipts: v })} />
      </section>
      <section className="stack-sm">
        <h4 className="section-label">Sending</h4>
        <Switch label="Enter sends a message" description={p.enterToSend ? 'Shift+Enter adds a new line.' : '⌘/Ctrl+Enter sends; Enter adds a new line.'} checked={p.enterToSend} onChange={(v) => updatePrefs({ enterToSend: v })} />
        <div className="setting-row"><span>Default skin tone</span>
          <span className="skin-picks">{['👋', '👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿'].map((e, i) => <button key={i} type="button" className={p.skinTone === i ? 'on' : ''} onClick={() => updatePrefs({ skinTone: i })}>{e}</button>)}</span></div>
      </section>
      <p className="muted small">Mute a channel from its details to silence it without leaving.</p>
    </div>
  );
}

function AccountTab() {
  const [sessions, setSessions] = useState<any[]>([]);
  const load = () => api.get('/api/me/sessions').then(setSessions).catch(() => {});
  useEffect(() => { load(); }, []);
  const device = (ua: string) => {
    const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'Unknown';
    const app = /Electron|NerloDesktop|HearthDesktop/.test(ua) ? 'Desktop app' : /NerloMobile|HearthMobile/.test(ua) ? 'Mobile app' : /Firefox/.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Browser';
    return `${app} on ${os}`;
  };
  return (
    <div className="stack-lg">
      <section>
        <h4 className="section-label">Where you’re signed in</h4>
        <ul className="session-list">
          {sessions.map((s) => (
            <li key={s.id}><span><strong>{device(s.userAgent ?? '')}</strong>{s.current && <span className="pill">This device</span>}</span><span className="muted small">Active {relative(s.lastSeen)}</span></li>
          ))}
        </ul>
        {sessions.length > 1 && <Button onClick={() => api.del('/api/me/sessions/others').then(() => { toast('Signed out of other devices', 'ok'); load(); }).catch(errorToast)}>Sign out everywhere else</Button>}
      </section>
    </div>
  );
}
