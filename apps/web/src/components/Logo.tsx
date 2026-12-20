// The brand mark, in fixed brand colors so it matches the app icon (apps/desktop/scripts/icons.mjs).
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="logo">
      <rect width="64" height="64" rx="15" fill="currentColor" className="logo-bg" />
      <path d="M23 44V20L41 44V20" stroke="#f97316" strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="41" cy="20" r="3.5" fill="#fed7aa" />
    </svg>
  );
}
