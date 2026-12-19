import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { Hash, Lock, Search, Users, Building2 } from 'lucide-react';
import { get, set, useStore, errorToast } from '../lib/store';
import { openDM } from '../lib/actions';
import { Avatar, Kbd } from './ui';
import { channelLabel } from './Sidebar';
import { OrgBadge } from './OrgRail';
import { useGroups } from '../lib/queries';

type Item = { key: string; label: string; sub?: string; icon: React.ReactNode; run: () => void; score: number };

function score(text: string, q: string) {
  const t = text.toLowerCase();
  if (!q) return 1;
  if (t.startsWith(q)) return 3;
  if (t.split(/[\s,_-]+/).some((w) => w.startsWith(q))) return 2;
  if (t.includes(q)) return 1;
  return 0;
}

export function QuickSwitcher() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [index, setIndex] = useState(0);
  const [, navigate] = useLocation();
  const orgs = useStore((s) => s.orgs);
  const orgId = useStore((s) => s.orgId);
  const channels = useStore((s) => s.channels);
  const users = useStore((s) => s.users);
  const members = useStore((s) => (orgId ? s.members[orgId] : undefined));
  const me = useStore((s) => s.me!.id);
  const { data: groups = [] } = useGroups(orgId);
  const org = orgs.find((o) => o.id === orgId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = e.metaKey || e.ctrlKey;
      if (m && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); setQ(''); setIndex(0); }
      else if (m && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); set({ panel: { kind: 'search', q: '' } }); }
      else if (m && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); set({ modal: { kind: 'new-dm' } }); }
      else if (m && e.key === ',') { e.preventDefault(); set({ modal: { kind: 'settings' } }); }
      else if (m && e.key === '/') { e.preventDefault(); set({ modal: { kind: 'shortcuts' } }); }
      else if (m && /^[1-9]$/.test(e.key) && !e.shiftKey) {
        const o = get().orgs[Number(e.key) - 1];
        if (o) { e.preventDefault(); navigate(`/o/${o.slug}`); }
      } else if (e.altKey && e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const s = get();
        const list = Object.values(s.channels).filter((c) => c.orgId === s.orgId && c.isMember && c.unread > 0 && !c.muted).sort((a, b) => b.lastMessageId - a.lastMessageId);
        if (list[0] && org) navigate(`/o/${org.slug}/c/${(e.key === 'ArrowDown' ? list[0] : list[list.length - 1]).id}`);
      }
    };
    const onOpen = () => { setOpen(true); setQ(''); setIndex(0); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('hearth:switcher', onOpen);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('hearth:switcher', onOpen); };
  }, [org?.slug]);

  const items = useMemo<Item[]>(() => {
    if (!open || !org) return [];
    const query = q.toLowerCase().replace(/^[#@]/, '');
    const out: Item[] = [];
    for (const c of Object.values(channels)) {
      if (c.orgId !== org.id) continue;
      const label = channelLabel(c, me, users);
      const s = score(label, query);
      if (!s) continue;
      out.push({ key: `c${c.id}`, label, sub: c.kind === 'channel' ? c.topic : undefined, score: s + (c.unread ? 0.5 : 0) + c.lastMessageId / 1e12,
        icon: c.kind === 'channel' ? (c.isPrivate ? <Lock size={16} /> : <Hash size={16} />) : <Avatar user={users[c.memberIds.find((id) => id !== me) ?? me]} size={20} />,
        run: () => navigate(`/o/${org.slug}/c/${c.id}`) });
    }
    if (query) {
      const dmWith = new Set(Object.values(channels).filter((c) => c.orgId === org.id && c.kind === 'dm').flatMap((c) => c.memberIds));
      for (const id of Object.keys(members ?? {}).map(Number)) {
        const u = users[id];
        if (!u || id === me || dmWith.has(id)) continue;
        const s = Math.max(score(u.displayName, query), score(u.username, query));
        if (s) out.push({ key: `u${id}`, label: u.displayName, sub: `@${u.username}`, score: s - 0.2, icon: <Avatar user={u} size={20} presence />,
          run: () => openDM(org.id, [id]).then((c) => navigate(`/o/${org.slug}/c/${c.id}`)).catch(errorToast) });
      }
      for (const g of groups) { const s = score(g.name, query); if (s) out.push({ key: `g${g.id}`, label: g.name, sub: 'Group', score: s - 0.3, icon: <span>{g.emoji}</span>, run: () => navigate(`/o/${org.slug}/g/${g.id}`) }); }
      for (const o of orgs) { const s = score(o.name, query); if (s && o.id !== org.id) out.push({ key: `o${o.id}`, label: o.name, sub: 'Switch organization', score: s - 0.4, icon: <OrgBadge org={o} size={20} />, run: () => navigate(`/o/${o.slug}`) }); }
      out.push({ key: 'search', label: `Search messages for “${q}”`, score: -1, icon: <Search size={16} />, run: () => set({ panel: { kind: 'search', q } }) });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 12);
  }, [open, q, channels, users, members, groups, orgs, org?.id]);

  if (!open) return null;
  const close = () => setOpen(false);
  const run = (i: number) => { items[i]?.run(); close(); };
  return (
    <div className="scrim top" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="switcher" role="dialog">
        <div className="switcher-input">
          <Search size={18} />
          <input autoFocus placeholder="Jump to a channel, person or group…" value={q}
            onChange={(e) => { setQ(e.target.value); setIndex(0); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(i + 1, items.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter') { e.preventDefault(); run(index); }
              if (e.key === 'Escape') { e.preventDefault(); close(); }
            }} />
        </div>
        <ul className="switcher-list">
          {items.map((it, i) => (
            <li key={it.key}>
              <button className={i === index ? 'on' : ''} onMouseEnter={() => setIndex(i)} onClick={() => run(i)}>
                <span className="sw-icon">{it.icon}</span><span className="sw-label">{it.label}</span>{it.sub && <span className="sw-sub">{it.sub}</span>}
              </button>
            </li>
          ))}
          {!items.length && <li className="switcher-empty muted">Nothing matches.</li>}
        </ul>
        <div className="switcher-foot"><span><Kbd>↑</Kbd><Kbd>↓</Kbd> to move</span><span><Kbd>Enter</Kbd> to open</span><span><Users size={12} /> <Building2 size={12} /> people, groups and orgs too</span></div>
      </div>
    </div>
  );
}
