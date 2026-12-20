// Exposes a small, safe bridge to the web app as window.nerloNative, and as window.hearthNative for servers
// still serving the web client from before the rename.
const { contextBridge, ipcRenderer } = require('electron');

const bridge = {
  platform: process.platform,
  notify: (n) => ipcRenderer.send('notify', { title: n.title, body: n.body, url: n.url }),
  setBadge: (count) => ipcRenderer.send('badge', count, process.platform === 'win32' && count ? badgePng(count) : null),
  setTheme: (mode) => ipcRenderer.send('theme', mode),
  onNavigate: (cb) => {
    ipcRenderer.on('navigate', (_e, path) => cb(path));
    ipcRenderer.on('navigate-modal', (_e, modal) => {
      for (const name of ['nerlo:modal', 'hearth:modal']) window.dispatchEvent(new CustomEvent(name, { detail: modal }));
    });
  },
  changeServer: () => ipcRenderer.invoke('change-server'),
  connect: (url) => ipcRenderer.invoke('connect', url),
};
contextBridge.exposeInMainWorld('nerloNative', bridge);
contextBridge.exposeInMainWorld('hearthNative', bridge);

// Windows taskbar overlay: a red dot with the count, drawn here because main can't render SVG.
function badgePng(n) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d');
    g.fillStyle = '#d93025'; g.beginPath(); g.arc(16, 16, 16, 0, Math.PI * 2); g.fill();
    const text = n > 99 ? '99+' : String(n);
    g.fillStyle = '#fff'; g.font = `bold ${text.length > 2 ? 12 : 18}px "Segoe UI", Arial`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 16, 17);
    return c.toDataURL('image/png');
  } catch { return null; }
}
