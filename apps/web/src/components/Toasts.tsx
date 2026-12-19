import { useStore } from '../lib/store';
export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => <div key={t.id} className={`toast${t.tone ? ` toast-${t.tone}` : ''}`}>{t.text}</div>)}
    </div>
  );
}
