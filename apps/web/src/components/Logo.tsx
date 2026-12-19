export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="logo">
      <rect width="64" height="64" rx="15" fill="currentColor" className="logo-bg" />
      <path d="M32 13c3 8 12 12 12 23a12 12 0 0 1-24 0c0-6 3-9 5-12 1 4 3 6 5 6-1-7 0-12 2-17z" fill="var(--accent)" />
      <path d="M32 33c2 3 5 5 5 9a5 5 0 0 1-10 0c0-3 2-5 5-9z" fill="color-mix(in oklab, var(--accent) 35%, white)" />
    </svg>
  );
}
