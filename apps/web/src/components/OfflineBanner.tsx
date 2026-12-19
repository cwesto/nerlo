import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { useStore } from '../lib/store';

/** Shown when the realtime connection drops (after a short grace period, to avoid flicker). */
export function OfflineBanner() {
  const connected = useStore((s) => s.connected);
  const [show, setShow] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    addEventListener('online', up); addEventListener('offline', down);
    return () => { removeEventListener('online', up); removeEventListener('offline', down); };
  }, []);
  useEffect(() => {
    if (connected) { setShow(false); return; }
    const t = setTimeout(() => setShow(true), 2500);
    return () => clearTimeout(t);
  }, [connected]);
  if (!show && online) return null;
  return (
    <div className="offline-banner" role="status">
      <WifiOff size={14} />
      <span>{online ? 'Reconnecting…' : 'You’re offline.'} Messages you send will show as failed until you’re back; you can retry them.</span>
    </div>
  );
}
