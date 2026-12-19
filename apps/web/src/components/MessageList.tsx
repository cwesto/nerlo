import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, Hash, Lock } from 'lucide-react';
import type { Channel, Message } from '@hearth/shared';
import { useStore } from '../lib/store';
import { loadLatest, loadNewer, loadOlder } from '../lib/actions';
import { dayLabel, sameDay } from '../lib/time';
import { MessageItem } from './Message';
import { Avatar, Spinner } from './ui';
import { channelLabel, ConvAvatar } from './Sidebar';

const GROUP_MS = 5 * 60 * 1000;

export function shouldGroup(prev: Message | undefined, m: Message | undefined) {
  return !!prev && !!m && prev.userId === m.userId && !prev.system && !m.system && m.createdAt - prev.createdAt < GROUP_MS && sameDay(prev.createdAt, m.createdAt) && !m.card && !prev.card;
}

export function MessageList({ channelId, channel }: { channelId: number; channel: Channel }) {
  const list = useStore((s) => s.lists[channelId]);
  const messages = useStore((s) => s.messages);
  const meId = useStore((s) => s.me!.id);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prevFirst = useRef<{ id: number; height: number } | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The read marker is captured when the channel opens so the "New" line stays put while reading.
  const [readMarker] = useState(() => channel.lastReadId);
  const highlight = Number(new URLSearchParams(location.search).get('msg')) || null;

  const ids = list?.ids ?? [];
  const items = ids.map((id) => messages[id]).filter(Boolean);

  // Keep pinned to bottom on new messages; keep position when older messages load above.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (prevFirst.current && ids[0] !== prevFirst.current.id) {
      el.scrollTop += el.scrollHeight - prevFirst.current.height;
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevFirst.current = null;
  }, [ids.length, ids[0], ids[ids.length - 1]]);

  // Jump to a specific message.
  useEffect(() => {
    if (!highlight || !list?.loaded) return;
    const node = document.getElementById(`m-${highlight}`);
    if (node) { atBottom.current = false; node.scrollIntoView({ block: 'center' }); }
  }, [highlight, list?.loaded]);

  // Re-pin when images load and change heights.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { if (atBottom.current) el.scrollTop = el.scrollHeight; });
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [ids.length]);

  async function onScroll() {
    const el = scroller.current!;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = dist < 60 && !list?.hasMoreAfter;
    setShowJump(dist > 600 || !!list?.hasMoreAfter);
    if (el.scrollTop < 400 && list?.hasMoreBefore && !loadingOlder) {
      setLoadingOlder(true);
      prevFirst.current = { id: ids[0], height: el.scrollHeight };
      await loadOlder(channelId).catch(() => {});
      setLoadingOlder(false);
    }
    if (dist < 400 && list?.hasMoreAfter) await loadNewer(channelId).catch(() => {});
  }

  const jumpToBottom = async () => {
    if (list?.hasMoreAfter) { await loadLatest(channelId); history.replaceState(null, '', location.pathname); }
    atBottom.current = true;
    const el = scroller.current!;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  if (!list?.loaded) return <div className="messages"><div className="main-loading"><Spinner /></div></div>;

  // Read receipts (DMs): show "Seen" under my latest message that someone has read.
  const seenId = (() => {
    if (!channel.readBy) return null;
    const mineIds = items.filter((m) => m.userId === meId && m.id > 0 && !m.system).map((m) => m.id);
    const last = mineIds[mineIds.length - 1];
    if (!last) return null;
    const reads = Object.values(channel.readBy);
    return reads.some((r) => r >= last) ? last : null;
  })();
  let newLineShown = false;
  return (
    <div className="messages-wrap">
      <div className="messages" ref={scroller} onScroll={onScroll}>
        <div className="messages-inner">
          {!list.hasMoreBefore && <ChannelIntro c={channel} meId={meId} />}
          {loadingOlder && <div className="older-loading"><Spinner size={14} /></div>}
          {items.map((m, i) => {
            const prev = items[i - 1];
            const next = items[i + 1];
            const newDay = !prev || !sameDay(prev.createdAt, m.createdAt);
            const nextBreaks = !next || !sameDay(m.createdAt, next.createdAt) || (readMarker > 0 && next.id > readMarker && m.id <= readMarker && next.userId !== meId);
            const showNew = !newLineShown && readMarker > 0 && m.id > readMarker && m.id > 0 && m.userId !== meId && (!prev || prev.id <= readMarker);
            if (showNew) newLineShown = true;
            return (
              <div key={m.id} className="msg-slot">
                {newDay && <div className="day-divider"><span>{dayLabel(m.createdAt)}</span></div>}
                {showNew && <div className="new-divider"><span>New</span></div>}
                <MessageItem m={m} grouped={!newDay && !showNew && shouldGroup(prev, m)} tail={nextBreaks || !shouldGroup(m, next)} highlight={m.id === highlight} />
                {m.id === seenId && <SeenBy c={channel} messageId={m.id} meId={meId} />}
              </div>
            );
          })}
        </div>
      </div>
      {showJump && <button className="jump-bottom" onClick={jumpToBottom}><ArrowDown size={15} /> Jump to latest</button>}
      <TypingIndicator channelId={channelId} parentId={null} />
    </div>
  );
}

function ChannelIntro({ c, meId }: { c: Channel; meId: number }) {
  const users = useStore((s) => s.users);
  const others = c.memberIds.filter((id) => id !== meId);
  const name = channelLabel(c, meId, users);
  return (
    <div className="conv-intro">
      <ConvAvatar c={c} size={76} />
      <h2>{c.kind === 'channel' ? `#${name}` : name}</h2>
      <p>{c.kind === 'channel'
        ? (c.topic || `The beginning of #${name}. Everything posted here stays searchable for everyone in it.`)
        : others.length === 0 ? 'Your own space: drafts, notes and links to come back to.'
        : others.length === 1 ? `The beginning of your conversation with ${users[others[0]]?.displayName ?? 'them'}.`
        : 'The beginning of your group conversation.'}</p>
    </div>
  );
}

export function TypingIndicator({ channelId, parentId }: { channelId: number; parentId: number | null }) {
  const typing = useStore((s) => s.typing[`${channelId}:${parentId ?? 0}`]);
  const users = useStore((s) => s.users);
  const ids = Object.keys(typing ?? {}).map(Number);
  if (!ids.length) return <div className="typing" />;
  const names = ids.map((id) => users[id]?.displayName ?? 'Someone');
  const text = names.length === 1 ? `${names[0]} is typing` : names.length === 2 ? `${names[0]} and ${names[1]} are typing` : 'Several people are typing';
  return <div className="typing on"><span className="typing-dots"><i /><i /><i /></span>{text}</div>;
}

function SeenBy({ c, messageId, meId }: { c: Channel; messageId: number; meId: number }) {
  const users = useStore((s) => s.users);
  const who = Object.entries(c.readBy ?? {}).filter(([id, r]) => Number(id) !== meId && r >= messageId).map(([id]) => Number(id));
  if (!who.length) return null;
  const others = c.memberIds.filter((id) => id !== meId).length;
  return (
    <div className="seen-by" title={who.map((id) => users[id]?.displayName).join(', ')}>
      {others > 1 ? <>{who.slice(0, 5).map((id) => <Avatar key={id} user={users[id]} size={14} />)} Seen</> : 'Seen'}
    </div>
  );
}
