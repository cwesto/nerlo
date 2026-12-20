// Nerlo desktop shell. The app itself is the web client served by your Nerlo server;
// this wraps it with native notifications, a tray icon, badges, deep links and window memory.
const { app, BrowserWindow, Notification, Tray, Menu, shell, ipcMain, nativeImage, session, nativeTheme, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const BRAND = { name: 'Nerlo', protocol: 'nerlo' };
const LEGACY = { name: 'Hearth', protocol: 'hearth' }; // the app's name before the rename
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

app.setName(BRAND.name);
// An install from before the rename keeps its data folder: saved server, sign-in, encryption keys and settings.
{
  const legacy = path.join(app.getPath('appData'), LEGACY.name);
  if (fs.existsSync(legacy) && !fs.existsSync(app.getPath('userData'))) app.setPath('userData', legacy);
}
if (isWin) app.setAppUserModelId('net.hearth.app');

// ---------- settings ----------
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; }
}
function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(next, null, 2));
  return next;
}

let win = null;
let tray = null;
let quitting = false;
let pendingPath = null;

function serverUrl() { return loadSettings().serverUrl || null; }
function serverOrigin() { try { return new URL(serverUrl()).origin; } catch { return null; } }

// Browsers only allow the microphone on HTTPS. A LAN server is often plain http://192.168.x.x,
// so treat the configured server as secure so that huddles work there too. This has to be set before startup.
const insecureOrigin = (() => { const o = serverOrigin(); return o && o.startsWith('http:') ? o : null; })();
if (insecureOrigin) app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', insecureOrigin);

// ---------- single instance + deep links ----------
if (!app.requestSingleInstanceLock()) { app.quit(); }
// Links made before the rename use hearth://, so answer to both.
for (const p of [BRAND.protocol, LEGACY.protocol]) app.setAsDefaultProtocolClient(p);

function handleDeepLink(url) {
  // nerlo://o/acme/c/12  ->  /o/acme/c/12
  try {
    const u = new URL(url);
    const p = '/' + [u.host, u.pathname.replace(/^\//, '')].filter(Boolean).join('/') + u.search;
    if (win && !win.isDestroyed()) { win.webContents.send('navigate', p); showWindow(); }
    else pendingPath = p;
  } catch {}
}
app.on('open-url', (e, url) => { e.preventDefault(); handleDeepLink(url); });
app.on('second-instance', (_e, argv) => {
  const link = argv.find((a) => a.startsWith(`${BRAND.protocol}://`) || a.startsWith(`${LEGACY.protocol}://`));
  if (link) handleDeepLink(link);
  showWindow();
});

// ---------- window ----------
function showWindow() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  const s = loadSettings();
  const bounds = s.bounds || { width: 1280, height: 820 };
  win = new BrowserWindow({
    ...bounds,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: BRAND.name,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1b1a' : '#f5f4f0',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 14, y: 14 } : undefined,
    autoHideMenuBar: !isMac,
    icon: isMac ? undefined : path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  if (s.maximized) win.maximize();

  const save = () => {
    if (!win || win.isDestroyed()) return;
    saveSettings({ bounds: win.isMaximized() ? (loadSettings().bounds || bounds) : win.getBounds(), maximized: win.isMaximized() });
  };
  win.on('resize', debounce(save, 400));
  win.on('move', debounce(save, 400));

  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    // Closing the window keeps the app running in the tray/dock so notifications still arrive.
    if (!quitting) { e.preventDefault(); win.hide(); }
  });

  loadApp();
  setupNavigationGuards(win);
  setupContextMenu(win);
}

function loadApp() {
  const url = serverUrl();
  if (!url) { win.loadFile(path.join(__dirname, 'connect.html')); return; }
  const target = pendingPath ? url.replace(/\/$/, '') + pendingPath : url;
  pendingPath = null;
  win.loadURL(target).catch(() => {});
  win.webContents.once('did-fail-load', (_e, code, desc, failedUrl) => {
    if (code === -3) return; // aborted (navigation)
    win.loadFile(path.join(__dirname, 'connect.html'), { query: { error: `Couldn't reach ${failedUrl || url} (${desc}).` } });
  });
}

function setupNavigationGuards(w) {
  // Links to other sites open in the default browser.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    const origin = serverOrigin();
    if (url.startsWith('file:')) return;
    try { if (origin && new URL(url).origin === origin) return; } catch {}
    e.preventDefault();
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
  });
  // Downloads go to the Downloads folder without a prompt, like a browser.
  w.webContents.session.on('will-download', (_e, item) => {
    item.once('done', (_ev, state) => {
      if (state === 'completed') new Notification({ title: 'Download complete', body: item.getFilename(), silent: true }).show();
    });
  });
}

function setupContextMenu(w) {
  w.webContents.on('context-menu', (_e, p) => {
    const items = [];
    for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => w.webContents.replaceMisspelling(s) });
    if (p.misspelledWord) items.push({ label: 'Add to dictionary', click: () => w.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
    if (p.linkURL) items.push({ label: 'Open link in browser', click: () => shell.openExternal(p.linkURL) }, { label: 'Copy link', role: 'copyLink' }, { type: 'separator' });
    if (p.mediaType === 'image') items.push({ label: 'Copy image', click: () => w.webContents.copyImageAt(p.x, p.y) }, { label: 'Save image as…', click: () => w.webContents.downloadURL(p.srcURL) }, { type: 'separator' });
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
    else if (p.selectionText) items.push({ role: 'copy' });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
  });
}

