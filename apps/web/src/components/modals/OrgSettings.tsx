import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Users, Link2, Smile, AlertTriangle, Copy, Trash2, Check, Plus, ExternalLink, RefreshCw, UserCheck } from 'lucide-react';
import { Github } from '../GithubIcon';
import { ADMIN_PERMISSIONS, PERMISSION_INFO, DEFAULT_ADMIN_PERMISSIONS, hasPermission, isOrgAdmin, type AdminPermission, type GithubEvent, type JoinRequest, type OrgMember, type Role } from '@hearth/shared';
import { api } from '../../lib/api';
import { get, set, useStore, useOrg, errorToast, toast } from '../../lib/store';
import { invalidateOrg, refreshOrgs, reloadEmoji } from '../../lib/actions';
import { relative } from '../../lib/time';
import { Avatar, Button, Empty, Field, Input, Menu, Modal, Spinner, Switch } from '../ui';
import { OrgBadge } from '../OrgRail';
import { InviteByUsername, InviteLinks } from './Misc';

const ORG_COLORS = ['#c2410c', '#a16207', '#4d7c0f', '#0f766e', '#0369a1', '#4338ca', '#a21caf', '#be123c', '#3f3f46'];

export function OrgSettingsModal({ tab = 'general', onClose }: { tab?: string; onClose: () => void }) {
  const org = useOrg();
  const [t, setT] = useState(tab);
  if (!org) return null;
  const approvals = useStore((s) => s.pendingApprovals[org.id] ?? 0);
  // Each tab shows for whoever holds its permission; owners see everything.
  const tabs = [
    { id: 'general', label: 'General', icon: <Building2 size={16} />, show: hasPermission(org, 'settings') },
    { id: 'members', label: 'Members', icon: <Users size={16} />, show: true },
    { id: 'requests', label: approvals ? `Join requests (${approvals})` : 'Join requests', icon: <UserCheck size={16} />, show: hasPermission(org, 'members') },
    { id: 'invites', label: 'Invites', icon: <Link2 size={16} />, show: hasPermission(org, 'members') },
    { id: 'emoji', label: 'Custom emoji', icon: <Smile size={16} />, show: true },
    { id: 'github', label: 'GitHub', icon: <Github size={16} />, show: hasPermission(org, 'integrations') },
    { id: 'danger', label: org.role === 'owner' ? 'Leave or delete' : 'Leave', icon: <AlertTriangle size={16} />, show: true },
  ].filter((x) => x.show);
  const active = tabs.some((x) => x.id === t) ? t : tabs[0].id;
  return (
    <Modal onClose={onClose} width={880} className="settings-modal" title={<span className="title-with-badge"><OrgBadge org={org} size={24} />{org.name}</span>}>
      <div className="settings">
        <nav className="settings-nav">{tabs.map((x) => <button key={x.id} className={active === x.id ? 'on' : ''} onClick={() => setT(x.id)}>{x.icon}{x.label}</button>)}</nav>
        <div className="settings-pane">
          {active === 'general' && <GeneralTab />}
          {active === 'members' && <MembersTab />}
          {active === 'requests' && <JoinRequestsTab />}
          {active === 'invites' && <div className="stack-lg"><InviteByUsername /><InviteLinks /></div>}
          {active === 'emoji' && <EmojiTab />}
          {active === 'github' && <GithubTab />}
          {active === 'danger' && <DangerTab onClose={onClose} />}
        </div>
      </div>
    </Modal>
  );
}

