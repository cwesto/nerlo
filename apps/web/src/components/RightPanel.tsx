import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { X, MessageSquare, Search as SearchIcon, Pin, Users, UserPlus, Lock } from 'lucide-react';
import { searchDecrypted } from '../lib/e2ee';
import { Github } from './GithubIcon';
import type { Message } from '@hearth/shared';
import { api } from '../lib/api';
import { get, set, useStore, upsertMessages, displayName, errorToast, useOrg } from '../lib/store';
import { loadThread, openDM, loadLatest } from '../lib/actions';
import { MessageItem, useRenderCtx } from './Message';
import { Composer } from './Composer';
import { TypingIndicator, shouldGroup } from './MessageList';
import { Avatar, Button, Empty, IconButton, Input, Spinner } from './ui';
import { renderSnippet, renderMarkdown } from '../lib/markdown';
import { relative, timeOf } from '../lib/time';
import { channelLabel } from './Sidebar';

export function RightPanel() {
  const panel = useStore((s) => s.panel)!;
  const close = () => set({ panel: null });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.modal,.popover')) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <aside className="panel">
      {panel.kind === 'thread' && <ThreadPanel rootId={panel.id} onClose={close} />}
      {panel.kind === 'members' && <MembersPanel onClose={close} />}
      {panel.kind === 'pins' && <PinsPanel onClose={close} />}
      {panel.kind === 'search' && <SearchPanel initial={panel.q} onClose={close} />}
      {panel.kind === 'profile' && <ProfilePanel userId={panel.userId} onClose={close} />}
    </aside>
  );
}

function PanelHead({ title, sub, onClose, icon }: { title: React.ReactNode; sub?: React.ReactNode; onClose: () => void; icon?: React.ReactNode }) {
  return (
    <header className="panel-head">
      {icon}
      <div className="panel-titles"><h3>{title}</h3>{sub && <span className="panel-sub">{sub}</span>}</div>
      <IconButton label="Close" onClick={onClose}><X size={18} /></IconButton>
    </header>
  );
}

function useCurrentChannelId() {
  const [loc] = useLocation();
  return Number(loc.match(/\/c\/(\d+)/)?.[1]) || null;
}

function ThreadPanel({ rootId, onClose }: { rootId: number; onClose: () => void }) {
  const root = useStore((s) => s.messages[rootId]);
  const replyIds = useStore((s) => s.threads[rootId]);
  const messages = useStore((s) => s.messages);
  const channel = useStore((s) => (root ? s.channels[root.channelId] : undefined));
  const me = useStore((s) => s.me!.id);
  const users = useStore((s) => s.users);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { loadThread(rootId).catch((e) => setError(e.message)); }, [rootId]);
  useEffect(() => {
    const el = document.querySelector('.thread-scroll');
    if (el) el.scrollTop = el.scrollHeight;
  }, [replyIds?.length]);

  const replies = (replyIds ?? []).map((id) => messages[id]).filter(Boolean);
  return (
    <>
      <PanelHead title="Thread" sub={channel ? (channel.kind === 'channel' ? `#${channel.name}` : channelLabel(channel, me, users)) : undefined} onClose={onClose} icon={<MessageSquare size={17} className="muted" />} />
      {error ? <div className="panel-body"><p className="muted">{error}</p></div> : !root || !replyIds ? <div className="panel-body center"><Spinner /></div> : (
        <>
          <div className="panel-body thread-scroll">
            <div className="thread-root"><MessageItem m={root} grouped={false} inThread /></div>
            {replies.length > 0 && <div className="thread-count-divider"><span>{replies.length} {replies.length === 1 ? 'reply' : 'replies'}</span></div>}
            {replies.map((m, i) => <MessageItem key={m.id} m={m} grouped={shouldGroup(replies[i - 1], m)} tail={!shouldGroup(m, replies[i + 1])} inThread />)}
          </div>
          <TypingIndicator channelId={root.channelId} parentId={rootId} />
          {channel?.isMember && <Composer channelId={root.channelId} parentId={rootId} placeholder="Reply…" />}
        </>
      )}
    </>
  );
}

