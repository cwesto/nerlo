import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { Bookmark, Clock, ChevronLeft, Send, Trash2, CalendarClock, AlertCircle, Lock } from 'lucide-react';
import type { Message, ScheduledMessage, SavedItem } from '@hearth/shared';
import { api } from '../lib/api';
import { useOrg, useStore, upsertMessages, displayName, errorToast, toast, set } from '../lib/store';
import { useSaved, useScheduled } from '../lib/queries';
import { queryClient } from '../lib/query';
import { relative, fullTime } from '../lib/time';
import { renderMarkdown } from '../lib/markdown';
import { decrypted } from '../lib/e2ee';
import { useRenderCtx } from '../components/Message';
import { CustomTime } from '../components/Composer';
import { Avatar, Button, Empty, IconButton, Segmented, Spinner } from '../components/ui';
import { openSidebar } from './Shell';
import { channelLabel } from '../components/Sidebar';

const when = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function SavedView() {
  const [tab, setTab] = useState<'saved' | 'scheduled'>(() => (location.search.includes('scheduled') ? 'scheduled' : 'saved'));
  return (
    <div className="page">
      <header className="page-head">
        <IconButton label="Back" className="mobile-only back-btn" onClick={openSidebar}><ChevronLeft size={22} /></IconButton>
        <div className="grow"><h1>Saved</h1><p className="muted">Messages you saved or asked to be reminded about, and messages waiting to send.</p></div>
        <Segmented value={tab} onChange={setTab} options={[{ value: 'saved', label: 'Saved' }, { value: 'scheduled', label: 'Scheduled' }]} />
      </header>
      <div className="page-body narrow">{tab === 'saved' ? <SavedList /> : <ScheduledList />}</div>
    </div>
  );
}

function useWhere() {
  const users = useStore((s) => s.users);
  const channels = useStore((s) => s.channels);
  const me = useStore((s) => s.me!.id);
  return (channelId: number) => { const c = channels[channelId]; return c ? (c.kind === 'channel' ? `#${c.name}` : channelLabel(c, me, users)) : 'a conversation'; };
}

