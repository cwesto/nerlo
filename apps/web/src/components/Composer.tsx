import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Paperclip, Smile, Bold, Italic, Code, Link2, List, AtSign, X, FileText, Strikethrough, Mic, ChevronDown, BarChart3, Lock, Trash2, Clock, Plus, Type, ArrowUp } from 'lucide-react';
import { sendMode, encryptUpload } from '../lib/e2ee';
import { scheduleMessage } from '../lib/actions';
import { remindChoices } from './modals/MessageModals';
import { set as setStore, toast } from '../lib/store';
import { queryClient } from '../lib/query';
import type { Attachment, ID } from '@hearth/shared';
import { api } from '../lib/api';
import { get, useStore, errorToast } from '../lib/store';
import { sendMessage } from '../lib/actions';
import { sendTyping } from '../lib/socket';
import { loadEmoji, searchEmoji } from '../lib/emoji';
import { fileSize } from '../lib/time';
import { Avatar, IconButton, Popover, Menu, Button, Input, Modal, Field } from './ui';
import { EmojiPicker } from './EmojiPicker';

// ---- converting between what people type and what's stored ----
export function toWire(text: string): string {
  const s = get();
  const orgMembers = s.orgId ? Object.keys(s.members[s.orgId] ?? {}).map(Number) : [];
  const byName = new Map<string, number>();
  for (const id of orgMembers) { const u = s.users[id]; if (u) byName.set(u.username.toLowerCase(), id); }
  const chans = new Map<string, number>();
  for (const c of Object.values(s.channels)) if (c.orgId === s.orgId && c.kind === 'channel') chans.set(c.name, c.id);
  // Leave code spans alone.
  return text.split(/(```[\s\S]*?```|`[^`\n]*`)/g).map((part, i) => i % 2 ? part : part
    .replace(/(^|[\s(])@(here|channel|everyone)\b/g, '$1<!$2>')
    .replace(/(^|[\s(])@([a-zA-Z0-9_.-]+)/g, (m, pre, name) => { const id = byName.get(name.toLowerCase().replace(/\.$/, '')); return id ? `${pre}<@${id}>${name.endsWith('.') ? '.' : ''}` : m; })
    .replace(/(^|[\s(])#([a-z0-9_-]+)/g, (m, pre, name) => { const id = chans.get(name); return id ? `${pre}<#${id}>` : m; }),
  ).join('');
}

