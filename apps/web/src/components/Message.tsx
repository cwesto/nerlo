import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { SmilePlus, MessageSquare, MoreHorizontal, Pencil, Trash2, Link2, Pin, PinOff, EyeOff, Copy, FileText, Download, ExternalLink, Bot, Bookmark, BookmarkCheck, Forward, Clock, Lock, ShieldAlert, Play, Pause, Timer, AlertCircle, RotateCw, X, Check } from 'lucide-react';
import { hasPermission, type Attachment, type BotCard, type Embed, type Message, type Reaction, type Poll, type Forwarded, type SystemEvent } from '@hearth/shared';
import { decryptedFileUrl, type ClientMessage } from '../lib/e2ee';
import { editMessage, retrySend, discardFailed } from '../lib/actions';
import { useSavedIds } from '../lib/queries';
import { queryClient } from '../lib/query';
import { disappearLabel } from './DisappearingMenu';
import { api } from '../lib/api';
import { get, set, useStore, displayName, errorToast, toast, upsertMessages } from '../lib/store';
import { toggleReaction } from '../lib/actions';
import { renderMarkdown, type RenderCtx } from '../lib/markdown';
import { isEmojiOnly } from '../lib/emoji';
import { fileSize, fullTime, timeOf, relative } from '../lib/time';
import { Avatar, Menu, Popover, Button, type MenuItem } from './ui';
import { EmojiPicker } from './EmojiPicker';
import { fromWire, toWire } from './Composer';

export function useRenderCtx(): RenderCtx {
  const users = useStore((s) => s.users);
  const channels = useStore((s) => s.channels);
  const orgId = useStore((s) => s.orgId);
  const emoji = useStore((s) => (orgId ? s.emoji[orgId] : undefined));
  const meId = useStore((s) => s.me!.id);
  const [, navigate] = useLocation();
  return useMemo(() => ({
    users, channels, emoji: emoji ?? [], meId,
    onMention: (userId: number) => set({ panel: { kind: 'profile', userId } }),
    onChannel: (channelId: number) => { const slug = get().orgs.find((o) => o.id === get().orgId)?.slug; navigate(`/o/${slug}/c/${channelId}`); },
  }), [users, channels, emoji, meId, navigate]);
}

const QUICK = ['👍', '✅', '👀', '🎉'];

export const MessageItem = memo(function MessageItem({ m, grouped, tail = true, highlight, inThread }: { m: ClientMessage; grouped: boolean; tail?: boolean; highlight?: boolean; inThread?: boolean }) {
  if (m.system) return <SystemLine m={m} ev={m.system} />;
  return <UserMessage m={m} grouped={grouped} tail={tail} highlight={highlight} inThread={inThread} />;
});

/**
 * A message as a bubble. Mine sit on the right in the accent color; others' on the left, with the
 * sender's face beside the last bubble of a run and their name above the first (except in one-on-one DMs).
 */
