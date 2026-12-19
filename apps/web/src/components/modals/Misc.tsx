import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, Lock, Search, Check, Copy, Trash2, X, BellOff, Bell, LogOut, Archive, UserPlus, Download } from 'lucide-react';
import { hasPermission, type Channel, type Group, type Org, type User } from '@hearth/shared';
import { api } from '../../lib/api';
import { get, set, useStore, useOrg, errorToast, toast, upsertChannel, removeChannel, displayName } from '../../lib/store';
import { openDM, refreshOrgs } from '../../lib/actions';
import { relative } from '../../lib/time';
import { Avatar, Button, Empty, Field, Input, Kbd, Modal, Spinner, Switch, Textarea, mod } from '../ui';
import { channelLabel } from '../Sidebar';

const go = (path: string) => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')); };
const orgPath = () => `/o/${get().orgs.find((o) => o.id === get().orgId)?.slug}`;

export function CreateOrgModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try { const o = await api.post<Org>('/api/orgs', { name }); await refreshOrgs(); onClose(); go(`/o/${o.slug}`); toast(`${o.name} is ready. Invite your team from the menu in the top left.`, 'ok'); }
    catch (e) { errorToast(e); setBusy(false); }
  };
  return (
    <Modal title="Create an organization" onClose={onClose} width={460} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={create}>Create</Button></>}>
      <p className="muted">An organization is a separate space with its own channels, members and groups. You can belong to as many as you like and switch between them from the top left.</p>
      <Field label="Name"><Input autoFocus value={name} placeholder="Acme Inc." maxLength={64} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && create()} /></Field>
    </Modal>
  );
}

export function JoinOrgModal({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true);
    const c = code.trim().replace(/^.*\/invite\//, '').replace(/[/?#].*$/, '');
    try {
      const r = await api.post<Org | { pending: true; org: { name: string } }>(`/api/invites/${c}/accept`);
      await refreshOrgs(); onClose();
      if ('pending' in r) { toast(`Request sent. An admin of ${r.org.name} needs to approve you; you’ll be let in as soon as they do.`, 'ok'); go('/welcome'); }
      else go(`/o/${r.slug}`);
    }
    catch (e) { errorToast(e); setBusy(false); }
  };
  return (
    <Modal title="Join an organization" onClose={onClose} width={460} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!code.trim()} onClick={join}>Join</Button></>}>
      <Field label="Invite link or code" hint="Ask an admin of the organization for one. Some organizations approve each new member before they can join."><Input autoFocus value={code} placeholder="https://…/invite/abc123" onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && join()} /></Field>
    </Modal>
  );
}

export function CreateChannelModal({ groupId, onClose }: { groupId: number | null; onClose: () => void }) {
  const org = useOrg()!;
  const qc = useQueryClient();
  const groups = qc.getQueryData<Group[]>(['groups', org.id]) ?? [];
  const group = groups.find((g) => g.id === groupId);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [priv, setPriv] = useState(false);
  const [busy, setBusy] = useState(false);
  const clean = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '');
  const create = async () => {
    setBusy(true);
    try { const c = await api.post<Channel>(`/api/orgs/${org.id}/channels`, { name: clean, topic, isPrivate: priv, groupId }); upsertChannel(c); onClose(); go(`/o/${org.slug}/c/${c.id}`); }
    catch (e) { errorToast(e); setBusy(false); }
  };
  return (
    <Modal title={group ? `New channel in ${group.name}` : 'Create a channel'} onClose={onClose} width={500} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!clean} onClick={create}>Create</Button></>}>
      <div className="stack">
        <Field label="Name" hint={name && clean !== name ? <>Will be created as <strong>#{clean}</strong></> : 'Lowercase, no spaces. Keep it short.'}>
          <div className="input-prefix">{priv ? <Lock size={15} /> : <Hash size={15} />}<Input autoFocus value={name} maxLength={64} placeholder="design-reviews" onChange={(e) => setName(e.target.value)} /></div>
        </Field>
        <Field label="Topic" hint="Optional. What’s this channel about?"><Input value={topic} maxLength={250} onChange={(e) => setTopic(e.target.value)} /></Field>
        <Switch label="Make private" description={priv ? 'Only people you add can see or find this channel.' : 'Anyone in the organization can find and join.'} checked={priv} onChange={setPriv} />
      </div>
    </Modal>
  );
}

