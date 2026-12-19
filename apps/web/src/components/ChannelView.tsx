import { useEffect, useState } from 'react';
import { Headphones, Pin, Info, ChevronLeft, BellOff, Users } from 'lucide-react';
import type { Channel } from '@hearth/shared';
import { api } from '../lib/api';
import { get, set, useStore, upsertChannel, errorToast, useOrg } from '../lib/store';
import { loadAround, loadLatest, markRead } from '../lib/actions';
import { huddle, useHuddle } from '../lib/huddle';
import { MessageList } from './MessageList';
import { Composer } from './Composer';
import { Avatar, Button, IconButton, Spinner } from './ui';
import { channelLabel, ConvAvatar } from './Sidebar';
import { useGroups } from '../lib/queries';
import { rememberChannel, openSidebar } from '../views/Shell';
import { renderMarkdown } from '../lib/markdown';
import { useRenderCtx } from './Message';
import { EncryptionBadge, EncryptionBanner } from './Security';
import { DisappearingMenu } from './DisappearingMenu';

export function ChannelView({ channelId }: { channelId: number }) {
  const channel = useStore((s) => s.channels[channelId]);
  const [peek, setPeek] = useState<Channel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const c = channel ?? peek;
  const org = useOrg();

  useEffect(() => {
    if (channel) return;
    api.get<Channel>(`/api/channels/${channelId}`).then((ch) => { if (ch.isMember) upsertChannel(ch); else setPeek(ch); }).catch((e) => setError(e.message));
  }, [channelId, !!channel]);

  useEffect(() => {
    const jump = Number(new URLSearchParams(location.search).get('msg'));
    const thread = Number(new URLSearchParams(location.search).get('thread'));
    (jump ? loadAround(channelId, jump) : loadLatest(channelId)).catch((e) => setError(e.message));
    if (thread) set({ panel: { kind: 'thread', id: thread } });
    else if (get().panel?.kind === 'thread' || get().panel?.kind === 'pins') set({ panel: null });
  }, [channelId]);

  useEffect(() => {
    if (!c?.isMember) return;
    rememberChannel(c.orgId, c.id);
    const onFocus = () => markRead(channelId);
    if (document.hasFocus()) markRead(channelId);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [channelId, c?.isMember, c?.lastMessageId]);

  if (error) return <div className="main-loading"><p className="muted">{error}</p></div>;
  if (!c || !org) return <div className="main-loading"><Spinner /></div>;
  if (c.orgId !== org.id) return <div className="main-loading"><Spinner /></div>;

  return (
    <div className="channel">
      <ChannelHeader c={c} />
      <EncryptionBanner c={c} />
      <MessageList channelId={c.id} channel={c} />
      {c.isMember ? <Composer channelId={c.id} placeholder={placeholderFor(c)} /> : <JoinBar c={c} onJoined={() => setPeek(null)} />}
    </div>
  );
}

function placeholderFor(c: Channel) {
  const s = useStore.getState();
  return c.kind === 'channel' ? `Message #${c.name}` : `Message ${channelLabel(c, s.me!.id, s.users)}`;
}

function JoinBar({ c, onJoined }: { c: Channel; onJoined: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="join-bar">
      <p>You’re previewing <strong>#{c.name}</strong>.</p>
      <Button variant="primary" loading={busy} onClick={async () => {
        setBusy(true);
        try { upsertChannel(await api.post<Channel>(`/api/channels/${c.id}/join`)); onJoined(); } catch (e) { errorToast(e); setBusy(false); }
      }}>Join channel</Button>
    </div>
  );
}

function ChannelHeader({ c }: { c: Channel }) {
  const me = useStore((s) => s.me!);
  const users = useStore((s) => s.users);
  const online = useStore((s) => s.online);
  const panel = useStore((s) => s.panel);
  const live = useStore((s) => s.huddles[c.id]);
  const myHuddle = useHuddle((s) => s.channelId);
  const ctx = useRenderCtx();
  const { data: groups = [] } = useGroups(c.orgId);
  const group = c.groupId ? groups.find((g) => g.id === c.groupId) : undefined;
  const others = c.memberIds.filter((id) => id !== me.id);
  const togglePanel = (kind: 'members' | 'pins') => set({ panel: panel?.kind === kind ? null : { kind } as any });
  const inCall = myHuddle === c.id;
  const other = others.length === 1 ? users[others[0]] : undefined;
  const subtitle = c.kind === 'channel'
    ? (c.topic ? renderMarkdown(c.topic, ctx) : `${c.memberIds.length} ${c.memberIds.length === 1 ? 'member' : 'members'}${group ? ` · ${group.name}` : ''}`)
    : other ? (other.isBot ? 'Bot' : other.statusText ? `${other.statusEmoji ?? ''} ${other.statusText}` : online.has(other.id) ? 'Online' : 'Away')
    : `${c.memberIds.length} people`;

  return (
    <header className="conv-head">
      <IconButton label="Back" className="mobile-only back-btn" onClick={openSidebar}><ChevronLeft size={22} /></IconButton>
      <button className="conv-head-main" onClick={() => set({ modal: { kind: 'channel-details', channelId: c.id } })}>
        <ConvAvatar c={c} size={38} groupEmoji={group?.emoji} />
        <span className="conv-head-text">
          <span className="conv-head-name">{channelLabel(c, me.id, users)}{c.muted && <BellOff size={13} className="muted" />}</span>
          <span className="conv-head-sub">{subtitle}</span>
        </span>
      </button>
      <EncryptionBadge c={c} />
      <div className="conv-head-actions">
        {c.isMember && (
          <button className={`call-btn${live ? ' live' : ''}${inCall ? ' in-call' : ''}`} onClick={() => (inCall ? huddle.leave() : huddle.join(c.id))} title={inCall ? 'Leave call' : live ? 'Join call' : 'Start a voice call'}>
            <Headphones size={16} />
            {live ? <span className="huddle-faces">{live.participants.slice(0, 3).map((p) => <Avatar key={p.userId} user={users[p.userId]} size={18} />)}</span> : null}
            {(live || inCall) && <span className="call-btn-label">{inCall ? 'Leave' : 'Join'}</span>}
          </button>
        )}
        {c.isMember && <DisappearingMenu c={c} />}
        {c.kind !== 'dm' && <IconButton label="Members" active={panel?.kind === 'members'} onClick={() => togglePanel('members')}><Users size={17} /></IconButton>}
        <IconButton label="Pinned messages" active={panel?.kind === 'pins'} onClick={() => togglePanel('pins')}><Pin size={17} /></IconButton>
        <IconButton label="Details" onClick={() => set({ modal: { kind: 'channel-details', channelId: c.id } })}><Info size={17} /></IconButton>
      </div>
    </header>
  );
}