function UserMessage({ m, grouped, tail, highlight, inThread }: { m: ClientMessage; grouped: boolean; tail: boolean; highlight?: boolean; inThread?: boolean }) {
  const author = useStore((s) => s.users[m.userId]);
  const channel = useStore((s) => s.channels[m.channelId]);
  const saved = useSavedIds();
  const isSaved = saved.has(m.id);
  const meId = useStore((s) => s.me!.id);
  const ctx = useRenderCtx();
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [tapped, setTapped] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const mine = m.userId === meId;
  const mentionsMe = !mine && (m.body.includes(`<@${meId}>`) || /<!(here|channel|everyone)>/.test(m.body));
  const oneOnOne = channel && channel.kind !== 'channel' && channel.memberIds.length <= 2;
  const showName = !mine && !grouped && !oneOnOne;
  const side = mine ? 'mine' : 'theirs';

  if (m.deleted) {
    return (
      <div className={`msg ${side} deleted${grouped ? ' grouped' : ''}`} id={`m-${m.id}`}>
        <div className="msg-face" />
        <div className="msg-stack"><div className="bubble ghost">Message deleted</div>{!inThread && <ThreadSummary m={m} />}</div>
      </div>
    );
  }

  const openThread = () => set({ panel: { kind: 'thread', id: m.id } });
  const copyLink = () => {
    const slug = get().orgs.find((o) => o.id === get().orgId)?.slug;
    navigator.clipboard.writeText(`${location.origin}/o/${slug}/c/${m.channelId}?${m.parentId ? `thread=${m.parentId}&` : ''}msg=${m.id}`);
    toast('Link copied');
  };
  const unreadable = m.dec === 'failed' || m.dec === 'locked' || m.dec === 'pending';
  const items: MenuItem[] = [
    ...(!inThread && !m.parentId ? [{ label: 'Reply in thread', icon: <MessageSquare size={15} />, onClick: openThread }] : []),
    { label: isSaved ? 'Remove from saved' : 'Save for later', icon: isSaved ? <BookmarkCheck size={15} /> : <Bookmark size={15} />, onClick: () => toggleSave(m.id, isSaved) },
    { label: 'Remind me about this', icon: <Clock size={15} />, onClick: () => set({ modal: { kind: 'remind', messageId: m.id } }) },
    ...(!unreadable && !m.poll ? [{ label: 'Forward', icon: <Forward size={15} />, onClick: () => set({ modal: { kind: 'forward', messageId: m.id } }) }] : []),
    { label: 'Copy link', icon: <Link2 size={15} />, onClick: copyLink },
    { label: 'Copy text', icon: <Copy size={15} />, onClick: () => { navigator.clipboard.writeText(fromWire(m.body)); toast('Copied'); } },
    { label: m.pinned ? 'Unpin' : 'Pin to conversation', icon: m.pinned ? <PinOff size={15} /> : <Pin size={15} />, onClick: () => api.put(`/api/messages/${m.id}/pin`, { pinned: !m.pinned }).then((x) => upsertMessages([x])).catch(errorToast) },
    ...(!m.parentId ? [{ label: 'Mark unread', icon: <EyeOff size={15} />, onClick: () => api.post(`/api/channels/${m.channelId}/unread`, { messageId: m.id }).catch(errorToast) }] : []),
    ...(mine && !unreadable && !m.forward ? [{ divider: true }, { label: 'Edit message', icon: <Pencil size={15} />, hint: 'E', onClick: () => setEditing(true) }] : []),
    ...(mine || canModerate() ? [{ label: 'Delete message', icon: <Trash2 size={15} />, danger: true, onClick: () => confirmDelete(m) }] : []),
  ];

  const jumbo = !m.attachments.length && !m.forward && !m.poll && isEmojiOnly(m.body);
  const hasText = !!m.body && !m.card?.hideBody;
  const inBubble = hasText || !!m.forward || !!m.poll || (!!m.e2ee && m.dec !== 'ok');
  const meta = (
    <span className="msg-meta">
      {m.pinned && <Pin size={10} />}
      {isSaved && <Bookmark size={10} />}
      {m.expiresAt && <Timer size={10} />}
      {m.editedAt && <span title={fullTime(m.editedAt)}>edited</span>}
      <time title={fullTime(m.createdAt)}>{timeOf(m.createdAt)}</time>
    </span>
  );

  return (
    <div id={`m-${m.id}`} className={`msg ${side}${grouped ? ' grouped' : ''}${tail ? ' tail' : ''}${highlight ? ' highlight' : ''}${mentionsMe ? ' mentions-me' : ''}${m.pending ? ' pending' : ''}${m.failed ? ' failed' : ''}${menu || picker || tapped ? ' hovering' : ''}`}
      onClick={(e) => { if (touchOnly() && !(e.target as HTMLElement).closest('a,button,img,video,textarea')) setTapped((t) => !t); }}
      onMouseLeave={() => tapped && setTapped(false)}
      onDoubleClick={(e) => { if (mine && !editing && !(e.target as HTMLElement).closest('a,button,img')) setEditing(true); }}>
      {!mine && (
        <div className="msg-face">
          {tail && <button className="avatar-btn" onClick={() => set({ panel: { kind: 'profile', userId: m.userId } })} title={displayName(author)}><Avatar user={author} size={30} /></button>}
        </div>
      )}
      <div className="msg-stack">
        {showName && (
          <div className="msg-name">
            <button onClick={() => set({ panel: { kind: 'profile', userId: m.userId } })}>{displayName(author)}</button>
            {author?.isBot && <span className="bot-tag"><Bot size={10} /> Bot</span>}
            {author?.statusEmoji && <span className="msg-status" title={author.statusText ?? ''}>{author.statusEmoji}</span>}
          </div>
        )}
        {editing ? <EditBox m={m} onDone={() => setEditing(false)} /> : (
          <>
            {inBubble && (
              <div className={`bubble${jumbo ? ' jumbo' : ''}`}>
                {m.e2ee && m.dec !== 'ok' && <DecryptNotice m={m} />}
                {m.forward && <ForwardedView f={m.forward} />}
                {hasText && <div className="msg-body">{renderMarkdown(m.body, ctx)}</div>}
                {m.poll && <PollView m={m} poll={m.poll} />}
                {!jumbo && meta}
              </div>
            )}
            {m.card && <Card card={m.card} />}
            {m.attachments.length > 0 && <Attachments list={m.attachments} />}
            {m.embeds.length > 0 && <div className="embeds">{m.embeds.map((e) => <EmbedView key={e.url} e={e} />)}</div>}
            {(!inBubble || jumbo) && <div className="msg-meta-line">{meta}</div>}
          </>
        )}
        {m.failed && (
          <div className="send-failed"><AlertCircle size={14} /><span>{m.decError ?? 'Not sent'}</span>
            <button onClick={() => retrySend(m.id)}><RotateCw size={13} /> Retry</button>
            <button onClick={() => discardFailed(m.id)}><X size={13} /> Discard</button></div>
        )}
        {m.reactions.length > 0 && <Reactions m={m} onAdd={(el) => setPicker(el)} />}
        {!inThread && <ThreadSummary m={m} />}
        {!editing && !m.pending && !m.failed && (
          <div className="msg-actions" role="toolbar">
            {QUICK.slice(0, 3).map((e) => <button key={e} className="qa-emoji" onClick={() => toggleReaction(m.id, e)} title={`React with ${e}`}>{e}</button>)}
            <button title="Add reaction" onClick={(e) => setPicker(e.currentTarget)}><SmilePlus size={16} /></button>
            {!inThread && !m.parentId && <button title="Reply in thread" onClick={openThread}><MessageSquare size={16} /></button>}
            <button ref={moreRef} title="More" onClick={() => setMenu(moreRef.current)}><MoreHorizontal size={16} /></button>
          </div>
        )}
      </div>
      {picker && <Popover anchor={picker} onClose={() => setPicker(null)} placement={mine ? 'bottom-end' : 'bottom-start'} className="picker-pop"><EmojiPicker onPick={(e) => { toggleReaction(m.id, e); setPicker(null); }} /></Popover>}
      {menu && <Menu anchor={menu} onClose={() => setMenu(null)} placement={mine ? 'bottom-end' : 'bottom-start'} items={items} />}
    </div>
  );
}