function SavedList() {
  const org = useOrg()!;
  const { data, isLoading } = useSaved();
  const messages = useStore((s) => s.messages);
  const users = useStore((s) => s.users);
  const channels = useStore((s) => s.channels);
  const ctx = useRenderCtx();
  const where = useWhere();
  const [, navigate] = useLocation();
  useEffect(() => { if (data) upsertMessages(data.map((i) => i.message)); }, [data]);
  const items = (data ?? []).filter((i) => channels[i.message.channelId]?.orgId === org.id || !channels[i.message.channelId]);
  if (isLoading) return <div className="center"><Spinner /></div>;
  if (!items.length) return <Empty icon={<Bookmark size={24} />} title="Nothing saved yet">Use <strong>Save for later</strong> or <strong>Remind me</strong> from a message’s menu to keep it here.</Empty>;
  const remove = (i: SavedItem) => api.del(`/api/messages/${i.message.id}/save`).then(() => queryClient.invalidateQueries({ queryKey: ['saved'] })).catch(errorToast);
  // Upcoming reminders first, then the rest by when they were saved.
  const sorted = [...items].sort((a, b) => (a.remindAt && !a.notified ? 0 : 1) - (b.remindAt && !b.notified ? 0 : 1) || (a.remindAt ?? 0) - (b.remindAt ?? 0) || b.createdAt - a.createdAt);
  return (
    <ul className="activity-list saved-list">
      {sorted.map((i) => {
        const m: Message = messages[i.message.id] ?? i.message;
        const open = () => navigate(`/o/${org.slug}/c/${m.channelId}?${m.parentId ? `thread=${m.parentId}&` : ''}msg=${m.parentId ?? m.id}`);
        return (
          <li key={m.id} onClick={open}>
            <Avatar user={users[m.userId]} size={34} />
            <div className="activity-text">
              <div className="activity-meta"><strong>{displayName(users[m.userId])}</strong><span className="muted">in {where(m.channelId)}</span><span className="muted">· {relative(m.createdAt)}</span>
                {i.remindAt && <span className={`remind-pill${i.notified ? ' past' : ''}`} title={fullTime(i.remindAt)}><Clock size={11} /> {i.notified ? 'Reminded' : when(i.remindAt)}</span>}</div>
              <div className="activity-body">{m.e2ee && !m.body ? <span className="muted"><Lock size={12} /> Encrypted message</span> : renderMarkdown(m.body, ctx) }{!m.body && m.attachments.length > 0 && <span className="muted">{m.attachments.length} attachment(s)</span>}</div>
            </div>
            <div className="row-actions" onClick={(e) => e.stopPropagation()}>
              <IconButton label={i.remindAt && !i.notified ? 'Change reminder' : 'Remind me'} onClick={() => set({ modal: { kind: 'remind', messageId: m.id } })}><Clock size={16} /></IconButton>
              <IconButton label="Remove from saved" onClick={() => remove(i)}><Trash2 size={16} /></IconButton>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ScheduledList() {
  const org = useOrg()!;
  const { data, isLoading } = useScheduled();
  const channels = useStore((s) => s.channels);
  const where = useWhere();
  const items = (data ?? []).filter((s) => channels[s.channelId]?.orgId === org.id);
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['scheduled'] });
  if (isLoading) return <div className="center"><Spinner /></div>;
  if (!items.length) return <Empty icon={<CalendarClock size={24} />} title="No scheduled messages">Use the arrow next to Send to schedule a message for later.</Empty>;
  return (
    <>
      <ul className="activity-list">
        {items.map((s) => (
          <li key={s.id} className="no-click">
            <span className="sched-icon"><CalendarClock size={18} /></span>
            <div className="activity-text">
              <div className="activity-meta"><strong>{when(s.sendAt)}</strong><span className="muted">to {where(s.channelId)}{s.parentId ? ' (thread reply)' : ''}</span></div>
              <ScheduledBody s={s} />
              {s.error && <div className="send-failed"><AlertCircle size={14} /><span>Couldn’t send: {s.error}</span></div>}
            </div>
            <div className="row-actions">
              <Button size="sm" onClick={() => api.post(`/api/scheduled/${s.id}/send`).then(() => { toast('Sent', 'ok'); refresh(); }).catch(errorToast)}><Send size={14} /> Send now</Button>
              <IconButton label="Reschedule" onClick={() => setEditing(s)}><Clock size={16} /></IconButton>
              <IconButton label="Delete" onClick={() => { if (confirm('Delete this scheduled message?')) api.del(`/api/scheduled/${s.id}`).then(refresh).catch(errorToast); }}><Trash2 size={16} /></IconButton>
            </div>
          </li>
        ))}
      </ul>
      {editing && <CustomTime title="Reschedule" action="Reschedule" onClose={() => setEditing(null)}
        onPick={(sendAt) => { const id = editing.id; setEditing(null); api.patch(`/api/scheduled/${id}`, { sendAt }).then(refresh).catch(errorToast); }} />}
    </>
  );
}

function ScheduledBody({ s }: { s: ScheduledMessage }) {
  const ctx = useRenderCtx();
  const me = useStore((st) => st.me!.id);
  const [text, setText] = useState<string | null>(s.e2ee ? null : s.body);
  useEffect(() => {
    if (!s.e2ee) { setText(s.body); return; }
    const fake = { id: -1_000_000_000 - s.id, channelId: s.channelId, userId: me, parentId: s.parentId, body: '', createdAt: s.createdAt, editedAt: null, deleted: false,
      replyCount: 0, lastReplyAt: null, replyUserIds: [], attachments: [], embeds: [], card: null, reactions: [], pinned: false, e2ee: s.e2ee } as Message;
    decrypted(fake).then((m) => setText(m.dec === 'ok' || m.dec === 'unverified' ? m.body : '')).catch(() => setText(''));
  }, [s.id, s.e2ee?.ct]);
  if (text === null) return <div className="activity-body muted">…</div>;
  if (s.e2ee && !text) return <div className="activity-body muted"><Lock size={12} /> Encrypted message</div>;
  return <div className="activity-body">{renderMarkdown(text, ctx)}{s.attachments.length > 0 && <span className="muted"> · {s.attachments.length} attachment(s)</span>}</div>;
}