export function fromWire(body: string): string {
  const s = get();
  return body
    .replace(/<@(\d+)>/g, (_, id) => `@${s.users[+id]?.username ?? 'unknown'}`)
    .replace(/<#(\d+)>/g, (_, id) => `#${s.channels[+id]?.name ?? 'channel'}`)
    .replace(/<!(here|channel|everyone)>/g, '@$1');
}

interface Upload { key: number; file: File; progress: number; done?: Attachment; error?: string }
type Suggest = { kind: '@' | '#' | ':'; query: string; start: number; items: { key: string; label: React.ReactNode; insert: string }[]; index: number };

let uploadKey = 0;
const draftKey = (channelId: ID, parentId?: ID | null) => `hearth.draft.${channelId}.${parentId ?? 0}`;

export function Composer({ channelId, parentId = null, placeholder, autoFocus = true }: { channelId: ID; parentId?: ID | null; placeholder: string; autoFocus?: boolean }) {
  const [text, setText] = useState(() => localStorage.getItem(draftKey(channelId, parentId)) ?? '');
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [emojiAnchor, setEmojiAnchor] = useState<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const enterToSend = useStore((s) => s.me?.prefs.enterToSend ?? true);
  const channel = useStore((s) => s.channels[channelId]);
  const [schedAnchor, setSchedAnchor] = useState<HTMLElement | null>(null);
  const [customSched, setCustomSched] = useState(false);
  const [recording, setRecording] = useState(false);
  const [plusAnchor, setPlusAnchor] = useState<HTMLElement | null>(null);
  const [fmtOpen, setFmtOpen] = useState(() => localStorage.getItem('hearth.fmtBar') === '1');
  useEffect(() => { localStorage.setItem('hearth.fmtBar', fmtOpen ? '1' : '0'); }, [fmtOpen]);

  useEffect(() => { if (autoFocus && matchMedia('(pointer: fine)').matches) ta.current?.focus(); }, [channelId, parentId]);
  useEffect(() => {
    const t = setTimeout(() => { text ? localStorage.setItem(draftKey(channelId, parentId), text) : localStorage.removeItem(draftKey(channelId, parentId)); }, 250);
    return () => clearTimeout(t);
  }, [text]);
  useLayoutEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 320) + 'px';
  }, [text]);
  // Global "focus composer" (typing anywhere starts a message).
  useEffect(() => {
    if (parentId) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input,textarea,[contenteditable],.modal,.popover') || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
      ta.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [parentId]);

  function addFiles(files: FileList | File[]) {
    for (const file of Array.from(files).slice(0, 10)) {
      const key = ++uploadKey;
      setUploads((u) => [...u, { key, file, progress: 0 }]);
      uploadFor(channelId, file, (p) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: p } : x))))
        .then((done) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, done, progress: 1 } : x))))
        .catch((e) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: e.message } : x))));
    }
  }

  function take(): { body: string; attachments: Attachment[] } | null {
    const body = toWire(text.trim());
    if (uploads.some((u) => !u.done && !u.error)) { errorToast(new Error('Wait for uploads to finish')); return null; }
    const attachments = uploads.filter((u) => u.done).map((u) => u.done!);
    if (!body && !attachments.length) return null;
    setText(''); setUploads([]); setSuggest(null);
    localStorage.removeItem(draftKey(channelId, parentId));
    return { body, attachments };
  }

  async function submit() {
    const t = take();
    if (!t) return;
    // A failed send stays in the list, marked, with Retry and Discard.
    await sendMessage(channelId, t.body, { parentId, attachments: t.attachments }).catch(() => {});
  }

  async function schedule(at: number) {
    const before = text;
    const t = take();
    if (!t) return;
    try {
      await scheduleMessage(channelId, t.body, at, { parentId, attachments: t.attachments });
      queryClient.invalidateQueries({ queryKey: ['scheduled'] });
      toast(`Scheduled for ${new Date(at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, 'ok');
    } catch (e) { setText(before); errorToast(e); }
  }

  function computeSuggest(value: string, caret: number) {
    const before = value.slice(0, caret);
    const m = before.match(/(?:^|[\s(])([@#:])([\w.+-]*)$/);
    if (!m || (m[1] === ':' && m[2].length < 2)) { setSuggest(null); return; }
    const kind = m[1] as Suggest['kind'];
    const q = m[2].toLowerCase();
    const start = caret - m[2].length - 1;
    const s = get();
    let items: Suggest['items'] = [];
    if (kind === '@') {
      const ids = Object.keys(s.members[s.orgId!] ?? {}).map(Number);
      const channelMembers = new Set(s.channels[channelId]?.memberIds ?? []);
      items = ids.map((id) => s.users[id]).filter((u) => u && (u.username.toLowerCase().startsWith(q) || u.displayName.toLowerCase().split(/\s+/).some((p) => p.startsWith(q))))
        .sort((a, b) => Number(channelMembers.has(b.id)) - Number(channelMembers.has(a.id)) || a.displayName.localeCompare(b.displayName)).slice(0, 8)
        .map((u) => ({ key: `u${u.id}`, insert: `@${u.username} `, label: <><Avatar user={u} size={20} presence /><strong>{u.displayName}</strong><span className="muted">@{u.username}</span>{!channelMembers.has(u.id) && <span className="muted small"> · not in channel</span>}</> }));
      for (const sp of ['here', 'channel', 'everyone']) if (sp.startsWith(q) && q) items.push({ key: sp, insert: `@${sp} `, label: <><AtSign size={16} /><strong>@{sp}</strong><span className="muted">{sp === 'here' ? 'Notify everyone online' : 'Notify everyone in this channel'}</span></> });
    } else if (kind === '#') {
      items = Object.values(s.channels).filter((c) => c.orgId === s.orgId && c.kind === 'channel' && c.name.startsWith(q)).slice(0, 8)
        .map((c) => ({ key: `c${c.id}`, insert: `#${c.name} `, label: <><span className="muted">#</span><strong>{c.name}</strong></> }));
    } else {
      const custom = (s.emoji[s.orgId!] ?? []).filter((e) => e.name.includes(q)).slice(0, 6)
        .map((e) => ({ key: `e${e.id}`, insert: `:${e.name}: `, label: <><img src={e.url} className="emoji-custom" alt="" /><span>:{e.name}:</span></> }));
      loadEmoji().then(() => {});
      const uni = searchEmoji(q, 10).map((e) => ({ key: e.emoji, insert: `${e.emoji} `, label: <><span className="emoji">{e.emoji}</span><span>:{e.slug}:</span></> }));
      items = [...custom, ...uni].slice(0, 10);
    }
    setSuggest(items.length ? { kind, query: q, start, items, index: 0 } : null);
  }

  function applySuggest(i: number) {
    if (!suggest) return;
    const el = ta.current!;
    const caret = el.selectionStart;
    const item = suggest.items[i];
    const next = text.slice(0, suggest.start) + item.insert + text.slice(caret);
    const pos = suggest.start + item.insert.length;
    // Commit to the DOM now and place the caret immediately, so keys typed right after land in the right spot.
    flushSync(() => { setText(next); setSuggest(null); });
    el.focus(); el.setSelectionRange(pos, pos);
  }

  function wrap(before: string, after = before, placeholderText = '') {
    const el = ta.current!;
    const { selectionStart: a, selectionEnd: b } = el;
    const sel = text.slice(a, b) || placeholderText;
    const next = text.slice(0, a) + before + sel + after + text.slice(b);
    flushSync(() => setText(next));
    el.focus(); el.setSelectionRange(a + before.length, a + before.length + sel.length);
  }

  function insert(str: string) {
    const el = ta.current!;
    const a = el.selectionStart ?? text.length;
    const next = text.slice(0, a) + str + text.slice(el.selectionEnd ?? a);
    flushSync(() => setText(next));
    el.focus(); el.setSelectionRange(a + str.length, a + str.length);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (suggest) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSuggest({ ...suggest, index: (suggest.index + 1) % suggest.items.length }); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSuggest({ ...suggest, index: (suggest.index - 1 + suggest.items.length) % suggest.items.length }); return; }
      if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); applySuggest(suggest.index); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSuggest(null); return; }
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === 'b') { e.preventDefault(); wrap('**'); return; }
    if (mod && e.key === 'i') { e.preventDefault(); wrap('_'); return; }
    if (mod && e.shiftKey && (e.key === 'x' || e.key === 'X')) { e.preventDefault(); wrap('~~'); return; }
    if (mod && e.shiftKey && (e.key === 'c' || e.key === 'C')) { e.preventDefault(); wrap('`'); return; }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      const inCode = (text.slice(0, ta.current!.selectionStart).match(/```/g)?.length ?? 0) % 2 === 1;
      const send = enterToSend ? !e.shiftKey && !inCode : mod;
      if (send) { e.preventDefault(); submit(); return; }
    }
    if (e.key === 'ArrowUp' && !text) {
      // Edit my last message.
      const s = get();
      const ids = parentId ? s.threads[parentId] ?? [] : s.lists[channelId]?.ids ?? [];
      for (let i = ids.length - 1; i >= 0; i--) {
        const m = s.messages[ids[i]];
        if (m?.userId === s.me!.id && !m.deleted) {
          e.preventDefault();
          document.getElementById(`m-${m.id}`)?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          break;
        }
      }
    }
  }

  const canSend = text.trim().length > 0 || uploads.some((u) => u.done);

  return (
    <div className={`composer${dragging ? ' dragging' : ''}${parentId ? ' in-thread' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}>
      {suggest && (
        <div className="suggest">
          {suggest.items.map((it, i) => (
            <button key={it.key} className={`suggest-item${i === suggest.index ? ' on' : ''}`} onMouseDown={(e) => { e.preventDefault(); applySuggest(i); }} onMouseEnter={() => setSuggest({ ...suggest, index: i })}>{it.label}</button>
          ))}
        </div>
      )}
      <div className="composer-box">
        {uploads.length > 0 && (
          <div className="upload-chips">
            {uploads.map((u) => (
              <div key={u.key} className={`upload-chip${u.error ? ' error' : ''}`}>
                {u.file.type.startsWith('image/') ? <img src={URL.createObjectURL(u.file)} alt="" /> : <span className="upload-icon"><FileText size={18} /></span>}
                <span className="upload-meta"><span className="upload-name">{u.file.name}</span><span className="muted small">{u.error ?? (u.done ? fileSize(u.file.size) : `${Math.round(u.progress * 100)}%`)}</span></span>
                {!u.done && !u.error && <span className="upload-bar" style={{ width: `${u.progress * 100}%` }} />}
                <button className="upload-x" onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))} aria-label="Remove"><X size={13} /></button>
              </div>
            ))}
          </div>
        )}
        {recording ? <VoiceRecorder channelId={channelId} parentId={parentId} onDone={() => setRecording(false)} /> : <>
        {fmtOpen && (
          <div className="fmt-bar">
            <IconButton label="Bold" onClick={() => wrap('**')}><Bold size={15} /></IconButton>
            <IconButton label="Italic" onClick={() => wrap('_')}><Italic size={15} /></IconButton>
            <IconButton label="Strikethrough" onClick={() => wrap('~~')}><Strikethrough size={15} /></IconButton>
            <IconButton label="Code" onClick={() => (text.slice(ta.current!.selectionStart, ta.current!.selectionEnd).includes('\n') ? wrap('```\n', '\n```') : wrap('`'))}><Code size={15} /></IconButton>
            <IconButton label="Link" onClick={() => wrap('[', '](https://)', 'link text')}><Link2 size={15} /></IconButton>
            <IconButton label="List" onClick={() => insert(text && !text.endsWith('\n') ? '\n- ' : '- ')}><List size={15} /></IconButton>
            <IconButton label="Mention someone" onClick={() => { insert('@'); setTimeout(() => computeSuggest(ta.current!.value, ta.current!.selectionStart), 0); }}><AtSign size={15} /></IconButton>
          </div>
        )}
        <div className="composer-row">
          <IconButton label="Add" className={`composer-plus${plusAnchor ? ' is-active' : ''}`} onClick={(e) => setPlusAnchor(e.currentTarget)}><Plus size={20} /></IconButton>
          <textarea ref={ta} className="composer-input" rows={1} value={text} placeholder={placeholder}
            onChange={(e) => { setText(e.target.value); computeSuggest(e.target.value, e.target.selectionStart); if (e.target.value) sendTyping(channelId, parentId); }}
            onKeyDown={onKeyDown}
            onBlur={() => setTimeout(() => setSuggest(null), 150)}
            onPaste={(e) => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); addFiles(files); } }} />
          {channel?.e2ee && <span className="composer-lock" title="End-to-end encrypted"><Lock size={13} /></span>}
          <IconButton label="Formatting" className="composer-aa" active={fmtOpen} onClick={() => setFmtOpen(!fmtOpen)}><Type size={17} /></IconButton>
          <IconButton label="Emoji" onClick={(e) => setEmojiAnchor(e.currentTarget)}><Smile size={18} /></IconButton>
          {canSend ? (
            <div className="send-group">
              <button className="send ready" onClick={submit} aria-label="Send" title={enterToSend ? 'Send (Enter)' : 'Send (⌘/Ctrl+Enter)'}><ArrowUp size={18} strokeWidth={2.4} /></button>
              <button className="send-more" aria-label="Schedule for later" title="Schedule for later" onClick={(e) => setSchedAnchor(e.currentTarget)}><ChevronDown size={14} /></button>
            </div>
          ) : typeof MediaRecorder !== 'undefined' ? (
            <button className="send mic" onClick={() => setRecording(true)} aria-label="Record a voice message" title="Record a voice message"><Mic size={18} /></button>
          ) : <button className="send" disabled aria-label="Send"><ArrowUp size={18} /></button>}
        </div>
        </>}
      </div>
      {plusAnchor && <Menu anchor={plusAnchor} placement="top-start" onClose={() => setPlusAnchor(null)} items={[
        { label: 'Attach files', icon: <Paperclip size={15} />, onClick: () => fileInput.current?.click() },
        ...(typeof MediaRecorder !== 'undefined' ? [{ label: 'Voice message', icon: <Mic size={15} />, onClick: () => setRecording(true) }] : []),
        ...(!channel?.e2ee ? [{ label: 'Poll', icon: <BarChart3 size={15} />, onClick: () => setStore({ modal: { kind: 'poll', channelId, parentId } }) }] : []),
        { label: 'Mention someone', icon: <AtSign size={15} />, onClick: () => { insert('@'); setTimeout(() => computeSuggest(ta.current!.value, ta.current!.selectionStart), 0); } },
      ]} />}
      {schedAnchor && <Menu anchor={schedAnchor} placement="top-end" onClose={() => setSchedAnchor(null)} items={[
        { header: 'Schedule message' },
        ...remindChoices().filter(([l]) => !l.startsWith('In 20')).map(([label, at]) => ({ label, icon: <Clock size={15} />, onClick: () => schedule(at) })),
        { divider: true },
        { label: 'Custom time…', onClick: () => setCustomSched(true) },
      ]} />}
      {customSched && <CustomTime title="Schedule message" action="Schedule" onClose={() => setCustomSched(false)} onPick={(at) => { setCustomSched(false); schedule(at); }} />}
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
      {emojiAnchor && <Popover anchor={emojiAnchor} placement="top-start" onClose={() => setEmojiAnchor(null)} className="picker-pop"><EmojiPicker onPick={(e) => { insert(e.startsWith(':') ? `${e} ` : e); setEmojiAnchor(null); }} /></Popover>}
    </div>
  );
}


