// iOS app integration (Capacitor). The native shell injects window.Capacitor into the page;
// in a normal browser none of this runs.
import { api } from './api';

const TOKEN_KEY = 'hearth.pushToken';

function cap(): any {
  const c = (window as any).Capacitor;
  return c?.isNativePlatform?.() ? c : null;
}

export const isNativeMobile = () => !!cap();

function navigate(path: string) {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

let started = false;
export async function initMobile() {
  const c = cap();
  if (!c || started) return;
  started = true;
  document.documentElement.dataset.native = 'ios';
  const push = c.Plugins?.PushNotifications;
  const app = c.Plugins?.App;

  app?.addListener?.('appUrlOpen', (e: { url: string }) => {
    try { const u = new URL(e.url); navigate('/' + [u.host, u.pathname.replace(/^\//, '')].filter(Boolean).join('/') + u.search); } catch {}
  });
  if (!push) return;
  push.addListener('registration', async (t: { value: string }) => {
    localStorage.setItem(TOKEN_KEY, t.value);
    await api.post('/api/me/push-tokens', { token: t.value, platform: 'ios' }).catch(() => {});
  });
  push.addListener('pushNotificationActionPerformed', (a: { notification: { data?: { url?: string } } }) => {
    const url = a.notification?.data?.url;
    if (url && url.startsWith('/')) navigate(url);
  });
  try {
    let perm = await push.checkPermissions();
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') perm = await push.requestPermissions();
    if (perm.receive === 'granted') await push.register();
  } catch {}
}

export async function setMobileBadge(count: number) {
  const push = cap()?.Plugins?.PushNotifications;
  if (!push) return;
  // The badge on the icon is set by pushes; clear delivered notifications once everything is read.
  if (count === 0) push.removeAllDeliveredNotifications?.().catch?.(() => {});
}

/** Called on sign-out so this device stops getting pushes for the account. */
export async function forgetPushToken() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token || !cap()) return;
  await api.del(`/api/me/push-tokens/${token}`).catch(() => {});
}

/** iOS: go back to the bundled "Connect to a server" screen. */
export function changeServerMobile() {
  location.href = 'capacitor://localhost/index.html?change=1';
}