function MembersPanel({ onClose }: { onClose: () => void }) {
  const channelId = useCurrentChannelId();
  const c = useStore((s) => (channelId ? s.channels[channelId] : undefined));
  const users = useStore((s) => s.users);
  const online = useStore((s) => s.online);
  const [q, setQ] = useState('');
  if (!c) return <PanelHead title="Members" onClose={onClose} />;
  const list = c.memberIds.map((id) => users[id]).filter((u) => u && (!q || u.displayName.toLowerCase().includes(q.toLowerCase()) || u.username.includes(q.toLowerCase())))
    .sort((a, b) => Number(online.has(b.id)) - Number(online.has(a.id)) || a.displayName.localeCompare(b.displayName));
  return (
    <>
      <PanelHead title="Members" sub={`${c.memberIds.length} in ${c.kind === 'channel' ? '#' + c.name : 'this conversation'}`} onClose={onClose} icon={<Users size={17} className="muted" />} />
      <div className="panel-body">
        <div className="panel-pad"><Input placeholder="Find a member" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {c.kind !== 'dm' && <button className="list-row" onClick={() => set({ modal: { kind: 'channel-details', channelId: c.id } })}><span className="list-icon"><UserPlus size={17} /></span><span>Add people</span></button>}
        {list.map((u) => (
          <button key={u.id} className="list-row" onClick={() => set({ panel: { kind: 'profile', userId: u.id } })}>
            <Avatar user={u} size={32} presence />
            <span className="list-text"><span className="list-title">{u.displayName}{u.isBot && <span className="bot-tag">App</span>}</span><span className="list-sub">{u.statusEmoji} {u.statusText || `@${u.username}`}</span></span>
          </button>
        ))}
      </div>
    </>
  );
}

function PinsPanel({ onClose }: { onClose: () => void }) {
  const channelId = useCurrentChannelId();
  const [pins, setPins] = useState<Message[] | null>(null);
  const messages = useStore((s) => s.messages);
  useEffect(() => { if (channelId) api.get<Message[]>(`/api/channels/${channelId}/pins`).then((p) => { upsertMessages(p); setPins(p); }).catch(errorToast); }, [channelId]);
  const live = (pins ?? []).map((p) => messages[p.id] ?? p).filter((m) => m.pinned && !m.deleted);
  return (
    <>
      <PanelHead title="Pinned" onClose={onClose} icon={<Pin size={17} className="muted" />} />
      <div className="panel-body">
        {!pins ? <div className="center"><Spinner /></div> : !live.length ? <Empty icon={<Pin size={22} />} title="Nothing pinned yet">Pin important messages from the message menu so they’re easy to find.</Empty>
          : live.map((m) => <div key={m.id} className="result-card"><MessageItem m={m} grouped={false} inThread /></div>)}
      </div>
    </>
  );
}