export function toggleSave(id: number, isSaved: boolean) {
  (isSaved ? api.del(`/api/messages/${id}/save`) : api.put(`/api/messages/${id}/save`, {}))
    .then(() => { toast(isSaved ? 'Removed from saved' : 'Saved. Find it under Saved in the sidebar.'); queryClient.invalidateQueries({ queryKey: ['saved'] }); })
    .catch(errorToast);
}

function SystemLine({ m, ev }: { m: Message; ev: SystemEvent }) {
  const users = useStore((s) => s.users);
  const meId = useStore((s) => s.me!.id);
  const who = ev.by === meId ? 'You' : displayName(users[ev.by]);
  return (
    <div className="msg-system" id={`m-${m.id}`}>
      {ev.type === 'e2ee-on' ? <><Lock size={13} /><span>Messages in this conversation are now end-to-end encrypted. Only the people here can read them.</span></>
        : <><Timer size={13} /><span>{who} {ev.seconds ? `turned on disappearing messages. New messages disappear after ${disappearLabel(ev.seconds)}.` : 'turned off disappearing messages.'}</span></>}
      <time title={fullTime(m.createdAt)}>{timeOf(m.createdAt)}</time>
    </div>
  );
}

function DecryptNotice({ m }: { m: ClientMessage }) {
  if (m.dec === 'pending') return <p className="decrypt-note muted"><Lock size={13} /> Decrypting…</p>;
  if (m.dec === 'locked') return (
    <p className="decrypt-note"><Lock size={13} /> Encrypted message. <button className="link" onClick={() => set({ modal: { kind: 'unlock' } })}>Unlock on this device</button></p>
  );
  if (m.dec === 'unverified') return <p className="decrypt-note warn" title="The signature didn’t match the sender’s current key."><ShieldAlert size={13} /> Couldn’t confirm who sent this</p>;
  return <p className="decrypt-note muted"><ShieldAlert size={13} /> {m.decError ?? 'This message couldn’t be decrypted on this device'}</p>;
}

