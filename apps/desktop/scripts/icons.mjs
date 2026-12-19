// Renders the app and tray icons from SVG with a headless browser (Playwright).
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'build');
const flame = (fill, inner) => `<path d="M32 13c3 8 12 12 12 23a12 12 0 0 1-24 0c0-6 3-9 5-12 1 4 3 6 5 6-1-7 0-12 2-17z" fill="${fill}"/>${inner ? `<path d="M32 33c2 3 5 5 5 9a5 5 0 0 1-10 0c0-3 2-5 5-9z" fill="${inner}"/>` : ''}`;
// App icon: macOS-style rounded square with margin, subtle gradient.
const app = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2724"/><stop offset="1" stop-color="#151311"/></linearGradient>
  <filter id="s" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-opacity=".35"/></filter></defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)" filter="url(#s)"/>
  <rect x="100.5" y="100.5" width="823" height="823" rx="185" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="2"/>
  <g transform="translate(112 112) scale(12.5)">${flame('#f97316', '#fed7aa')}</g>
</svg>`;
// iOS: full-bleed square (the system applies the rounded mask), no transparency.
const ios = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2724"/><stop offset="1" stop-color="#151311"/></linearGradient></defs>
  <rect width="1024" height="1024" fill="url(#g)"/>
  <g transform="translate(32 40) scale(15)">${flame('#f97316', '#fed7aa')}</g>
</svg>`;
const trayColor = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 8 48 48">${flame('#f97316', '#fed7aa')}</svg>`;
const trayTemplate = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 8 48 48"><path fill-rule="evenodd" d="M32 13c3 8 12 12 12 23a12 12 0 0 1-24 0c0-6 3-9 5-12 1 4 3 6 5 6-1-7 0-12 2-17zM32 33c2 3 5 5 5 9a5 5 0 0 1-10 0c0-3 2-5 5-9z" fill="#000"/></svg>`;

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(svg, size, file) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  writeFileSync(join(out, file), await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }));
}
await render(app, 1024, 'icon.png');
await render(trayColor, 32, 'tray.png');
await render(ios, 1024, '../../mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png');
await render(trayTemplate, 22, 'trayTemplate.png');
await render(trayTemplate, 44, 'trayTemplate@2x.png');
await browser.close();
console.log('icons written to', out);
