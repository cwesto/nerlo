// The inbox: one list of every conversation (channels, groups' channels and DMs together), newest first.
import { useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { ChevronDown, Hash, Lock, Search, SquarePen, AtSign, Bookmark, Users, Settings, Bell, BellOff, Check, LogOut, Keyboard, Shield, Server, UserPlus, Building2, LogIn, Headphones, Compass, Moon, Mail, Download } from 'lucide-react';
import { BRAND, hasPermission, isOrgAdmin, type Channel, type Message } from '@hearth/shared';
import { set, useStore, useOrg, displayName } from '../lib/store';
import { useGroups, useSaved, useServerConfig } from '../lib/queries';
import { logout } from '../lib/actions';
import { plainText } from '../lib/plain';
import { isNativeMobile, changeServerMobile } from '../lib/mobile';
import type { ClientMessage } from '../lib/e2ee';
import { Avatar, IconButton, Menu, mod, colorFor, type MenuItem } from './ui';
import { OrgBadge } from './OrgRail';
import { HuddleBar } from './HuddleBar';
import { DndMenu, useDnd } from './Presence';

export function channelLabel(c: Channel, meId: number, users: Record<number, any>) {
  if (c.kind === 'channel') return c.name;
  const others = c.memberIds.filter((id) => id !== meId);
  if (!others.length) return `${displayName(users[meId])} (you)`;
  return others.map((id) => displayName(users[id])).join(', ');
}

type Filter = 'all' | 'unread' | 'channels' | 'people';
const FILTER_KEY = 'hearth.inboxFilter';

export function Sidebar() {
  const org = useOrg();
  const orgs = useStore((s) => s.orgs);
  const me = useStore((s) => s.me)!;
  const users = useStore((s) => s.users);
  const allChannels = useStore((s) => s.channels);
  const messages = useStore((s) => s.messages);
  const huddles = useStore((s) => s.huddles);
  const invites = useStore((s) => s.invites);
  const [loc, navigate] = useLocation();
  const [filter, setFilter] = useState<Filter>(() => (localStorage.getItem(FILTER_KEY) as Filter) || 'all');
  const [orgMenu, setOrgMenu] = useState<HTMLElement | null>(null);
  const [newMenu, setNewMenu] = useState<HTMLElement | null>(null);
  const [meMenu, setMeMenu] = useState<HTMLElement | null>(null);
  const [dndMenu, setDndMenu] = useState<HTMLElement | null>(null);
  const { data: groups = [] } = useGroups(org?.id ?? null);
  const { data: saved } = useSaved();
  const upcoming = (saved ?? []).filter((i) => i.remindAt && !i.notified).length;
  const dnd = useDnd();
  const cfg = useServerConfig().data;
  const approvals = useStore((s) => (s.orgId ? s.pendingApprovals[s.orgId] ?? 0 : 0));

  const mine = useMemo(() => Object.values(allChannels).filter((c) => c.orgId === org?.id && c.isMember), [allChannels, org?.id]);
  const list = useMemo(() => mine
    .filter((c) => filter === 'all' || (filter === 'unread' ? c.unread > 0 || c.mentions > 0 : filter === 'channels' ? c.kind === 'channel' : c.kind !== 'channel'))
    .sort((a, b) => (b.lastMessageId || 0) - (a.lastMessageId || 0) || a.name.localeCompare(b.name)), [mine, filter]);
  if (!org) return null;
  const activeId = Number(loc.match(/\/c\/(\d+)/)?.[1]);
  const isAdmin = isOrgAdmin(org);
  // On a server run by one organization, only its server admin starts new organizations (HEARTH_ORG_CREATION).
  const canCreateOrg = me.isAdmin || cfg?.orgCreation === 'anyone';
  const otherUnread = orgs.some((o) => o.id !== org.id && Object.values(allChannels).some((c) => c.orgId === o.id && c.unread && !c.muted));
  const pickFilter = (f: Filter) => { setFilter(f); localStorage.setItem(FILTER_KEY, f); };

  const orgItems: MenuItem[] = [
    { header: 'Your organizations' },
    ...orgs.map((o, i) => ({
      label: <span className="menu-org"><OrgBadge org={o} size={22} /> {o.name}</span>,
      hint: o.id === org.id ? <Check size={15} /> : i < 9 ? `${mod}${i + 1}` : undefined,
      onClick: () => navigate(`/o/${o.slug}`),
    })),
    { divider: true },
    ...(hasPermission(org, 'members') ? [{ label: 'Invite people', icon: <UserPlus size={16} />, onClick: () => set({ modal: { kind: 'invite' } }) }] : []),
    ...(approvals > 0 ? [{ label: `Join requests (${approvals})`, icon: <Mail size={16} />, onClick: () => set({ modal: { kind: 'org-settings', tab: 'requests' } }) }] : []),
    ...(isAdmin ? [{ label: 'Organization settings', icon: <Settings size={16} />, onClick: () => set({ modal: { kind: 'org-settings' } }) }] : []),
    { divider: true },
    ...(invites.length ? [{ label: `Pending invites (${invites.length})`, icon: <Mail size={16} />, onClick: () => navigate('/welcome') }] : []),
    ...(canCreateOrg ? [{ label: 'Create an organization', icon: <Building2 size={16} />, onClick: () => set({ modal: { kind: 'create-org' } }) }] : []),
    { label: 'Join with an invite', icon: <LogIn size={16} />, onClick: () => set({ modal: { kind: 'join-org' } }) },
  ];

  return (
    <aside className="inbox">
      <header className="inbox-head">
        <button className="org-pill" onClick={(e) => setOrgMenu(e.currentTarget)}>
          <OrgBadge org={org} size={30} />
          <span className="org-pill-name">{org.name}</span>
          <ChevronDown size={15} className="muted" />
          {(otherUnread || invites.length > 0 || approvals > 0) && <span className="org-pill-dot" title="Activity in your other organizations" />}
        </button>
        <IconButton label="New conversation" className="inbox-new" onClick={(e) => setNewMenu(e.currentTarget)}><SquarePen size={18} /></IconButton>
      </header>

      <button className="inbox-search" onClick={() => window.dispatchEvent(new CustomEvent('hearth:switcher'))}>
        <Search size={16} /><span>Search or jump to…</span><kbd>{mod}K</kbd>
      </button>

      <div className="inbox-filters" role="tablist">
        {([['all', 'All'], ['unread', 'Unread'], ['channels', 'Channels'], ['people', 'People']] as const).map(([f, label]) => (
          <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? 'on' : ''} onClick={() => pickFilter(f)}>{label}</button>
        ))}
      </div>

      <div className="inbox-list">
        {list.map((c) => (
          <ConvRow key={c.id} c={c} active={c.id === activeId} href={`/o/${org.slug}/c/${c.id}`} live={!!huddles[c.id]}
            last={messages[c.lastMessageId] as ClientMessage | undefined} group={c.groupId ? groups.find((g) => g.id === c.groupId) : undefined} />
        ))}
        {!list.length && (
          <div className="inbox-empty">
            {filter === 'unread' ? <><Check size={20} /><p>You’re all caught up.</p></> : <p className="muted">Nothing here yet.</p>}
          </div>
        )}
        <button className="inbox-browse" onClick={() => set({ modal: { kind: 'browse-channels' } })}><Compass size={15} /> Browse channels</button>
      </div>

      <HuddleBar />

      <footer className="inbox-dock">
        <button className="dock-me" onClick={(e) => setMeMenu(e.currentTarget)} title={dnd ?? (me.statusText || 'Your profile')}>
          <Avatar user={users[me.id] ?? me} size={32} presence />
          {dnd && <span className="dock-moon"><Moon size={10} /></span>}
        </button>
        <nav className="dock-nav">
          <DockLink href={`/o/${org.slug}/activity`} active={loc.endsWith('/activity')} label="Activity"><AtSign size={19} /></DockLink>
          <DockLink href={`/o/${org.slug}/saved`} active={loc.endsWith('/saved')} label="Saved" badge={upcoming}><Bookmark size={19} /></DockLink>
          <DockLink href={`/o/${org.slug}/groups`} active={/\/(groups|g\/\d+)$/.test(loc)} label="Groups"><Users size={19} /></DockLink>
          <button className={`dock-btn${dnd ? ' on' : ''}`} title={dnd ? `Notifications paused: ${dnd}` : 'Pause notifications'} onClick={(e) => setDndMenu(e.currentTarget)}>{dnd ? <BellOff size={19} /> : <Bell size={19} />}</button>
          <button className="dock-btn" title="Preferences" onClick={() => set({ modal: { kind: 'settings' } })}><Settings size={19} /></button>
        </nav>
      </footer>

      {orgMenu && <Menu anchor={orgMenu} onClose={() => setOrgMenu(null)} items={orgItems} />}
      {newMenu && <Menu anchor={newMenu} placement="bottom-end" onClose={() => setNewMenu(null)} items={[
        { label: 'New message', icon: <SquarePen size={15} />, onClick: () => set({ modal: { kind: 'new-dm' } }) },
        { label: 'Create a channel', icon: <Hash size={15} />, onClick: () => set({ modal: { kind: 'create-channel' } }) },
        { label: 'Start a group', icon: <Users size={15} />, onClick: () => set({ modal: { kind: 'create-group' } }) },
        { divider: true },
        { label: 'Browse channels', icon: <Compass size={15} />, onClick: () => set({ modal: { kind: 'browse-channels' } }) },
        { label: 'Invite people', icon: <UserPlus size={15} />, onClick: () => set({ modal: { kind: 'invite' } }) },
      ]} />}
      {dndMenu && <DndMenu anchor={dndMenu} onClose={() => setDndMenu(null)} />}
      {meMenu && <Menu anchor={meMenu} placement="top-start" onClose={() => setMeMenu(null)} items={[
        { header: <span className="menu-me"><strong>{me.displayName}</strong><span className="muted">@{me.username}{me.statusText ? ` · ${me.statusEmoji ?? ''} ${me.statusText}` : ''}</span></span> },
        { label: 'Profile & status', onClick: () => set({ modal: { kind: 'settings', tab: 'profile' } }) },
        { label: 'Appearance', onClick: () => set({ modal: { kind: 'settings', tab: 'appearance' } }) },
        { label: 'Notifications', onClick: () => set({ modal: { kind: 'settings', tab: 'notifications' } }) },
        { label: 'Security', onClick: () => set({ modal: { kind: 'settings', tab: 'security' } }) },
        { label: 'Keyboard shortcuts', icon: <Keyboard size={15} />, onClick: () => set({ modal: { kind: 'shortcuts' } }) },
        { label: 'Get the apps', icon: <Download size={15} />, onClick: () => navigate(`/o/${org.slug}/downloads`) },
        ...(me.isAdmin ? [{ label: `${BRAND.name} server admin`, icon: <Shield size={15} />, onClick: () => set({ modal: { kind: 'admin' } }) }] : []),
        { divider: true },
        ...((window as any).hearthNative?.changeServer ? [{ label: 'Change server…', icon: <Server size={15} />, onClick: () => (window as any).hearthNative.changeServer() }]
          : isNativeMobile() ? [{ label: 'Change server…', icon: <Server size={15} />, onClick: changeServerMobile }] : []),
        { label: 'Sign out', icon: <LogOut size={15} />, onClick: logout },
      ]} />}
    </aside>
  );
}