// ---------- tray & menus ----------
function trayImage() {
  const file = isMac ? 'trayTemplate.png' : 'tray.png';
  const img = nativeImage.createFromPath(path.join(__dirname, '..', 'build', file));
  if (isMac) img.setTemplateImage(true);
  return img;
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip(BRAND.name);
  const menu = Menu.buildFromTemplate([
    { label: `Open ${BRAND.name}`, click: showWindow },
    { label: 'Change server…', click: changeServer },
    { type: 'separator' },
    { label: `Quit ${BRAND.name}`, click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => { if (!isMac) showWindow(); });
}

function changeServer() {
  showWindow();
  win.loadFile(path.join(__dirname, 'connect.html'), { query: { current: serverUrl() || '' } });
}

function buildAppMenu() {
  const template = [
    ...(isMac ? [{
      label: BRAND.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Preferences…', accelerator: 'Cmd+,', click: () => win?.webContents.send('navigate-modal', 'settings') },
        { label: 'Change server…', click: changeServer },
        { type: 'separator' },
        { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : [{ label: 'File', submenu: [{ label: 'Change server…', click: changeServer }, { type: 'separator' }, { label: 'Quit', accelerator: 'Ctrl+Q', click: () => { quitting = true; app.quit(); } }] }]),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC from the page ----------
ipcMain.on('notify', (_e, { title, body, url }) => {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: String(title).slice(0, 200), body: String(body).slice(0, 500), silent: true });
  n.on('click', () => { showWindow(); if (url) win.webContents.send('navigate', url); });
  n.show();
  if (isWin && win && !win.isFocused()) win.flashFrame(true);
});

ipcMain.on('badge', (_e, count, png) => {
  const n = Math.max(0, Number(count) || 0);
  if (isMac || process.platform === 'linux') app.setBadgeCount(n);
  if (isMac) app.dock?.setBadge(n ? String(n) : '');
  tray?.setToolTip(n ? `${BRAND.name} — ${n} unread mention${n === 1 ? '' : 's'}` : BRAND.name);
  if (isWin && win) {
    if (n) {
      if (typeof png === 'string' && png.startsWith('data:image/png')) win.setOverlayIcon(nativeImage.createFromDataURL(png), `${n} unread`);
    } else win.setOverlayIcon(null, '');
  }
});

ipcMain.on('theme', (_e, mode) => {
  if (win && !win.isDestroyed()) win.setBackgroundColor(mode === 'dark' ? '#1c1b1a' : '#f5f4f0');
});

ipcMain.handle('connect', async (_e, raw) => {
  let url = String(raw || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) url = `http://${url}`;
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(6000) });
    const data = await res.json();
    if (!data.ok) throw new Error('Not a Nerlo server');
  } catch (e) {
    return { ok: false, error: `Couldn't find a ${BRAND.name} server at ${url}.` };
  }
  saveSettings({ serverUrl: url });
  const origin = new URL(url).origin;
  if (origin.startsWith('http:') && origin !== insecureOrigin) {
    // Restart so the microphone can be used on this plain-http server (see above).
    app.relaunch();
    quitting = true;
    app.exit(0);
    return { ok: true };
  }
  setupPermissions();
  loadApp();
  return { ok: true };
});

ipcMain.handle('change-server', () => changeServer());

// Allow the microphone (huddles) and notifications for the configured server only.
function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen', 'speaker-selection']);
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const origin = serverOrigin();
    let ok = false;
    try { ok = !!origin && new URL(details.requestingUrl || wc.getURL()).origin === origin && allowed.has(permission); } catch {}
    cb(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => requestingOrigin === serverOrigin() && allowed.has(permission));
  ses.setUserAgent(`${ses.getUserAgent()} NerloDesktop/${app.getVersion()}`);
}

// ---------- updates ----------
function setupUpdates() {
  // Optional: if your server hosts builds at /downloads (see docs/desktop.md), the app updates itself.
  const url = serverUrl();
  if (!url || !app.isPackaged) return;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.setFeedURL({ provider: 'generic', url: `${url}/downloads/${process.platform}` });
    autoUpdater.autoDownload = true;
    autoUpdater.on('error', () => {});
    autoUpdater.on('update-downloaded', async () => {
      const r = await dialog.showMessageBox({ type: 'info', buttons: ['Restart now', 'Later'], message: `A new version of ${BRAND.name} is ready.`, detail: 'Restart to finish updating.' });
      if (r.response === 0) { quitting = true; autoUpdater.quitAndInstall(); }
    });
    autoUpdater.checkForUpdates().catch(() => {});
    setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 3600e3).unref();
  } catch {}
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ---------- lifecycle ----------
app.whenReady().then(() => {
  const link = process.argv.find((a) => a.startsWith(`${BRAND.protocol}://`) || a.startsWith(`${LEGACY.protocol}://`));
  if (link) handleDeepLink(link);
  setupPermissions();
  buildAppMenu();
  createWindow();
  createTray();
  setupUpdates();
});
app.on('activate', showWindow);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!isMac) { /* keep running in tray */ } });