function GeneralTab() {
  const org = useOrg()!;
  const [name, setName] = useState(org.name);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const patch = async (b: Record<string, unknown>) => {
    setBusy(true);
    try { await api.patch(`/api/orgs/${org.id}`, b); await refreshOrgs(); toast('Saved', 'ok'); } catch (e) { errorToast(e); }
    setBusy(false);
  };
  return (
    <div className="stack-lg">
      <section className="profile-edit">
        <div className="avatar-edit">
          <OrgBadge org={org} size={80} />
          <div className="stack-sm">
            <Button size="sm" onClick={() => file.current?.click()}>Upload icon</Button>
            {org.iconUrl && <Button size="sm" variant="ghost" onClick={() => patch({ iconUrl: null })}>Remove</Button>}
          </div>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={async (e) => {
            const f = e.target.files?.[0]; if (!f) return;
            try { const a = await api.upload(f, { image: true }); patch({ iconUrl: a.url }); } catch (err) { errorToast(err); }
          }} />
        </div>
        <div className="stack grow">
          <Field label="Organization name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} /></Field>
          <div>
            <span className="field-label">Color</span>
            <div className="accent-row">{ORG_COLORS.map((c) => <button key={c} className={`accent-swatch${org.color === c ? ' on' : ''}`} style={{ '--sw': c, '--sw-dark': c } as React.CSSProperties} onClick={() => patch({ color: c })}><span /></button>)}</div>
          </div>
          <div className="row-end"><Button variant="primary" loading={busy} disabled={!name.trim() || name === org.name} onClick={() => patch({ name })}>Save</Button></div>
        </div>
      </section>
      <section className="stack">
        <h4 className="section-label">Who can join</h4>
        <Switch checked={org.requireApproval} onChange={(v) => patch({ requireApproval: v })}
          label="Approve new members"
          description="People who open an invite link wait under Join requests until an admin who manages members lets them in. In-app invites you send by username don’t need approval." />
      </section>
    </div>
  );
}