/** Upload a file for this conversation: encrypted on this device first if the conversation is end-to-end encrypted. */
export async function uploadFor(channelId: ID, file: File, onProgress?: (p: number) => void, extra: Partial<Attachment> = {}): Promise<Attachment> {
  const c = get().channels[channelId];
  const mode = c ? await sendMode(c) : { mode: 'plain' as const };
  if (mode.mode !== 'e2ee') return { ...(await api.upload(file, { onProgress })), ...extra };
  let dims: { width?: number; height?: number } = {};
  if (/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type)) {
    try { const bmp = await createImageBitmap(file); dims = { width: bmp.width, height: bmp.height }; bmp.close(); } catch {}
  }
  const enc = await encryptUpload(file);
  const up = await api.upload(enc.file, { e2ee: true, onProgress });
  // The real name and type travel only inside the encrypted message.
  return { ...up, name: file.name, mime: file.type || 'application/octet-stream', size: file.size, ...dims, key: enc.key, iv: enc.iv, ...extra };
}

export function CustomTime({ title, action, onClose, onPick }: { title: string; action: string; onClose: () => void; onPick: (at: number) => void }) {
  const [v, setV] = useState('');
  const t = v ? new Date(v).getTime() : 0;
  return (
    <Modal title={title} onClose={onClose} width={360}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!t || t < Date.now() + 30_000} onClick={() => onPick(t)}>{action}</Button></>}>
      <Field label="Date and time"><Input type="datetime-local" autoFocus value={v} onChange={(e) => setV(e.target.value)} /></Field>
    </Modal>
  );
}

