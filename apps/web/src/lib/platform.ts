// Where the web client is running: inside one of the Hearth apps, or a plain browser (and on which OS).
import { isNativeMobile } from './mobile';

/** True in the desktop app (Electron) and the iOS app (Capacitor). */
export const inApp = () => !!(window as any).hearthNative || isNativeMobile();

export type OS = 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'other';

export function detectOS(): OS {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Mac/.test(ua)) return 'mac';
  if (/Win/.test(ua)) return 'windows';
  if (/Linux|X11|CrOS/.test(ua)) return 'linux';
  return 'other';
}

/** Best guess at the CPU: Chromium can tell us; Safari can't, and most Macs sold since 2021 are Apple Silicon. */
export async function detectArch(os: OS): Promise<'arm64' | 'x64'> {
  try {
    const hints = await (navigator as any).userAgentData?.getHighEntropyValues?.(['architecture']);
    if (hints?.architecture) return hints.architecture === 'arm' ? 'arm64' : 'x64';
  } catch {}
  if (/aarch64|arm64/i.test(navigator.userAgent)) return 'arm64';
  return os === 'mac' ? 'arm64' : 'x64';
}