export function SearchPanel({ initial, onClose }: { initial: string; onClose: () => void }) {
  const org = useOrg();
  const [q, setQ] = useState(initial);
  const [results, setResults] = useState<(Message & { snippet?: string })[] | null>(null);
  const [localCount, setLocalCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const channels = useStore((s) => s.channels);
  const users = useStore((s) => s.users);
  const ctx = useRenderCtx();
  const [, navigate] = useLocation();

  useEffect(() => {
    if (!q.trim() || !org) { setResults(null); return; }
    const t = setTimeout(async () => {
      setBusy(true);
      // Filters: in:#channel from:@user
      let text = q; let channelId: number | undefined; let from: number | undefined;
      text = text.replace(/\bin:#?([\w-]+)/, (_, n) => { channelId = Object.values(channels).find((c) => c.orgId === org.id && c.name === n)?.id; return ''; });
      text = text.replace(/\bfrom:@?([\w.-]+)/, (_, n) => { from = Object.values(users).find((u) => u.username === n.toLowerCase())?.id; return ''; });
      const params = new URLSearchParams({ q: text.trim() });
      if (channelId) params.set('channelId', String(channelId));
      if (from) params.set('from', String(from));
      try {
        const r = await api.get(`/api/orgs/${org.id}/search?${params}`);
        upsertMessages(r.messages);
        // Encrypted DMs can't be searched on the server: search what this device has decrypted.
        const local = searchDecrypted(text.trim(), org.id).filter((m) => (!channelId || m.channelId === channelId) && (!from || m.userId === from));
        setResults([...local, ...r.messages].sort((a, b) => b.createdAt - a.createdAt));
        setLocalCount(local.length);
      } catch (e) { errorToast(e); }
      setBusy(false);
    }, 250);
    return () => clearTimeout(t);
  }, [q, org?.id]);
  // Load recent history of encrypted DMs so there's something to search on this device.
  useEffect(() => {
    if (!org) return;
    const s = get();
    for (const c of Object.values(s.channels).filter((c) => c.orgId === org.id && c.e2ee && c.isMember).slice(0, 25))
      if (!s.lists[c.id]?.loaded) loadLatest(c.id).catch(() => {});
  }, [org?.id]);

  const open = (m: Message) => navigate(`/o/${org!.slug}/c/${m.channelId}?${m.parentId ? `thread=${m.parentId}&` : ''}msg=${m.parentId ?? m.id}`);
  return (
    <>
      <PanelHead title="Search" onClose={onClose} icon={<SearchIcon size={17} className="muted" />} />
      <div className="panel-body">
        <div className="panel-pad">
          <Input autoFocus placeholder="Search messages" value={q} onChange={(e) => setQ(e.target.value)} />
          <p className="muted small search-hint">Narrow it down with <code>in:#channel</code> or <code>from:@name</code></p>
        </div>
        {busy && !results && <div className="center"><Spinner /></div>}
        {results && localCount > 0 && <p className="muted small panel-pad search-hint"><Lock size={11} /> Includes {localCount} result{localCount === 1 ? '' : 's'} from encrypted DMs, searched on this device.</p>}
        {results && !results.length && <Empty icon={<SearchIcon size={22} />} title="No matches">Try fewer or different words.</Empty>}
        {results?.map((m) => {
          const c = channels[m.channelId];
          return (
            <button key={m.id} className="search-result" onClick={() => open(m)}>
              <div className="search-meta">
                <Avatar user={users[m.userId]} size={20} />
                <strong>{displayName(users[m.userId])}</strong>
                <span className="muted">{c ? (c.kind === 'channel' ? `#${c.name}` : 'Direct message') : ''}</span>
                <span className="muted">· {relative(m.createdAt)}</span>
              </div>
              <div className="search-snippet">{m.snippet ? renderSnippet(m.snippet, ctx) : renderMarkdown(m.body, ctx)}</div>
            </button>
          );
        })}
      </div>
    </>
  );
}

function ProfilePanel({ userId, onClose }: { userId: number; onClose: () => void }) {
  const u = useStore((s) => s.users[userId]);
  const online = useStore((s) => s.online.has(userId));
  const org = useOrg();
  const role = useStore((s) => (s.orgId ? s.members[s.orgId]?.[userId] : undefined));
  const me = useStore((s) => s.me!);
  const [, navigate] = useLocation();
  const localTime = useMemo(() => timeOf(Date.now()), []);
  if (!u) return <PanelHead title="Profile" onClose={onClose} />;
  return (
    <>
      <PanelHead title="Profile" onClose={onClose} />
      <div className="panel-body profile">
        <div className="profile-hero">
          <Avatar user={u} size={120} className="profile-avatar" />
        </div>
        <div className="panel-pad">
          <h2 className="profile-name">{u.displayName} {u.isBot && <span className="bot-tag">App</span>}</h2>
          <p className="muted">@{u.username}{role && role !== 'member' ? ` · ${role === 'owner' ? 'Owner' : 'Admin'}` : ''}</p>
          {(u.statusText || u.statusEmoji) && <p className="profile-status">{u.statusEmoji} {u.statusText}</p>}
          {!u.isBot && <p className="profile-presence"><span className={`dot${online ? ' on' : ''}`} />{online ? 'Active now' : 'Away'}{userId === me.id ? '' : ` · Your local time ${localTime}`}</p>}
          {u.isBot && <p className="muted small"><Github size={13} /> Posts GitHub updates and answers questions about your repositories. Mention @github or start a message with /gh.</p>}
          <div className="profile-actions">
            <Button variant="primary" onClick={async () => { try { const c = await openDM(org!.id, userId === me.id ? [] : [userId]); navigate(`/o/${org!.slug}/c/${c.id}`); onClose(); } catch (e) { errorToast(e); } }}>
              <MessageSquare size={15} /> {userId === me.id ? 'Notes to self' : 'Message'}
            </Button>
            {userId === me.id && <Button onClick={() => set({ modal: { kind: 'settings', tab: 'profile' } })}>Edit profile</Button>}
          </div>
        </div>
      </div>
    </>
  );
}