function DockLink({ href, active, label, badge, children }: { href: string; active: boolean; label: string; badge?: number; children: React.ReactNode }) {
  return (
    <Link href={href} className={`dock-btn${active ? ' on' : ''}`} title={label} aria-label={label}>
      {children}{badge ? <span className="dock-badge">{badge}</span> : null}
    </Link>
  );
}

/** The square tile for a channel: its group's emoji, or a # / lock on a color picked from its id. */
export function ChannelTile({ c, size = 44, groupEmoji }: { c: Channel; size?: number; groupEmoji?: string }) {
  return (
    <span className="ch-tile" style={{ width: size, height: size, '--tile': colorFor(c.id * 3 + 1) } as React.CSSProperties}>
      {groupEmoji ? <span className="ch-tile-emoji" style={{ fontSize: size * 0.48 }}>{groupEmoji}</span> : c.isPrivate ? <Lock size={size * 0.4} /> : <Hash size={size * 0.44} strokeWidth={2.4} />}
    </span>
  );
}

/** A conversation's picture: the channel tile, the other person, or two overlapping faces for a group DM. */
export function ConvAvatar({ c, size = 44, groupEmoji }: { c: Channel; size?: number; groupEmoji?: string }) {
  const me = useStore((s) => s.me!.id);
  const users = useStore((s) => s.users);
  if (c.kind === 'channel') return <ChannelTile c={c} size={size} groupEmoji={groupEmoji} />;
  const others = c.memberIds.filter((id) => id !== me);
  if (others.length <= 1) return <Avatar user={users[others[0] ?? me]} size={size} presence className="conv-av" />;
  return (
    <span className="conv-stack" style={{ width: size, height: size }}>
      <Avatar user={users[others[0]]} size={Math.round(size * 0.68)} />
      <Avatar user={users[others[1]]} size={Math.round(size * 0.68)} />
    </span>
  );
}

