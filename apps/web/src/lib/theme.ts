import type { Prefs } from '@nerlo/shared';

export const THEMES: { id: Prefs['theme']; name: string; swatch: [string, string, string] }[] = [
  { id: 'system', name: 'Match system', swatch: ['#f7f6f3', '#1b1a19', '#d4d0c8'] },
  { id: 'light', name: 'Daylight', swatch: ['#ffffff', '#f4f3ef', '#1c1917'] },
  { id: 'paper', name: 'Paper', swatch: ['#f5efe3', '#ebe3d3', '#3a3226'] },
  { id: 'dim', name: 'Dusk', swatch: ['#26262b', '#1e1e22', '#e4e4e7'] },
  { id: 'dark', name: 'Charcoal', swatch: ['#1b1a19', '#141312', '#ece9e4'] },
  { id: 'midnight', name: 'Midnight', swatch: ['#0d1117', '#080b10', '#d6dde6'] },
  { id: 'contrast', name: 'High contrast', swatch: ['#000000', '#000000', '#ffffff'] },
];

// Each accent: [light-mode color, dark-mode color]
export const ACCENTS: Record<string, { name: string; light: string; dark: string }> = {
  ember: { name: 'Ember', light: '#c2410c', dark: '#fb8a4c' },
  ochre: { name: 'Ochre', light: '#a16207', dark: '#eab54a' },
  moss: { name: 'Moss', light: '#3f6212', dark: '#a3c96b' },
  pine: { name: 'Pine', light: '#0f766e', dark: '#4fd1c1' },
  tide: { name: 'Tide', light: '#0369a1', dark: '#5cb8f0' },
  iris: { name: 'Iris', light: '#4f46e5', dark: '#a5a1ff' },
  plum: { name: 'Plum', light: '#86198f', dark: '#e08ae8' },
  rose: { name: 'Rose', light: '#be123c', dark: '#fb7392' },
  graphite: { name: 'Graphite', light: '#3f3f46', dark: '#d4d4d8' },
};

export const FONTS: Record<Prefs['font'], { name: string; stack: string }> = {
  figtree: { name: 'Figtree', stack: `"Figtree Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif` },
  system: { name: 'System', stack: `-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, Ubuntu, Cantarell, "Noto Sans", sans-serif` },
  humanist: { name: 'Humanist', stack: `"Avenir Next", Avenir, Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", source-sans-pro, sans-serif` },
  serif: { name: 'Serif', stack: `Charter, "Bitstream Charter", "Iowan Old Style", "Sitka Text", Cambria, Georgia, serif` },
  mono: { name: 'Mono', stack: `ui-monospace, "SF Mono", "Cascadia Code", "JetBrains Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace` },
};

const darkThemes = new Set(['dark', 'dim', 'midnight', 'contrast']);
let current: Prefs | null = null;
const mq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;
mq?.addEventListener('change', () => current && applyPrefs(current));

export function resolvedTheme(p: Prefs) {
  return p.theme === 'system' ? (mq?.matches ? 'dark' : 'light') : p.theme;
}

export function applyPrefs(p: Prefs) {
  current = p;
  const root = document.documentElement;
  const theme = resolvedTheme(p);
  const isDark = darkThemes.has(theme);
  root.dataset.theme = theme;
  root.dataset.density = p.density;
  root.dataset.sidebar = p.sidebar;
  root.dataset.radius = p.radius;
  root.dataset.avatars = p.showAvatars ? 'on' : 'off';
  root.classList.toggle('reduce-motion', p.reduceMotion);
  root.style.colorScheme = isDark ? 'dark' : 'light';
  const a = ACCENTS[p.accent] ?? ACCENTS.ember;
  root.style.setProperty('--accent', isDark ? a.dark : a.light);
  root.style.setProperty('--font-size', `${p.fontSize}px`);
  root.style.setProperty('--font-ui', FONTS[p.font]?.stack ?? FONTS.figtree.stack);
  document.querySelector('meta[name="theme-color"]:not([media])')?.remove();
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = getComputedStyle(root).getPropertyValue('--canvas').trim() || (isDark ? '#1b1a19' : '#f7f6f3');
  document.head.appendChild(meta);
  // Browser storage keys keep the 'hearth.' prefix from before the rename, so saved settings and drafts survive.
  try { localStorage.setItem('hearth.prefs', JSON.stringify(p)); } catch {}
  (window as any).nerloNative?.setTheme?.(isDark ? 'dark' : 'light');
}
