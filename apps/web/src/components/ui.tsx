import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { User } from '@hearth/shared';
import { useStore } from '../lib/store';

export function Button({ variant = 'default', size, className = '', loading, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'link'; size?: 'sm' | 'lg'; loading?: boolean }) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || loading} className={`btn btn-${variant}${size ? ` btn-${size}` : ''} ${className}`}>
      {loading ? <Spinner size={14} /> : null}
      {children}
    </button>
  );
}

export function IconButton({ label, className = '', active, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return <button type="button" aria-label={label} title={label} {...rest} className={`icon-btn${active ? ' is-active' : ''} ${className}`}>{children}</button>;
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} aria-label="Loading" />;
}

export function Field({ label, hint, error, children }: { label?: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label className="field">
      {label && <span className="field-label">{label}</span>}
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${props.className ?? ''}`} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`input textarea ${props.className ?? ''}`} />;
}

export function Switch({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode }) {
  return (
    <label className="switch-row">
      <span className="switch-text"><span>{label}</span>{description && <small>{description}</small>}</span>
      <button type="button" role="switch" aria-checked={checked} className={`switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}><span /></button>
    </label>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

const PALETTE = ['#b45309', '#0f766e', '#4338ca', '#a21caf', '#15803d', '#be123c', '#0369a1', '#7c2d12', '#4d7c0f', '#6d28d9'];
export function colorFor(id: number) { return PALETTE[Math.abs(id * 7919) % PALETTE.length]; }
export function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}

export function Avatar({ user, size = 36, presence, className = '' }: { user?: User; size?: number; presence?: boolean; className?: string }) {
  const online = useStore((s) => (user ? s.online.has(user.id) : false));
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4), '--av-color': colorFor(user?.id ?? 0) } as React.CSSProperties;
  return (
    <span className={`avatar ${className}`} style={style}>
      {user?.avatarUrl ? <img src={user.avatarUrl} alt="" draggable={false} /> : <span className="avatar-initials">{initials(user?.displayName ?? '?')}</span>}
      {presence && !user?.isBot && <span className={`presence${online ? ' on' : ''}`} />}
    </span>
  );
}

export function Modal({ title, onClose, children, width = 520, footer, className = '' }: { title?: ReactNode; onClose: () => void; children: ReactNode; width?: number; footer?: ReactNode; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className}`} style={{ width }} role="dialog" aria-modal="true">
        {title && (
          <header className="modal-head">
            <h2>{title}</h2>
            <IconButton label="Close" onClick={onClose}><X size={18} /></IconButton>
          </header>
        )}
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/** A floating layer anchored to an element or point. Closes on outside click / Escape. */
export function Popover({ anchor, onClose, children, placement = 'bottom-start', className = '', offset = 6 }: {
  anchor: HTMLElement | { x: number; y: number } | null; onClose: () => void; children: ReactNode; placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start'; className?: string; offset?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor || !ref.current) return;
    const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 };
    const el = ref.current.getBoundingClientRect();
    let left = placement.endsWith('end') ? r.right - el.width : placement === 'right-start' ? r.right + offset : r.left;
    let top = placement.startsWith('top') ? r.top - el.height - offset : placement === 'right-start' ? r.top : r.bottom + offset;
    if (top + el.height > innerHeight - 8) top = Math.max(8, r.top - el.height - offset);
    if (top < 8) top = 8;
    left = Math.min(Math.max(8, left), innerWidth - el.width - 8);
    setPos({ left, top });
  }, [anchor, placement, offset]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      if (anchor instanceof HTMLElement && anchor.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    setTimeout(() => document.addEventListener('mousedown', onDown), 0);
    window.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={ref} className={`popover ${className}`} style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>{children}</div>,
    document.body,
  );
}

export interface MenuItem { label?: ReactNode; icon?: ReactNode; onClick?: () => void; danger?: boolean; hint?: ReactNode; divider?: boolean; disabled?: boolean; header?: ReactNode }
export function Menu({ items, onClose, anchor, placement }: { items: MenuItem[]; onClose: () => void; anchor: HTMLElement | { x: number; y: number } | null; placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start' }) {
  return (
    <Popover anchor={anchor} onClose={onClose} placement={placement} className="menu">
      {items.map((it, i) => it.divider ? <div key={i} className="menu-divider" /> : it.header ? <div key={i} className="menu-header">{it.header}</div> : (
        <button key={i} type="button" disabled={it.disabled} className={`menu-item${it.danger ? ' danger' : ''}`} onClick={() => { onClose(); it.onClick?.(); }}>
          {it.icon && <span className="menu-icon">{it.icon}</span>}
          <span className="menu-label">{it.label}</span>
          {it.hint && <span className="menu-hint">{it.hint}</span>}
        </button>
      ))}
    </Popover>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) { return <kbd className="kbd">{children}</kbd>; }

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const mod = isMac ? '⌘' : 'Ctrl';