function shortTime(ts: number) {
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?([AP]M)$/i, (_m, x) => x.toLowerCase());
  const days = (now.getTime() - ts) / 864e5;
  if (days < 6) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** One line describing a conversation's latest message. */
export function previewText(m: ClientMessage | Message | undefined, c: Channel, meId: number, users: Record<number, any>, channels: Record<number, Channel>): string {
  if (!m) return c.kind === 'channel' ? (c.topic || 'No messages yet') : 'Say hello';
  const cm = m as ClientMessage;
  if (m.deleted) return 'Message deleted';
  if (m.system) return m.system.type === 'e2ee-on' ? 'Messages are now end-to-end encrypted' : m.system.seconds ? 'Disappearing messages on' : 'Disappearing messages off';
  let text = plainText(m.body, users, channels);
  if (m.e2ee && cm.dec && cm.dec !== 'ok' && cm.dec !== 'unverified') text = 'Encrypted message';
  else if (!text) {
    if (m.attachments.some((a) => a.voice)) text = 'Voice message';
    else if (m.attachments.length) text = m.attachments.every((a) => a.mime.startsWith('image/')) ? (m.attachments.length > 1 ? `${m.attachments.length} photos` : 'Photo') : m.attachments[0].name;
    else if (m.poll) text = `Poll: ${m.poll.question}`;
    else if (m.forward) text = 'Forwarded a message';
    else if (m.card) text = m.card.title ?? 'Update';
  }
  const oneOnOne = c.kind !== 'channel' && c.memberIds.length <= 2;
  const who = m.userId === meId ? 'You' : oneOnOne ? '' : displayName(users[m.userId]).split(' ')[0];
  return who ? `${who}: ${text}` : text;
}

