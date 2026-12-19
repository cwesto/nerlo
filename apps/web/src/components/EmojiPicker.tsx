import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Clock, Smile, Leaf, Coffee, Plane, Lightbulb, Flag, Hash as HashIcon, Users, Sparkles, Shapes } from 'lucide-react';
import { useStore, set } from '../lib/store';
import { loadEmoji, searchEmoji, withTone, type EmojiGroup } from '../lib/emoji';
import { recentEmoji } from '../lib/actions';

const GROUP_ICONS: Record<string, React.ReactNode> = {
  smileys_emotion: <Smile size={16} />, people_body: <Users size={16} />, animals_nature: <Leaf size={16} />, food_drink: <Coffee size={16} />,
  travel_places: <Plane size={16} />, activities: <Sparkles size={16} />, objects: <Lightbulb size={16} />, symbols: <HashIcon size={16} />, flags: <Flag size={16} />,
};

export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [q, setQ] = useState('');
  const [hover, setHover] = useState<{ emoji: string; name: string; url?: string } | null>(null);
  const orgId = useStore((s) => s.orgId);
  const custom = useStore((s) => (orgId ? s.emoji[orgId] : undefined)) ?? [];
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { loadEmoji().then(setGroups); input.current?.focus(); }, []);
  const recent = useMemo(() => recentEmoji(), []);
  const results = useMemo(() => (q && groups ? searchEmoji(q, 80) : null), [q, groups]);
  const customResults = q ? custom.filter((e) => e.name.includes(q.toLowerCase())) : custom;

  const jump = (id: string) => scroller.current?.querySelector(`[data-group="${id}"]`)?.scrollIntoView({ block: 'start' });
  const tone = useStore((s) => s.me?.prefs.skinTone ?? 0);
  const E = ({ e: raw, name, toned }: { e: string; name: string; toned?: boolean }) => { const e = toned ? withTone(raw, tone) : raw; return <button className="ep-emoji" onClick={() => onPick(e)} onMouseEnter={() => setHover({ emoji: e, name })}>{e}</button>; };
  const C = ({ name, url }: { name: string; url: string }) => <button className="ep-emoji" onClick={() => onPick(`:${name}:`)} onMouseEnter={() => setHover({ emoji: `:${name}:`, name: `:${name}:`, url })}><img src={url} alt={name} /></button>;

  return (
    <div className="emoji-picker">
      <div className="ep-search"><Search size={15} /><input ref={input} placeholder="Search emoji" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
        if (e.key === 'Enter') { const first = customResults[0] ? `:${customResults[0].name}:` : results?.[0] ? (results[0].tone ? withTone(results[0].emoji, tone) : results[0].emoji) : null; if (first) onPick(first); }
      }} /></div>
      {!q && (
        <div className="ep-tabs">
          {recent.length > 0 && <button onClick={() => jump('recent')} title="Recent"><Clock size={16} /></button>}
          {custom.length > 0 && <button onClick={() => jump('custom')} title="Custom"><Shapes size={16} /></button>}
          {groups?.map((g) => <button key={g.slug} onClick={() => jump(g.slug)} title={g.name}>{GROUP_ICONS[g.slug] ?? <Smile size={16} />}</button>)}
        </div>
      )}
      <div className="ep-scroll" ref={scroller}>
        {!groups && <div className="ep-loading muted small">Loading…</div>}
        {q ? (
          <div className="ep-grid">
            {customResults.map((e) => <C key={e.id} name={e.name} url={e.url} />)}
            {results?.map((e) => <E key={e.emoji} e={e.emoji} toned={e.tone} name={`:${e.slug}:`} />)}
            {!customResults.length && !results?.length && groups && <p className="muted small ep-none">No emoji match “{q}”.</p>}
          </div>
        ) : (
          <>
            {recent.length > 0 && <Section id="recent" title="Recently used">{recent.map((e) => {
              const c = e.startsWith(':') ? custom.find((x) => `:${x.name}:` === e) : null;
              return c ? <C key={e} name={c.name} url={c.url} /> : e.startsWith(':') ? null : <E key={e} e={e} name={e} />;
            })}</Section>}
            {custom.length > 0 && <Section id="custom" title="Custom">{custom.map((e) => <C key={e.id} name={e.name} url={e.url} />)}</Section>}
            {groups?.map((g) => <Section key={g.slug} id={g.slug} title={g.name}>{g.emojis.map((e) => <E key={e.emoji} e={e.emoji} toned={e.tone} name={`:${e.slug}:`} />)}</Section>)}
          </>
        )}
      </div>
      <div className="ep-foot">
        {hover ? <>{hover.url ? <img src={hover.url} alt="" className="ep-foot-img" /> : <span className="ep-foot-emoji">{hover.emoji}</span>}<span className="ep-foot-name">{hover.name}</span></>
          : <button className="link small" onClick={() => set({ modal: { kind: 'org-settings', tab: 'emoji' } })}>Add custom emoji</button>}
      </div>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="ep-section" data-group={id}>
      <h4>{title}</h4>
      <div className="ep-grid">{children}</div>
    </section>
  );
}