/** Records from the microphone, then sends a voice message with a waveform. */
function VoiceRecorder({ channelId, parentId, onDone }: { channelId: ID; parentId: ID | null; onDone: () => void }) {
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const rec = useRef<{ mr: MediaRecorder; chunks: Blob[]; stream: MediaStream; ctx: AudioContext; peaks: number[]; start: number; send: boolean } | null>(null);

  useEffect(() => {
    let raf = 0;
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));
        const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined);
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser(); analyser.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);
        const r = { mr, chunks: [] as Blob[], stream, ctx, peaks: [] as number[], start: Date.now(), send: false };
        rec.current = r;
        mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
        mr.onstop = () => finish(r);
        mr.start(250);
        let lastPeak = 0;
        const tick = () => {
          analyser.getByteTimeDomainData(buf);
          let max = 0; for (const v of buf) max = Math.max(max, Math.abs(v - 128) / 128);
          const now = Date.now();
          if (now - lastPeak > 100) { r.peaks.push(Math.min(1, max * 1.6)); lastPeak = now; setLevel(r.peaks.slice(-48)); }
          setElapsed((now - r.start) / 1000);
          if (now - r.start > 5 * 60_000) stop(true);
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch (e) {
        errorToast(new Error(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Microphone access was blocked' : 'Couldn’t start recording'));
        onDone();
      }
    })();
    return () => { cancelled = true; cancelAnimationFrame(raf); const r = rec.current; if (r && r.mr.state !== 'inactive') { r.send = false; r.mr.stop(); } };
  }, []);

  function stop(send: boolean) {
    const r = rec.current; if (!r || r.mr.state === 'inactive') return;
    r.send = send; setBusy(send); r.mr.stop();
  }

  async function finish(r: NonNullable<typeof rec.current>) {
    r.stream.getTracks().forEach((t) => t.stop());
    r.ctx.close().catch(() => {});
    if (!r.send) { onDone(); return; }
    const duration = Math.round((Date.now() - r.start) / 100) / 10;
    if (duration < 0.6) { onDone(); return; }
    const mime = r.mr.mimeType || 'audio/webm';
    const ext = mime.includes('mp4') ? 'm4a' : 'webm';
    const file = new File(r.chunks, `Voice message.${ext}`, { type: mime.split(';')[0] });
    // Downsample the live levels to 48 bars.
    const n = 48, src = r.peaks;
    const peaks = Array.from({ length: n }, (_, i) => {
      const slice = src.slice(Math.floor((i * src.length) / n), Math.max(Math.floor(((i + 1) * src.length) / n), Math.floor((i * src.length) / n) + 1));
      return Math.round((slice.length ? Math.max(...slice) : 0) * 100) / 100;
    });
    try {
      const a = await uploadFor(channelId, file, undefined, { voice: { duration, peaks } });
      await sendMessage(channelId, '', { parentId, attachments: [a] });
    } catch (e) { errorToast(e); }
    onDone();
  }

  const t = `${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`;
  return (
    <div className="recorder">
      <button className="rec-cancel" onClick={() => stop(false)} aria-label="Discard recording" title="Discard"><Trash2 size={16} /></button>
      <span className="rec-dot" />
      <span className="rec-time">{t}</span>
      <div className="rec-wave">{level.map((p, i) => <i key={i} style={{ height: `${Math.max(8, p * 100)}%` }} />)}</div>
      <button className="send ready" disabled={busy} onClick={() => stop(true)} aria-label="Send voice message" title="Send"><ArrowUp size={18} strokeWidth={2.4} /></button>
    </div>
  );
}