function ConvRow({ c, active, href, live, last, group }: { c: Channel; active: boolean; href: string; live: boolean; last?: ClientMessage; group?: { emoji: string; name: string } }) {
  const me = useStore((s) => s.me!.id);
  const users = useStore((s) => s.users);
  const channels = useStore((s) => s.channels);
  const unread = c.unread > 0 && !c.muted;
  const name = c.kind === 'channel' ? c.name : channelLabel(c, me, users);
  return (
    <Link href={href} className={`conv${active ? ' active' : ''}${unread ? ' unread' : ''}${c.muted ? ' muted-conv' : ''}`}>
      <ConvAvatar c={c} groupEmoji={group?.emoji} />
      <span className="conv-text">
        <span className="conv-top">
          <span className="conv-name">{name}</span>
          {group && <span className="conv-group">{group.name}</span>}
          {c.e2ee && <Lock size={11} className="conv-lock" />}
          {c.muted && <BellOff size={11} className="conv-lock" />}
          <span className="conv-time">{last ? shortTime(last.createdAt) : ''}</span>
        </span>
        <span className="conv-bottom">
          <span className="conv-preview">{live ? <span className="conv-live"><Headphones size={12} /> Call in progress</span> : previewText(last, c, me, users, channels)}</span>
          {c.mentions > 0 ? <span className="conv-badge mention">@{c.mentions > 1 ? c.mentions : ''}</span> : unread ? <span className="conv-badge">{c.unread > 99 ? '99+' : c.unread}</span> : null}
        </span>
      </span>
    </Link>
  );
}
