import { useState } from 'react';
import { Timer, Check } from 'lucide-react';
import type { Channel } from '@hearth/shared';
import { api } from '../lib/api';
import { errorToast } from '../lib/store';
import { IconButton, Menu } from './ui';

const CHOICES: [number | null, string][] = [[null, 'Off'], [3600, '1 hour'], [86400, '24 hours'], [7 * 86400, '7 days'], [30 * 86400, '30 days']];

export function disappearLabel(seconds: number) {
  return CHOICES.find(([s]) => s === seconds)?.[1] ?? `${Math.round(seconds / 3600)} hours`;
}

/** Header control for disappearing messages in a DM. */
export function DisappearingMenu({ c }: { c: Channel }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (c.kind === 'channel') return null;
  const set = (seconds: number | null) =>
    api.put(`/api/channels/${c.id}/disappearing`, { seconds }).catch(errorToast);
  return (
    <>
      <IconButton label={c.disappearSeconds ? `Disappearing messages: ${disappearLabel(c.disappearSeconds)}` : 'Disappearing messages'} active={!!c.disappearSeconds} onClick={(e) => setAnchor(e.currentTarget)}>
        <Timer size={17} />{c.disappearSeconds ? <span className="icon-badge">{disappearLabel(c.disappearSeconds).replace(/ (hour|day)s?/, (m) => m.trim()[0])}</span> : null}
      </IconButton>
      {anchor && <Menu anchor={anchor} onClose={() => setAnchor(null)} placement="bottom-end" items={[
        { header: 'New messages disappear after' },
        ...CHOICES.map(([s, label]) => ({ label, hint: (c.disappearSeconds ?? null) === s ? <Check size={14} /> : undefined, onClick: () => set(s) })),
      ]} />}
    </>
  );
}
