import { useMemo, useState } from 'react';
import { Hash, Lock, Plus, X, Search } from 'lucide-react';
import type { Channel, ID } from '@hearth/shared';
import { api } from '../../lib/api';
import { useStore, errorToast, toast } from '../../lib/store';
import { sendMessage } from '../../lib/actions';
import { sendMode, type ClientMessage } from '../../lib/e2ee';
import { queryClient } from '../../lib/query';
import { Avatar, Button, Field, Input, Modal, Switch } from '../ui';
import { channelLabel } from '../Sidebar';
import { toWire } from '../Composer';

// ---------- forward ----------
export function ForwardModal({ messageId, onClose }: { messageId: ID; onClose: () => void }) {
  const m = useStore((s) => s.messages[messageId]) as ClientMessage | undefined;
  const me = useStore((s) => s.me!);
  const users = useStore((s) => s.users);
  const channels = useStore((s) => s.channels);
  const orgId = useStore((s) => s.orgId);
  const [q, setQ] = useState('');
  const [to, setTo] = useState<Channel | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useMemo(() => Object.values(channels)
    .filter((c) => c.orgId === orgId && c.isMember && !c.archived)
    .filter((c) => !q || channelLabel(c, me.id, users).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => b.lastMessageId - a.lastMessageId).slice(0, 30), [channels, orgId, q]);

  if (!m) return null;
  const go = async () => {
    if (!to) return;
    setBusy(true);
    try {
      if (m.e2ee) {
        // Encrypted originals are re-encrypted here; the server never sees them.
        const mode = await sendMode(to);
        if (mode.mode !== 'e2ee') throw new Error('Encrypted messages can only be forwarded to other encrypted conversations.');
        await sendMessage(to.id, toWire(note.trim()), { forward: { messageId: m.id, channelId: m.channelId, userId: m.userId, createdAt: m.createdAt, body: m.body, attachments: m.attachments } });
      } else {
        const mode = await sendMode(to);
        if (mode.mode === 'e2ee') await sendMessage(to.id, toWire(note.trim()), { forward: { messageId: m.id, channelId: m.channelId, userId: m.userId, createdAt: m.createdAt, body: m.body, attachments: m.attachments } });
        else await sendMessage(to.id, toWire(note.trim()), { forwardId: m.id });
      }
      toast(`Forwarded to ${to.kind === 'channel' ? '#' : ''}${channelLabel(to, me.id, users)}`, 'ok');
      onClose();
    } catch (e) { errorToast(e); }
    setBusy(false);
  };
  return (
    <Modal title="Forward message" onClose={onClose} width={480}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!to} loading={busy} onClick={go}>Forward</Button></>}>
      <div className="stack">
        {to ? (
          <div className="forward-to"><span className="muted">To</span>
            <span className="chip">{to.kind === 'channel' ? <Hash size={13} /> : null}{channelLabel(to, me.id, users)}<button onClick={() => setTo(null)} aria-label="Change"><X size={12} /></button></span>
          </div>
        ) : (
          <>
            <div className="input-icon"><Search size={15} /><Input autoFocus placeholder="Search channels and people" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <ul className="pick-list">
              {list.map((c) => {
                const other = c.kind !== 'channel' ? c.memberIds.find((id) => id !== me.id) : undefined;
                return (
                  <li key={c.id}><button onClick={() => setTo(c)}>
                    {c.kind === 'channel' ? (c.isPrivate ? <Lock size={15} /> : <Hash size={15} />) : <Avatar user={users[other ?? me.id]} size={20} />}
                    <span>{channelLabel(c, me.id, users)}</span>{c.e2ee && <Lock size={12} className="muted" />}
                  </button></li>
                );
              })}
            </ul>
          </>
        )}
        {to && <Field label="Add a note (optional)"><Input autoFocus value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} /></Field>}
        <div className="forward-preview"><div className="muted small">{users[m.userId]?.displayName}</div><div className="clamp-3">{m.body || (m.attachments.length ? `${m.attachments.length} attachment(s)` : '')}</div></div>
      </div>
    </Modal>
  );
}

// ---------- poll ----------
export function PollModal({ channelId, parentId, onClose }: { channelId: ID; parentId: ID | null; onClose: () => void }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const [busy, setBusy] = useState(false);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  const go = async () => {
    setBusy(true);
    try { await sendMessage(channelId, '', { parentId, poll: { question: question.trim(), options: filled, multi } }); onClose(); }
    catch (e) { errorToast(e); setBusy(false); }
  };
  return (
    <Modal title="Create a poll" onClose={onClose} width={460}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!question.trim() || filled.length < 2} onClick={go}>Post poll</Button></>}>
      <div className="stack">
        <Field label="Question"><Input autoFocus maxLength={300} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Where should we get lunch?" /></Field>
        <div className="stack-sm">
          <span className="field-label">Options</span>
          {options.map((o, i) => (
            <div key={i} className="row">
              <Input value={o} maxLength={120} placeholder={`Option ${i + 1}`} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))}
                onKeyDown={(e) => { if (e.key === 'Enter' && i === options.length - 1 && options.length < 10) setOptions([...options, '']); }} />
              {options.length > 2 && <Button variant="ghost" size="sm" aria-label="Remove option" onClick={() => setOptions(options.filter((_, j) => j !== i))}><X size={14} /></Button>}
            </div>
          ))}
          {options.length < 10 && <Button variant="ghost" size="sm" onClick={() => setOptions([...options, ''])}><Plus size={14} /> Add option</Button>}
        </div>
        <Switch label="Allow more than one choice" checked={multi} onChange={setMulti} />
      </div>
    </Modal>
  );
}

// ---------- remind ----------
function at(hour: number, addDays: number) {
  const d = new Date(); d.setDate(d.getDate() + addDays); d.setHours(hour, 0, 0, 0); return d.getTime();
}
export function remindChoices(): [string, number][] {
  const now = Date.now();
  const d = new Date();
  const mondayIn = ((8 - d.getDay()) % 7) || 7;
  return [
    ['In 20 minutes', now + 20 * 60_000],
    ['In 1 hour', now + 3_600_000],
    ['In 3 hours', now + 3 * 3_600_000],
    ...(d.getHours() < 17 ? [['Later today (5 PM)', at(17, 0)] as [string, number]] : []),
    ['Tomorrow (9 AM)', at(9, 1)],
    ['Next week (Mon 9 AM)', at(9, mondayIn)],
  ];
}

export function RemindModal({ messageId, onClose }: { messageId: ID; onClose: () => void }) {
  const [custom, setCustom] = useState('');
  const save = async (remindAt: number) => {
    try {
      await api.put(`/api/messages/${messageId}/save`, { remindAt });
      queryClient.invalidateQueries({ queryKey: ['saved'] });
      toast(`I’ll remind you ${new Date(remindAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`, 'ok');
      onClose();
    } catch (e) { errorToast(e); }
  };
  return (
    <Modal title="Remind me about this" onClose={onClose} width={380}>
      <div className="stack-sm">
        <ul className="pick-list">{remindChoices().map(([label, t]) => <li key={label}><button onClick={() => save(t)}><span>{label}</span></button></li>)}</ul>
        <Field label="Or pick a time"><div className="row"><Input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <Button variant="primary" disabled={!custom || new Date(custom).getTime() < Date.now()} onClick={() => save(new Date(custom).getTime())}>Set</Button></div></Field>
      </div>
    </Modal>
  );
}

