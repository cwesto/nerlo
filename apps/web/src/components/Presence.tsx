import { useEffect, useState } from 'react';
import { Moon, Check } from 'lucide-react';
import { inDnd } from '@hearth/shared';
import { api } from '../lib/api';
import { set, useStore, errorToast } from '../lib/store';
import { Menu } from './ui';
import { CustomTime } from './Composer';

function useMinuteTick() {
  const [, setT] = useState(0);
  useEffect(() => { const i = setInterval(() => setT((x) => x + 1), 30_000); return () => clearInterval(i); }, []);
}

const untilText = (t: number) => {
  const d = new Date(t);
  const sameDay = d.toDateString() === new Date().toDateString();
  return `until ${d.toLocaleString([], sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
};

/** A short description when notifications are paused (manually or by quiet hours), else null. */
export function useDnd(): string | null {
  useMinuteTick();
  const me = useStore((s) => s.me);
  if (!me) return null;
  if (me.dndUntil && me.dndUntil > Date.now()) return `Paused ${untilText(me.dndUntil)}`;
  if (inDnd(null, me.prefs)) return 'Quiet hours';
  return null;
}

export function setDnd(until: number | null) {
  return api.put('/api/me/dnd', { until }).then((me: any) => set({ me })).catch(errorToast);
}

export function DndMenu({ anchor, onClose }: { anchor: HTMLElement; onClose: () => void }) {
  const me = useStore((s) => s.me!);
  const [custom, setCustom] = useState(false);
  const active = !!me.dndUntil && me.dndUntil > Date.now();
  const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); };
  const mins = (n: number) => Date.now() + n * 60_000;
  if (custom) return <CustomTime title="Pause notifications until" action="Pause" onClose={() => { setCustom(false); onClose(); }} onPick={(t) => { setDnd(t); setCustom(false); onClose(); }} />;
  return (
    <Menu anchor={anchor} placement="top-start" onClose={() => { if (!custom) onClose(); }} items={[
      { header: active ? <span className="row"><Moon size={13} /> Paused {untilText(me.dndUntil!)}</span> : 'Pause notifications' },
      ...(active ? [{ label: 'Resume notifications', icon: <Check size={15} />, onClick: () => setDnd(null) }, { divider: true }] : []),
      { label: 'For 30 minutes', onClick: () => setDnd(mins(30)) },
      { label: 'For 1 hour', onClick: () => setDnd(mins(60)) },
      { label: 'For 2 hours', onClick: () => setDnd(mins(120)) },
      { label: 'Until tomorrow', onClick: () => setDnd(tomorrow9()) },
      { label: 'Custom…', onClick: () => setTimeout(() => setCustom(true), 0) },
      { divider: true },
      { label: 'Quiet hours…', onClick: () => set({ modal: { kind: 'settings', tab: 'notifications' } }) },
    ]} />
  );
}