export function BrowseChannelsModal({ onClose }: { onClose: () => void }) {
  const org = useOrg()!;
  const { data, isLoading } = useQuery({ queryKey: ['browse', org.id], queryFn: () => api.get<Channel[]>(`/api/orgs/${org.id}/channels/browse`) });
  const { data: groups = [] } = useQuery({ queryKey: ['groups', org.id], queryFn: () => api.get<Group[]>(`/api/orgs/${org.id}/groups`) });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const live = useStore((s) => s.channels);
  const list = (data ?? []).filter((c) => !q || c.name.includes(q.toLowerCase()) || c.topic.toLowerCase().includes(q.toLowerCase()));
  const join = async (c: Channel) => {
    setBusy(c.id);
    try { upsertChannel(await api.post<Channel>(`/api/channels/${c.id}/join`)); onClose(); go(`/o/${org.slug}/c/${c.id}`); } catch (e) { errorToast(e); }
    setBusy(null);
  };
  return (
    <Modal title="Browse channels" onClose={onClose} width={620} footer={<Button onClick={() => set({ modal: { kind: 'create-channel' } })}>Create a channel</Button>}>
      <div className="input-icon"><Search size={16} /><Input autoFocus placeholder="Search channels" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {isLoading ? <div className="center"><Spinner /></div> : !list.length ? <Empty title="No channels found" /> : (
        <ul className="browse-list">
          {list.map((c) => {
            const member = live[c.id]?.isMember ?? c.isMember;
            const g = groups.find((x) => x.id === c.groupId);
            return (
              <li key={c.id} onClick={() => { onClose(); go(`/o/${org.slug}/c/${c.id}`); }}>
                <div className="browse-main">
                  <span className="browse-name"><Hash size={15} />{c.name}{g && <span className="pill">{g.emoji} {g.name}</span>}</span>
                  <span className="muted small">{member && <><Check size={12} /> Joined · </>}{c.memberIds.length} {c.memberIds.length === 1 ? 'member' : 'members'}{c.topic && ` · ${c.topic}`}</span>
                </div>
                {!member && <Button size="sm" loading={busy === c.id} onClick={(e) => { e.stopPropagation(); join(c); }}>Join</Button>}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

function PeoplePicker({ selected, onChange, exclude = [], autoFocus = true }: { selected: number[]; onChange: (ids: number[]) => void; exclude?: number[]; autoFocus?: boolean }) {
  const orgId = useStore((s) => s.orgId!);
  const roles = useStore((s) => s.members[orgId] ?? {});
  const users = useStore((s) => s.users);
  const meId = useStore((s) => s.me!.id);
  const [q, setQ] = useState('');
  const list = Object.keys(roles).map(Number).filter((id) => id !== meId && !exclude.includes(id)).map((id) => users[id]).filter(Boolean)
    .filter((u) => !q || u.displayName.toLowerCase().includes(q.toLowerCase()) || u.username.includes(q.toLowerCase()))
    .sort((a, b) => Number(a.isBot) - Number(b.isBot) || a.displayName.localeCompare(b.displayName));
  return (
    <div className="people-picker">
      <div className="picker-field">
        {selected.map((id) => <span key={id} className="chip"><Avatar user={users[id]} size={18} />{displayName(users[id])}<button onClick={() => onChange(selected.filter((x) => x !== id))}><X size={12} /></button></span>)}
        <input autoFocus={autoFocus} placeholder={selected.length ? '' : 'Type a name'} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Backspace' && !q && selected.length) onChange(selected.slice(0, -1)); if (e.key === 'Enter' && list[0] && q) { onChange([...selected, list[0].id]); setQ(''); } }} />
      </div>
      <ul className="picker-list">
        {list.slice(0, 50).map((u) => {
          const on = selected.includes(u.id);
          return (
            <li key={u.id}>
              <button className={on ? 'on' : ''} onClick={() => { onChange(on ? selected.filter((x) => x !== u.id) : [...selected, u.id]); setQ(''); }}>
                <Avatar user={u} size={28} presence />
                <span className="list-text"><span className="list-title">{u.displayName}{u.isBot && <span className="bot-tag">App</span>}</span><span className="list-sub">@{u.username}</span></span>
                {on && <Check size={16} className="accent" />}
              </button>
            </li>
          );
        })}
        {!list.length && <li className="muted small picker-empty">No one matches. Invite people from the organization menu.</li>}
      </ul>
    </div>
  );
}

export function NewDMModal({ onClose }: { onClose: () => void }) {
  const org = useOrg()!;
  const [sel, setSel] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try { const c = await openDM(org.id, sel); onClose(); go(`/o/${org.slug}/c/${c.id}`); } catch (e) { errorToast(e); setBusy(false); }
  };
  return (
    <Modal title="New message" onClose={onClose} width={520} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!sel.length} onClick={start}>{sel.length > 1 ? 'Start group message' : 'Start conversation'}</Button></>}>
      <PeoplePicker selected={sel} onChange={setSel} />
    </Modal>
  );
}

export function ChannelDetailsModal({ channelId, onClose }: { channelId: number; onClose: () => void }) {
  const c = useStore((s) => s.channels[channelId]);
  const me = useStore((s) => s.me!);
  const users = useStore((s) => s.users);
  const org = useOrg()!;
  const [topic, setTopic] = useState(c?.topic ?? '');
  const [name, setName] = useState(c?.name ?? '');
  const [adding, setAdding] = useState<number[]>([]);
  const [tab, setTab] = useState<'about' | 'members'>('about');
  if (!c) return null;
  const isAdmin = hasPermission(org, 'channels');
  const save = async (b: Record<string, unknown>) => { try { upsertChannel(await api.patch(`/api/channels/${c.id}`, b)); toast('Saved', 'ok'); } catch (e) { errorToast(e); } };
  const leave = async () => {
    if (c.isPrivate && !confirm(`Leave #${c.name}? You’ll need someone to add you back.`)) return;
    try { await api.post(`/api/channels/${c.id}/leave`); removeChannel(c.id); onClose(); go(orgPath()); } catch (e) { errorToast(e); }
  };
  const archive = async () => {
    if (!confirm(`Archive #${c.name}? It will disappear for everyone.`)) return;
    try { await api.patch(`/api/channels/${c.id}`, { archived: true }); removeChannel(c.id); onClose(); go(orgPath()); } catch (e) { errorToast(e); }
  };
  const add = async () => {
    try { await api.post(`/api/channels/${c.id}/members`, { userIds: adding }); setAdding([]); toast('Added', 'ok'); } catch (e) { errorToast(e); }
  };
  const exportJson = async () => {
    const all: any[] = []; let before: number | undefined;
    for (let i = 0; i < 200; i++) {
      const r = await api.get(`/api/channels/${c.id}/messages?limit=100${before ? `&before=${before}` : ''}`);
      all.unshift(...r.messages);
      if (!r.hasMoreBefore || !r.messages.length) break;
      before = r.messages[0].id;
    }
    const blob = new Blob([JSON.stringify(all.map((m) => ({ id: m.id, at: new Date(m.createdAt).toISOString(), author: users[m.userId]?.username, body: m.body, replies: m.replyCount, attachments: m.attachments.map((a: any) => a.name) })), null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${c.name || 'conversation'}.json`; a.click();
  };
  const title = c.kind === 'channel' ? <span className="title-with-badge">{c.isPrivate ? <Lock size={17} /> : <Hash size={18} />}{c.name}</span> : channelLabel(c, me.id, users);
  return (
    <Modal title={title} onClose={onClose} width={560}>
      {c.kind !== 'dm' && (
        <div className="tabs">
          <button className={tab === 'about' ? 'on' : ''} onClick={() => setTab('about')}>About</button>
          <button className={tab === 'members' ? 'on' : ''} onClick={() => setTab('members')}>Members <span className="muted">{c.memberIds.length}</span></button>
        </div>
      )}
      {tab === 'about' ? (
        <div className="stack">
          {c.kind === 'channel' && (isAdmin) && (
            <Field label="Name"><div className="row"><Input value={name} onChange={(e) => setName(e.target.value)} /><Button disabled={name === c.name} onClick={() => save({ name })}>Rename</Button></div></Field>
          )}
          <Field label="Topic"><Textarea rows={2} value={topic} maxLength={250} onChange={(e) => setTopic(e.target.value)} /></Field>
          {topic !== c.topic && <div className="row-end"><Button variant="primary" onClick={() => save({ topic })}>Save topic</Button></div>}
          <p className="muted small">Created {relative(c.createdAt)}{c.isPrivate ? ' · Private' : c.kind === 'channel' ? ' · Public' : ''}</p>
          <div className="detail-actions">
            <button onClick={() => api.put(`/api/channels/${c.id}/mute`, { muted: !c.muted }).catch(errorToast)}>{c.muted ? <Bell size={16} /> : <BellOff size={16} />}{c.muted ? 'Unmute' : 'Mute'} conversation</button>
            <button onClick={() => exportJson().catch(errorToast)}><Download size={16} />Export messages</button>
            {c.kind !== 'dm' && <button onClick={leave}><LogOut size={16} />Leave {c.kind === 'channel' ? 'channel' : 'conversation'}</button>}
            {c.kind === 'channel' && isAdmin && <button className="danger" onClick={archive}><Archive size={16} />Archive channel</button>}
          </div>
        </div>
      ) : (
        <div className="stack">
          <PeoplePicker selected={adding} onChange={setAdding} exclude={c.memberIds} autoFocus={false} />
          {adding.length > 0 && <div className="row-end"><Button variant="primary" onClick={add}><UserPlus size={15} /> Add {adding.length}</Button></div>}
          <h4 className="section-label">In this {c.kind === 'channel' ? 'channel' : 'conversation'}</h4>
          <ul className="member-table compact">
            {c.memberIds.map((id) => users[id]).filter(Boolean).map((u) => (
              <li key={u.id}>
                <Avatar user={u} size={28} presence /><span className="list-text"><span className="list-title">{u.displayName}</span><span className="list-sub">@{u.username}</span></span>
                {isAdmin && u.id !== me.id && c.kind === 'channel' && <button className="icon-btn" title="Remove" onClick={() => api.del(`/api/channels/${c.id}/members/${u.id}`).catch(errorToast)}><X size={15} /></button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

export function InviteByUsername() {
  const org = useOrg()!;
  const [q, setQ] = useState('');
  const [results, setResults] = useState<User[]>([]);
  const [sent, setSent] = useState<string[]>([]);
  const roles = useStore((s) => s.members[org.id] ?? {});
  const { data, refetch } = useQuery({ queryKey: ['org', org.id, 'invites'], queryFn: () => api.get(`/api/orgs/${org.id}/invites`) });
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => api.get<User[]>(`/api/users/search?q=${encodeURIComponent(q)}`).then(setResults).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [q]);
  const invite = async (username: string) => {
    try { await api.post(`/api/orgs/${org.id}/invite-user`, { username }); setSent([...sent, username]); toast(`Invite sent to @${username}`, 'ok'); refetch(); } catch (e) { errorToast(e); }
  };
  return (
    <section className="stack">
      <div>
        <h4 className="section-label">Invite someone on this server</h4>
        <p className="muted small">They’ll see the invite in the app and can accept it with one click.</p>
      </div>
      <div className="input-icon"><Search size={16} /><Input placeholder="Search by name or @username" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {results.length > 0 && (
        <ul className="member-table compact">
          {results.map((u) => (
            <li key={u.id}>
              <Avatar user={u} size={28} /><span className="list-text"><span className="list-title">{u.displayName}</span><span className="list-sub">@{u.username}</span></span>
              {roles[u.id] ? <span className="muted small">Member</span> : sent.includes(u.username) ? <span className="muted small"><Check size={13} /> Invited</span> : <Button size="sm" onClick={() => invite(u.username)}>Invite</Button>}
            </li>
          ))}
        </ul>
      )}
      {data?.pending?.length > 0 && (
        <>
          <h4 className="section-label">Waiting to accept</h4>
          <ul className="member-table compact">
            {data.pending.map((p: any) => (
              <li key={p.id}>
                <Avatar user={p.user} size={28} /><span className="list-text"><span className="list-title">{p.user.displayName}</span><span className="list-sub">Invited {relative(p.createdAt)}</span></span>
                <button className="icon-btn" title="Cancel invite" onClick={() => api.del(`/api/orgs/${org.id}/user-invites/${p.id}`).then(() => refetch()).catch(errorToast)}><X size={15} /></button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function InviteLinks() {
  const org = useOrg()!;
  const { data, refetch } = useQuery({ queryKey: ['org', org.id, 'invites'], queryFn: () => api.get(`/api/orgs/${org.id}/invites`) });
  const [expires, setExpires] = useState<number | null>(7);
  const [maxUses, setMaxUses] = useState<number | null>(null);
  const linkFor = (code: string) => `${location.origin}/invite/${code}`;
  const create = async () => {
    try { const r = await api.post(`/api/orgs/${org.id}/invites`, { expiresInDays: expires, maxUses }); navigator.clipboard.writeText(linkFor(r.code)).catch(() => {}); toast('Invite link copied', 'ok'); refetch(); } catch (e) { errorToast(e); }
  };
  return (
    <section className="stack">
      <div>
        <h4 className="section-label">Invite links</h4>
        <p className="muted small">{org.requireApproval
          ? 'People who use a link create an account on this server, then wait until an admin approves them under Join requests.'
          : 'Anyone with a link can join straight away. New people create an account on this server first. Turn on approval in Organization settings → General to review each person.'}</p>
      </div>
      <div className="row wrap">
        <select className="input auto" value={String(expires)} onChange={(e) => setExpires(e.target.value === 'null' ? null : Number(e.target.value))}>
          <option value="1">Expires in 1 day</option><option value="7">Expires in 7 days</option><option value="30">Expires in 30 days</option><option value="null">Never expires</option>
        </select>
        <select className="input auto" value={String(maxUses)} onChange={(e) => setMaxUses(e.target.value === 'null' ? null : Number(e.target.value))}>
          <option value="null">Unlimited uses</option><option value="1">1 use</option><option value="5">5 uses</option><option value="25">25 uses</option>
        </select>
        <Button variant="primary" onClick={create}>Create link</Button>
      </div>
      {data?.links?.length > 0 && (
        <ul className="link-list">
          {data.links.map((l: any) => (
            <li key={l.code}>
              <code>{linkFor(l.code)}</code>
              <span className="muted small">{l.uses}{l.maxUses ? `/${l.maxUses}` : ''} used · {l.expiresAt ? `expires ${new Date(l.expiresAt).toLocaleDateString()}` : 'no expiry'}</span>
              <button className="icon-btn" title="Copy" onClick={() => { navigator.clipboard.writeText(linkFor(l.code)); toast('Copied'); }}><Copy size={15} /></button>
              <button className="icon-btn" title="Revoke" onClick={() => api.del(`/api/orgs/${org.id}/invites/${l.code}`).then(() => refetch()).catch(errorToast)}><Trash2 size={15} /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function InviteModal({ onClose }: { onClose: () => void }) {
  const org = useOrg()!;
  const admin = hasPermission(org, 'members');
  return (
    <Modal title={`Invite people to ${org.name}`} onClose={onClose} width={600}>
      {admin ? <div className="stack-lg"><InviteByUsername /><InviteLinks /></div> : <p className="muted">Only admins who manage members can invite people to {org.name}. Ask one of them to send an invite.</p>}
    </Modal>
  );
}

const GROUP_COLORS = ['#c2410c', '#a16207', '#4d7c0f', '#0f766e', '#0369a1', '#4338ca', '#a21caf', '#be123c', '#57534e'];
const GROUP_EMOJI = ['🧗', '🎮', '📚', '🎨', '🏃', '🍳', '🎸', '🌱', '📷', '♟️', '🚴', '🐶', '☕', '🧠', '🎬', '✈️'];

export function CreateGroupModal({ onClose }: { onClose: () => void }) {
  const org = useOrg()!;
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', description: '', emoji: '🌱', color: '#0f766e' });
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try { const g = await api.post<Group>(`/api/orgs/${org.id}/groups`, form); qc.invalidateQueries({ queryKey: ['groups', org.id] }); onClose(); go(`/o/${org.slug}/g/${g.id}`); } catch (e) { errorToast(e); setBusy(false); }
  };
  return (
    <Modal title="Start a group" onClose={onClose} width={520} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!form.name.trim()} onClick={create}>Create group</Button></>}>
      <div className="stack">
        <p className="muted">Groups gather people around an interest, like climbing, book club or a side project. Anyone in {org.name} can find and join them. Each group gets its own channels.</p>
        <div className="group-preview" style={{ '--g': form.color } as React.CSSProperties}><span className="group-tile">{form.emoji}</span><span><strong>{form.name || 'Group name'}</strong><small>{form.description || 'A short description'}</small></span></div>
        <Field label="Name"><Input autoFocus value={form.name} maxLength={64} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Climbing" /></Field>
        <Field label="Description"><Input value={form.description} maxLength={500} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Weekly bouldering, gear talk, trip planning" /></Field>
        <div><span className="field-label">Icon</span><div className="emoji-choices">{GROUP_EMOJI.map((e) => <button key={e} className={form.emoji === e ? 'on' : ''} onClick={() => setForm({ ...form, emoji: e })}>{e}</button>)}</div></div>
        <div><span className="field-label">Color</span><div className="accent-row">{GROUP_COLORS.map((c) => <button key={c} className={`accent-swatch${form.color === c ? ' on' : ''}`} style={{ '--sw': c, '--sw-dark': c } as React.CSSProperties} onClick={() => setForm({ ...form, color: c })}><span /></button>)}</div></div>
      </div>
    </Modal>
  );
}

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  const rows: [string, React.ReactNode][] = [
    ['Jump to a conversation', <><Kbd>{mod}</Kbd><Kbd>K</Kbd></>],
    ['Search messages', <><Kbd>{mod}</Kbd><Kbd>⇧</Kbd><Kbd>F</Kbd></>],
    ['Switch organization', <><Kbd>{mod}</Kbd><Kbd>1</Kbd>…<Kbd>9</Kbd></>],
    ['Previous / next unread', <><Kbd>Alt</Kbd><Kbd>⇧</Kbd><Kbd>↑</Kbd>/<Kbd>↓</Kbd></>],
    ['New message', <><Kbd>{mod}</Kbd><Kbd>⇧</Kbd><Kbd>N</Kbd></>],
    ['Preferences', <><Kbd>{mod}</Kbd><Kbd>,</Kbd></>],
    ['Edit your last message', <Kbd>↑</Kbd>],
    ['Bold / italic', <><Kbd>{mod}</Kbd><Kbd>B</Kbd> / <Kbd>{mod}</Kbd><Kbd>I</Kbd></>],
    ['New line', <><Kbd>⇧</Kbd><Kbd>Enter</Kbd></>],
    ['Close panel or dialog', <Kbd>Esc</Kbd>],
    ['Show shortcuts', <><Kbd>{mod}</Kbd><Kbd>/</Kbd></>],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={480}>
      <ul className="shortcut-list">{rows.map(([l, k]) => <li key={l}><span>{l}</span><span className="keys">{k}</span></li>)}</ul>
    </Modal>
  );
}

export function ImageModal({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="lightbox" onClick={onClose}>
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span>{name}</span>
        <a className="icon-btn" href={url} download={name} title="Download"><Download size={18} /></a>
        <button className="icon-btn" onClick={onClose} title="Close"><X size={18} /></button>
      </div>
      <img src={url} alt={name} onClick={(e) => e.stopPropagation()} />
    </div>
  );
}

