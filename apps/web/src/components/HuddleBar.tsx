import { Mic, MicOff, Headphones, HeadphoneOff, PhoneOff } from 'lucide-react';
import { useLocation } from 'wouter';
import { useStore } from '../lib/store';
import { huddle, useHuddle } from '../lib/huddle';
import { Avatar } from './ui';
import { channelLabel } from './Sidebar';

export function HuddleBar() {
  const { channelId, muted, deafened, connecting } = useHuddle();
  const h = useStore((s) => (channelId ? s.huddles[channelId] : undefined));
  const c = useStore((s) => (channelId ? s.channels[channelId] : undefined));
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me!.id);
  const org = useStore((s) => s.orgs.find((o) => o.id === c?.orgId));
  const [, navigate] = useLocation();
  if (!channelId) return null;
  const name = c ? (c.kind === 'channel' ? `#${c.name}` : channelLabel(c, me, users)) : 'Call';
  return (
    <div className="huddle-bar">
      <button className="huddle-where" onClick={() => org && navigate(`/o/${org.slug}/c/${channelId}`)}>
        <span className="huddle-live" />{connecting ? 'Connecting…' : `Call in ${name}`}
      </button>
      <div className="huddle-people">
        {(h?.participants ?? []).map((p) => (
          <span key={p.userId} className={`huddle-person${p.speaking ? ' speaking' : ''}${p.muted ? ' is-muted' : ''}`} title={`${users[p.userId]?.displayName ?? ''}${p.muted ? ' (muted)' : ''}`}>
            <Avatar user={users[p.userId]} size={30} />
            {p.muted && <span className="huddle-mute-badge"><MicOff size={10} /></span>}
          </span>
        ))}
      </div>
      <div className="huddle-controls">
        <button className={muted ? 'off' : ''} onClick={() => huddle.toggleMute()} title={muted ? 'Unmute' : 'Mute'}>{muted ? <MicOff size={17} /> : <Mic size={17} />}</button>
        <button className={deafened ? 'off' : ''} onClick={() => huddle.toggleDeafen()} title={deafened ? 'Turn sound on' : 'Turn sound off'}>{deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />}</button>
        <button className="leave" onClick={() => huddle.leave()} title="Leave"><PhoneOff size={17} /></button>
      </div>
    </div>
  );
}