function JoinRequestsTab() {
  const org = useOrg()!;
  const { data, isLoading, refetch } = useQuery({ queryKey: ['org', org.id, 'join-requests'], queryFn: () => api.get<JoinRequest[]>(`/api/orgs/${org.id}/join-requests`) });
  useEffect(() => { if (data) set((s) => ({ pendingApprovals: { ...s.pendingApprovals, [org.id]: data.length } })); }, [data, org.id]);
  const answer = async (r: JoinRequest, action: 'approve' | 'deny') => {
    if (action === 'deny' && !confirm(`Deny ${r.user.displayName}’s request to join ${org.name}?`)) return;
    try { await api.post(`/api/orgs/${org.id}/join-requests/${r.id}/${action}`); toast(action === 'approve' ? `${r.user.displayName} joined ${org.name}` : 'Request denied', 'ok'); refetch(); invalidateOrg(org.id); } catch (e) { errorToast(e); }
  };
  if (isLoading || !data) return <div className="center"><Spinner /></div>;
  return (
    <div className="stack">
      <p className="muted small">{org.requireApproval
        ? 'People who used an invite link and are waiting for you to let them in. Check you know who they are before approving.'
        : 'Approval is off, so invite links add people straight away. Turn it on in General to review each person here first.'}</p>
      {!data.length ? <Empty icon={<UserCheck size={22} />} title="No one is waiting">New requests show up here, and admins who manage members get a notification.</Empty> : (
        <ul className="member-table">
          {data.map((r) => (
            <li key={r.id}>
              <Avatar user={r.user} size={34} />
              <span className="list-text"><span className="list-title">{r.user.displayName}</span><span className="list-sub">@{r.user.username} · asked {relative(r.createdAt)}</span></span>
              <Button size="sm" variant="ghost" onClick={() => answer(r, 'deny')}>Deny</Button>
              <Button size="sm" variant="primary" onClick={() => answer(r, 'approve')}>Approve</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const roleLabel = (r: Role) => (r === 'owner' ? 'Owner' : r === 'admin' ? 'Admin' : 'Member');

function MembersTab() {
  const org = useOrg()!;
  const me = useStore((s) => s.me!);
  const online = useStore((s) => s.online);
  const { data } = useQuery({ queryKey: ['org', org.id, 'members'], queryFn: () => api.get<{ members: OrgMember[] }>(`/api/orgs/${org.id}`) });
  const [q, setQ] = useState('');
  const [menu, setMenu] = useState<{ el: HTMLElement; m: OrgMember } | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const canRoles = hasPermission(org, 'roles');
  const canMembers = hasPermission(org, 'members');
  const owner = org.role === 'owner';
  const list = (data?.members ?? []).filter((u) => !q || u.displayName.toLowerCase().includes(q.toLowerCase()) || u.username.includes(q.toLowerCase()))
    .sort((a, b) => Number(a.isBot) - Number(b.isBot) || a.displayName.localeCompare(b.displayName));
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); invalidateOrg(org.id); } catch (e) { errorToast(e); } };
  // Mirrors the server's rules, so the menu only offers what will work.
  const outranks = (m: OrgMember) => owner || (m.role !== 'owner' && m.permissions.every((p) => org.permissions.includes(p)));
  const manageable = (m: OrgMember) => !m.isBot && m.id !== me.id && ((canRoles && outranks(m)) || (canMembers && (m.role === 'member' || (m.role === 'admin' && canRoles && outranks(m)))));
  if (!data) return <div className="center"><Spinner /></div>;
  return (
    <div className="stack">
      <div className="row"><Input placeholder={`Search ${list.length} members`} value={q} onChange={(e) => setQ(e.target.value)} />{canMembers && <Button onClick={() => set({ modal: { kind: 'invite' } })}><Plus size={15} /> Invite</Button>}</div>
      {isOrgAdmin(org) && (
        <p className="muted small">Owners can do everything. Admins can do only what their permissions allow; members can’t change the organization.</p>
      )}
      <ul className="member-table">
        {list.map((u) => (
          <li key={u.id} className={editing === u.id ? 'expanded' : undefined}>
            <Avatar user={u} size={34} presence />
            <span className="list-text"><span className="list-title">{u.displayName}{u.id === me.id && <span className="muted"> (you)</span>}{u.isBot && <span className="bot-tag">App</span>}</span><span className="list-sub">@{u.username}{online.has(u.id) ? ' · active' : ''}</span></span>
            <span className={`role-pill role-${u.role}`} title={u.role === 'admin' ? u.permissions.map((p) => PERMISSION_INFO[p].label).join(', ') : undefined}>
              {roleLabel(u.role)}{u.role === 'admin' ? ` · ${u.permissions.length}` : ''}
            </span>
            {manageable(u) && <Button size="sm" variant="ghost" onClick={(e) => setMenu({ el: e.currentTarget, m: u })}>Manage</Button>}
            {editing === u.id && <PermissionEditor member={u} onDone={() => { setEditing(null); invalidateOrg(org.id); }} />}
          </li>
        ))}
      </ul>
      {menu && <Menu anchor={menu.el} placement="bottom-end" onClose={() => setMenu(null)} items={[
        ...(canRoles && outranks(menu.m) ? [
          { header: 'Role' },
          ...(['member', 'admin', ...(owner ? ['owner'] : [])] as Role[]).map((r) => ({
            label: roleLabel(r), hint: menu.m.role === r ? <Check size={14} /> : undefined,
            onClick: () => {
              if (r === menu.m.role) return;
              if (r === 'owner' && !confirm(`Make ${menu.m.displayName} an owner? Owners can do everything, including deleting ${org.name}.`)) return;
              act(async () => { await api.patch(`/api/orgs/${org.id}/members/${menu.m.id}`, { role: r }); if (r === 'admin') setEditing(menu.m.id); });
            },
          })),
          ...(menu.m.role === 'admin' ? [{ label: 'Edit permissions…', onClick: () => setEditing(menu.m.id) }] : []),
        ] : []),
        ...(canMembers && (menu.m.role === 'member' || (canRoles && outranks(menu.m))) ? [
          { divider: true },
          { label: 'Remove from organization', danger: true, onClick: () => { if (confirm(`Remove ${menu.m.displayName} from ${org.name}?`)) act(() => api.del(`/api/orgs/${org.id}/members/${menu.m.id}`)); } },
        ] : []),
      ]} />}
    </div>
  );
}

/** Pick which admin permissions someone has. You can only hand out permissions you hold. */
function PermissionEditor({ member, onDone }: { member: OrgMember; onDone: () => void }) {
  const org = useOrg()!;
  const [sel, setSel] = useState<AdminPermission[]>(member.permissions.length ? member.permissions : DEFAULT_ADMIN_PERMISSIONS);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await api.patch(`/api/orgs/${org.id}/members/${member.id}`, { role: 'admin', permissions: sel }); toast(`Updated ${member.displayName}’s permissions`, 'ok'); onDone(); } catch (e) { errorToast(e); }
    setBusy(false);
  };
  return (
    <div className="permission-editor stack-sm">
      {ADMIN_PERMISSIONS.map((p) => {
        const mine = org.permissions.includes(p);
        return (
          <Switch key={p} checked={sel.includes(p)} onChange={(v) => mine && setSel(v ? [...sel, p] : sel.filter((x) => x !== p))}
            label={<>{PERMISSION_INFO[p].label}{!mine && <span className="muted small"> (you don’t have this)</span>}</>}
            description={PERMISSION_INFO[p].description} />
        );
      })}
      <div className="row-end">
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!sel.length} onClick={save}>Save permissions</Button>
      </div>
    </div>
  );
}

function EmojiTab() {
  const org = useOrg()!;
  const me = useStore((s) => s.me!);
  const emoji = useStore((s) => s.emoji[org.id] ?? []);
  const users = useStore((s) => s.users);
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const upload = async () => {
    if (!file || !name) return;
    setBusy(true);
    const fd = new FormData(); fd.append('name', name); fd.append('file', file);
    try { await api.post(`/api/orgs/${org.id}/emoji`, fd); setName(''); setFile(null); await reloadEmoji(org.id); toast(`:${name}: added`, 'ok'); } catch (e) { errorToast(e); }
    setBusy(false);
  };
  return (
    <div className="stack-lg">
      <section className="emoji-upload">
        <button className="emoji-drop" onClick={() => input.current?.click()}>
          {file ? <img src={URL.createObjectURL(file)} alt="" /> : <><Plus size={20} /><span className="small">Image</span></>}
        </button>
        <div className="stack grow">
          <Field label="Name" hint="People type :name: to use it. Square images around 128px look best (PNG, GIF, JPEG or WebP, under 1 MB).">
            <Input value={name} placeholder="party-parrot" onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_+-]/g, ''))} maxLength={32} />
          </Field>
          <div className="row-end"><Button variant="primary" loading={busy} disabled={!file || !name} onClick={upload}>Add emoji</Button></div>
        </div>
        <input ref={input} type="file" accept="image/png,image/gif,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); if (!name) setName(f.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_+-]/g, '-').slice(0, 32)); } }} />
      </section>
      <section>
        <h4 className="section-label">{emoji.length} custom emoji</h4>
        {!emoji.length ? <Empty icon={<Smile size={22} />} title="No custom emoji yet">Add your team’s inside jokes, logos and reactions.</Empty> : (
          <ul className="emoji-table">
            {emoji.map((e) => (
              <li key={e.id}>
                <img src={e.url} alt="" />
                <code>:{e.name}:</code>
                <span className="muted small">{users[e.createdBy]?.displayName ?? ''}</span>
                {(e.createdBy === me.id || hasPermission(org, 'moderation')) && <button className="icon-btn" title="Delete" onClick={() => { if (confirm(`Delete :${e.name}:?`)) api.del(`/api/orgs/${org.id}/emoji/${e.id}`).then(() => reloadEmoji(org.id)).catch(errorToast); }}><Trash2 size={15} /></button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const EVENT_LABELS: Record<GithubEvent, string> = { pull_request: 'Pull requests', issues: 'Issues', push: 'Pushes', release: 'Releases', workflow_run: 'CI runs', review: 'Reviews', issue_comment: 'Comments' };

function GithubTab() {
  const org = useOrg()!;
  const qc = useQueryClient();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['org', org.id, 'github'], queryFn: () => api.get(`/api/orgs/${org.id}/github`) });
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  if (isLoading || !data) return <div className="center"><Spinner /></div>;

  const connect = async () => {
    setBusy(true);
    try { const r = await api.put(`/api/orgs/${org.id}/github`, { token }); setToken(''); toast(`Connected as ${r.login}`, 'ok'); refetch(); invalidateOrg(org.id); } catch (e) { errorToast(e); }
    setBusy(false);
  };

  if (!data.connected) {
    return (
      <div className="stack-lg">
        <section className="gh-hero">
          <span className="gh-logo"><Github size={26} /></span>
          <div>
            <h3>Connect GitHub</h3>
            <p className="muted">Post pull requests, issues, CI results and releases to channels, and ask the GitHub bot questions like “open PRs in api” or “what changed this week”. Answers come straight from GitHub.</p>
          </div>
        </section>
        <ol className="steps">
          <li>Create a <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">fine-grained personal access token <ExternalLink size={12} /></a>. Under <em>Repository access</em>, pick the repositories this organization may see.</li>
          <li>Give it read-only access to <strong>Contents, Issues, Pull requests, Actions, Metadata</strong>. Add <strong>Webhooks: read &amp; write</strong> if your server has a public URL and you want instant updates.</li>
          <li>Paste the token below. It’s stored encrypted on your server.</li>
        </ol>
        <div className="row">
          <Input type="password" placeholder="github_pat_…" value={token} onChange={(e) => setToken(e.target.value.trim())} />
          <Button variant="primary" loading={busy} disabled={token.length < 10} onClick={connect}>Connect</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack-lg">
      <section className="gh-connected">
        <span className="gh-logo sm"><Github size={18} /></span>
        <span><strong>Connected</strong> as {data.login} · {relative(data.connectedAt)}</span>
        <span className="grow" />
        <Button size="sm" variant="ghost" onClick={() => { const t = prompt('Paste a new token'); if (t) api.put(`/api/orgs/${org.id}/github`, { token: t }).then(() => { toast('Token updated', 'ok'); refetch(); }).catch(errorToast); }}><RefreshCw size={14} /> Replace token</Button>
        <Button size="sm" variant="danger" onClick={() => { if (confirm('Disconnect GitHub? Channel subscriptions stay, but nothing will be posted until you reconnect.')) api.del(`/api/orgs/${org.id}/github`).then(() => refetch()).catch(errorToast); }}>Disconnect</Button>
      </section>
      <AddSubscription orgId={org.id} events={data.events} onAdded={() => qc.invalidateQueries({ queryKey: ['org', org.id, 'github'] })} />
      <section>
        <h4 className="section-label">Channel subscriptions</h4>
        {!data.subscriptions.length ? <p className="muted">No repositories followed yet.</p> : (
          <ul className="sub-list">
            {data.subscriptions.map((s: any) => <SubscriptionRow key={s.id} s={s} orgId={org.id} allEvents={data.events} onChange={() => refetch()} />)}
          </ul>
        )}
        <p className="muted small gh-note">
          {data.publicUrl ? 'New subscriptions try to register a webhook automatically. ' : 'Your server has no public URL (HEARTH_PUBLIC_URL), so updates are checked '}
          {data.publicUrl ? `If that fails, updates are checked every ${data.pollSeconds} seconds instead.` : `every ${data.pollSeconds} seconds.`}
        </p>
      </section>
    </div>
  );
}

function AddSubscription({ orgId, events, onAdded }: { orgId: number; events: GithubEvent[]; onAdded: () => void }) {
  const channels = useStore((s) => Object.values(s.channels).filter((c) => c.orgId === orgId && c.kind === 'channel'));
  const { data: repos } = useQuery({ queryKey: ['org', orgId, 'github', 'repos'], queryFn: () => api.get<any[]>(`/api/orgs/${orgId}/github/repos`) });
  const [repo, setRepo] = useState('');
  const [channelId, setChannelId] = useState<number>(channels[0]?.id ?? 0);
  const [sel, setSel] = useState<GithubEvent[]>(['pull_request', 'issues', 'release', 'workflow_run', 'review']);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!channelId && channels[0]) setChannelId(channels[0].id); }, [channels.length]);
  const add = async () => {
    setBusy(true);
    try { const r = await api.post(`/api/orgs/${orgId}/github/subscriptions`, { repo, channelId, events: sel }); toast(r.webhook ? 'Following with instant updates' : 'Following', 'ok'); setRepo(''); onAdded(); } catch (e) { errorToast(e); }
    setBusy(false);
  };
  return (
    <section className="gh-add">
      <h4 className="section-label">Follow a repository</h4>
      <div className="settings-grid">
        <Field label="Repository">
          <Input list="gh-repos" placeholder="owner/name" value={repo} onChange={(e) => setRepo(e.target.value.trim())} />
          <datalist id="gh-repos">{repos?.map((r) => <option key={r.fullName} value={r.fullName}>{r.private ? 'private' : 'public'}</option>)}</datalist>
        </Field>
        <Field label="Post to">
          <select className="input" value={channelId} onChange={(e) => setChannelId(Number(e.target.value))}>
            {channels.sort((a, b) => a.name.localeCompare(b.name)).map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
          </select>
        </Field>
      </div>
      <div className="chip-toggle">
        {events.map((e) => <button key={e} className={sel.includes(e) ? 'on' : ''} onClick={() => setSel(sel.includes(e) ? sel.filter((x) => x !== e) : [...sel, e])}>{sel.includes(e) && <Check size={13} />}{EVENT_LABELS[e]}</button>)}
      </div>
      <div className="row-end"><Button variant="primary" loading={busy} disabled={!/^[\w.-]+\/[\w.-]+$/.test(repo) || !channelId || !sel.length} onClick={add}>Follow</Button></div>
    </section>
  );
}

function SubscriptionRow({ s, orgId, allEvents, onChange }: { s: any; orgId: number; allEvents: GithubEvent[]; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const toggle = (e: GithubEvent) => {
    const events = s.events.includes(e) ? s.events.filter((x: string) => x !== e) : [...s.events, e];
    if (!events.length) return;
    api.patch(`/api/orgs/${orgId}/github/subscriptions/${s.id}`, { events }).then(onChange).catch(errorToast);
  };
  return (
    <li>
      <div className="sub-head">
        <Github size={15} />
        <a href={`https://github.com/${s.repo}`} target="_blank" rel="noreferrer"><strong>{s.repo}</strong></a>
        <span className="muted">→ #{s.channelName}</span>
        <span className="grow" />
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? 'Done' : 'Edit'}</Button>
        <button className="icon-btn" title="Unfollow" onClick={() => { if (confirm(`Stop posting ${s.repo} to #${s.channelName}?`)) api.del(`/api/orgs/${orgId}/github/subscriptions/${s.id}`).then(onChange).catch(errorToast); }}><Trash2 size={15} /></button>
      </div>
      {open ? (
        <div className="stack-sm sub-edit">
          <div className="chip-toggle">{allEvents.map((e) => <button key={e} className={s.events.includes(e) ? 'on' : ''} onClick={() => toggle(e)}>{s.events.includes(e) && <Check size={13} />}{EVENT_LABELS[e]}</button>)}</div>
          {s.webhookUrl && (
            <div className="webhook-box small">
              <p className="muted">To set up the webhook by hand: in the repository’s <em>Settings → Webhooks</em>, use this URL and secret, with content type <code>application/json</code>.</p>
              <CopyRow label="Payload URL" value={s.webhookUrl} />
              <CopyRow label="Secret" value={s.webhookSecret} secret />
            </div>
          )}
        </div>
      ) : <div className="sub-events">{s.events.map((e: GithubEvent) => <span key={e} className="pill">{EVENT_LABELS[e]}</span>)}</div>}
    </li>
  );
}

export function CopyRow({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  return (
    <div className="copy-row">
      <span className="muted">{label}</span>
      <code onClick={() => setShown(true)}>{shown ? value : '••••••••••••••••'}</code>
      <button className="icon-btn" title="Copy" onClick={() => { navigator.clipboard.writeText(value); toast('Copied'); }}><Copy size={14} /></button>
    </div>
  );
}

function DangerTab({ onClose }: { onClose: () => void }) {
  const org = useOrg()!;
  const me = useStore((s) => s.me!);
  const [confirmName, setConfirmName] = useState('');
  const leave = async () => {
    if (!confirm(`Leave ${org.name}? You’ll need a new invite to come back.`)) return;
    try { await api.del(`/api/orgs/${org.id}/members/${me.id}`); onClose(); set({ orgs: get().orgs.filter((o) => o.id !== org.id) }); location.href = '/'; } catch (e) { errorToast(e); }
  };
  const del = async () => {
    try { await api.del(`/api/orgs/${org.id}`); onClose(); location.href = '/'; } catch (e) { errorToast(e); }
  };
  return (
    <div className="stack-lg">
      <section className="danger-box">
        <div><strong>Leave {org.name}</strong><p className="muted small">You’ll lose access to its channels and messages.</p></div>
        <Button variant="danger" onClick={leave}>Leave</Button>
      </section>
      {org.role === 'owner' && (
        <section className="danger-box column">
          <div><strong>Delete {org.name}</strong><p className="muted small">Permanently deletes every channel, message, group and file reference in this organization for everyone. This can’t be undone.</p></div>
          <Field label={<>Type <strong>{org.name}</strong> to confirm</>}><Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} /></Field>
          <div className="row-end"><Button variant="danger" disabled={confirmName !== org.name} onClick={del}>Delete organization</Button></div>
        </section>
      )}
    </div>
  );
}