function ForwardedView({ f }: { f: Forwarded }) {
  const author = useStore((s) => s.users[f.userId]);
  const channel = useStore((s) => s.channels[f.channelId]);
  const ctx = useRenderCtx();
  return (
    <div className="forwarded">
      <div className="forwarded-head"><Forward size={12} /> Forwarded from <Avatar user={author} size={16} /> <strong>{displayName(author)}</strong>
        {channel?.kind === 'channel' && <span className="muted">in #{channel.name}</span>}<span className="muted">· {relative(f.createdAt)}</span></div>
      {f.body && <div className="msg-body">{renderMarkdown(f.body, ctx)}</div>}
      {f.attachments.length > 0 && <Attachments list={f.attachments} />}
    </div>
  );
}

function PollView({ m, poll }: { m: Message; poll: Poll }) {
  const meId = useStore((s) => s.me!.id);
  const users = useStore((s) => s.users);
  const total = new Set(poll.options.flatMap((o) => o.votes)).size;
  const voted = poll.options.some((o) => o.votes.includes(meId));
  const vote = (optionId: string) => {
    const mine = poll.options.filter((o) => o.votes.includes(meId)).map((o) => o.id);
    const next = poll.multi ? (mine.includes(optionId) ? mine.filter((x) => x !== optionId) : [...mine, optionId]) : mine.includes(optionId) ? [] : [optionId];
    api.post<Message>(`/api/messages/${m.id}/vote`, { optionIds: next }).then((x) => upsertMessages([x])).catch(errorToast);
  };
  const canClose = !poll.closed && (m.userId === meId || canModerate());
  return (
    <div className={`poll${poll.closed ? ' closed' : ''}`}>
      <div className="poll-q">{poll.question}</div>
      <div className="poll-sub muted small">{poll.closed ? 'Poll closed' : poll.multi ? 'Choose any' : 'Choose one'} · {total} {total === 1 ? 'vote' : 'votes'}</div>
      <ul className="poll-options">
        {poll.options.map((o) => {
          const pct = total ? Math.round((o.votes.length / total) * 100) : 0;
          const mine = o.votes.includes(meId);
          return (
            <li key={o.id}>
              <button className={`poll-option${mine ? ' mine' : ''}`} disabled={poll.closed || m.id < 0} onClick={() => vote(o.id)}
                title={o.votes.map((id) => (id === meId ? 'You' : displayName(users[id]))).join(', ') || 'No votes yet'}>
                <span className="poll-bar" style={{ width: voted || poll.closed ? `${pct}%` : 0 }} />
                <span className={`poll-check${poll.multi ? ' multi' : ''}`}>{mine && <Check size={11} />}</span>
                <span className="poll-text">{o.text}</span>
                {(voted || poll.closed) && <span className="poll-pct">{pct}%</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {canClose && <button className="link small" onClick={() => { if (confirm('Close this poll? No one will be able to vote after that.')) api.post<Message>(`/api/messages/${m.id}/close-poll`).then((x) => upsertMessages([x])).catch(errorToast); }}>Close poll</button>}
    </div>
  );
}

const touchOnly = () => typeof matchMedia !== 'undefined' && matchMedia('(hover: none)').matches;

function canModerate() {
  const s = get();
  return hasPermission(s.orgs.find((o) => o.id === s.orgId), 'moderation');
}

function confirmDelete(m: Message) {
  if (!confirm('Delete this message? This can’t be undone.')) return;
  api.del(`/api/messages/${m.id}`).catch(errorToast);
}

function EditBox({ m, onDone }: { m: ClientMessage; onDone: () => void }) {
  const [text, setText] = useState(() => fromWire(m.body));
  const save = async () => {
    const body = toWire(text.trim());
    if (!body) return confirmDelete(m);
    if (body !== m.body) { try { await editMessage(m, body); } catch (e) { errorToast(e); return; } }
    onDone();
  };
  return (
    <div className="edit-box">
      <textarea autoFocus className="input textarea" value={text} rows={Math.min(10, text.split('\n').length + 1)} onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.setSelectionRange(text.length, text.length)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onDone(); } if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } }} />
      <div className="edit-actions"><span className="muted small">Escape to cancel · Enter to save</span><Button size="sm" onClick={onDone}>Cancel</Button><Button size="sm" variant="primary" onClick={save}>Save</Button></div>
    </div>
  );
}

function Reactions({ m, onAdd }: { m: Message; onAdd: (el: HTMLElement) => void }) {
  const meId = useStore((s) => s.me!.id);
  const users = useStore((s) => s.users);
  const orgId = useStore((s) => s.orgId);
  const custom = useStore((s) => (orgId ? s.emoji[orgId] : undefined)) ?? [];
  return (
    <div className="reactions">
      {m.reactions.map((r: Reaction) => {
        const mine = r.userIds.includes(meId);
        const c = r.emoji.startsWith(':') ? custom.find((e) => `:${e.name}:` === r.emoji) : null;
        const who = r.userIds.map((id) => (id === meId ? 'You' : displayName(users[id]))).join(', ');
        return (
          <button key={r.emoji} className={`reaction${mine ? ' mine' : ''}`} onClick={() => toggleReaction(m.id, r.emoji)} title={`${who} reacted with ${r.emoji}`}>
            {c ? <img src={c.url} alt={r.emoji} className="emoji-custom" /> : <span className="emoji">{r.emoji}</span>}
            <span className="count">{r.userIds.length}</span>
          </button>
        );
      })}
      <button className="reaction add" onClick={(e) => onAdd(e.currentTarget)} title="Add reaction"><SmilePlus size={15} /></button>
    </div>
  );
}

function ThreadSummary({ m }: { m: Message }) {
  const users = useStore((s) => s.users);
  if (!m.replyCount) return null;
  return (
    <button className="thread-summary" onClick={() => set({ panel: { kind: 'thread', id: m.id } })}>
      <span className="thread-faces">{m.replyUserIds.slice(0, 4).map((id) => <Avatar key={id} user={users[id]} size={20} />)}</span>
      <span className="thread-count">{m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}</span>
      {m.lastReplyAt && <span className="thread-last">{relative(m.lastReplyAt)}</span>}
    </button>
  );
}

/** Swap encrypted attachments for decrypted blob URLs (downloaded once). */
function useFileUrl(a: Attachment): string | null {
  const [url, setUrl] = useState<string | null>(a.key ? null : a.url);
  useEffect(() => { if (a.key) decryptedFileUrl(a).then(setUrl).catch(() => setUrl('')); }, [a.url, a.key]);
  return url;
}

function Attachments({ list: all }: { list: Attachment[] }) {
  const voices = all.filter((a) => a.voice);
  const list = all.filter((a) => !a.voice);
  if (!list.length) return <div className="attachments">{voices.map((a) => <VoiceMessage key={a.id} a={a} />)}</div>;
  return <AttachmentsInner list={list} voices={voices} />;
}

function AttachmentsInner({ list, voices }: { list: Attachment[]; voices: Attachment[] }) {
  const images = list.filter((a) => /^image\/(png|jpeg|gif|webp|avif)$/.test(a.mime));
  const videos = list.filter((a) => /^video\//.test(a.mime));
  const files = list.filter((a) => !images.includes(a) && !videos.includes(a));
  return (
    <div className="attachments">
      {images.length > 0 && (
        <div className={`att-images n${Math.min(images.length, 4)}`}>
          {images.map((a) => {
            const w = a.width ?? 400, h = a.height ?? 300;
            const scale = Math.min(1, 360 / h, 480 / w);
            return (
              <ImageTile key={a.id} a={a} style={images.length === 1 ? { width: Math.round(w * scale), aspectRatio: `${w} / ${h}` } : undefined} />
            );
          })}
        </div>
      )}
      {videos.map((a) => <VideoTile key={a.id} a={a} />)}
      {files.map((a) => <FileTile key={a.id} a={a} />)}
      {voices.map((a) => <VoiceMessage key={a.id} a={a} />)}
    </div>
  );
}

function ImageTile({ a, style }: { a: Attachment; style?: React.CSSProperties }) {
  const url = useFileUrl(a);
  return (
    <button className="att-image" disabled={!url} onClick={() => url && set({ modal: { kind: 'image', url, name: a.name } })} style={style}>
      {url ? <img src={url} alt={a.name} loading="lazy" /> : <span className="att-loading">{url === '' ? 'Couldn’t decrypt' : <Lock size={16} />}</span>}
    </button>
  );
}

function VideoTile({ a }: { a: Attachment }) {
  const url = useFileUrl(a);
  return url ? <video className="att-video" src={url} controls preload="metadata" /> : <div className="att-video att-loading"><Lock size={16} /></div>;
}

function FileTile({ a }: { a: Attachment }) {
  const url = useFileUrl(a);
  return (
    <a className="att-file" href={url || undefined} target="_blank" rel="noreferrer" download={a.name} aria-disabled={!url}>
      <span className="att-file-icon">{a.key ? <Lock size={18} /> : <FileText size={20} />}</span>
      <span className="att-file-meta"><span className="att-file-name">{a.name}</span><span className="muted small">{fileSize(a.size)} · {a.mime.split('/')[1]?.toUpperCase().slice(0, 8)}{a.key ? ' · Encrypted' : ''}</span></span>
      <Download size={16} className="muted" />
    </a>
  );
}

function VoiceMessage({ a }: { a: Attachment }) {
  const url = useFileUrl(a);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const dur = a.voice?.duration ?? 0;
  const peaks = a.voice?.peaks?.length ? a.voice.peaks : Array.from({ length: 40 }, () => 0.3);
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = () => {
    if (!url) return;
    if (!audio.current) {
      const el = new Audio(url);
      el.ontimeupdate = () => setPos(el.currentTime);
      el.onended = () => { setPlaying(false); setPos(0); };
      el.onpause = () => setPlaying(false);
      el.onplay = () => setPlaying(true);
      audio.current = el;
    }
    if (audio.current.paused) audio.current.play().catch(errorToast); else audio.current.pause();
  };
  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!audio.current || !dur) return;
    const r = e.currentTarget.getBoundingClientRect();
    audio.current.currentTime = ((e.clientX - r.left) / r.width) * dur;
  };
  const frac = dur ? pos / dur : 0;
  const t = (x: number) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
  return (
    <div className="voice-msg">
      <button className="voice-play" onClick={toggle} disabled={!url} aria-label={playing ? 'Pause' : 'Play voice message'}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
      <div className="voice-wave" onClick={seek}>
        {peaks.map((p, i) => <i key={i} className={i / peaks.length < frac ? 'on' : ''} style={{ height: `${Math.max(12, p * 100)}%` }} />)}
      </div>
      <span className="voice-time">{t(playing || pos ? pos : dur)}</span>
    </div>
  );
}

function EmbedView({ e }: { e: Embed }) {
  return (
    <a className="embed" href={e.url} target="_blank" rel="noreferrer noopener">
      <div className="embed-text">
        {e.siteName && <span className="embed-site">{e.siteName}</span>}
        <span className="embed-title">{e.title}</span>
        {e.description && <span className="embed-desc">{e.description}</span>}
      </div>
      {e.image && <img className="embed-img" src={e.image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
    </a>
  );
}

const STATE_LABEL: Record<string, string> = { open: 'Open', closed: 'Closed', merged: 'Merged', draft: 'Draft', success: 'Passed', failure: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped', in_progress: 'Running', queued: 'Queued', timed_out: 'Timed out' };

function Card({ card }: { card: BotCard }) {
  const ctx = useRenderCtx();
  return (
    <div className="card" style={{ '--card-color': card.color ?? 'var(--line-strong)' } as React.CSSProperties}>
      {card.repo && <a className="card-repo" href={`https://github.com/${card.repo}`} target="_blank" rel="noreferrer">{card.repo}</a>}
      {card.title && (card.url ? <a className="card-title" href={card.url} target="_blank" rel="noreferrer">{card.title}<ExternalLink size={12} /></a> : <div className="card-title">{card.title}</div>)}
      {card.fields && card.fields.length > 0 && (
        <dl className="card-fields">{card.fields.filter((f) => f.value).map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>
      )}
      {card.items && card.items.length > 0 && (
        <ul className="card-items">
          {card.items.map((it, i) => (
            <li key={i}>
              {it.state && <span className={`state state-${it.state}`}>{STATE_LABEL[it.state] ?? it.state}</span>}
              <span className="card-item-text">
                {it.url ? <a href={it.url} target="_blank" rel="noreferrer">{it.title}</a> : <span>{it.title}</span>}
                {it.meta && <span className="card-item-meta">{it.meta}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {card.footer && <div className="card-footer">{renderMarkdown(card.footer, ctx)}</div>}
    </div>
  );
}
