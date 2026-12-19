// The download page. In a browser (when the server is set to apps-only) it is the whole site; inside the apps it's
// "Get the apps", for installing on another computer or phone.
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Copy, Download as DownloadIcon, ExternalLink, Laptop, Monitor, Smartphone, Terminal } from 'lucide-react';
import { BRAND, type Download } from '@hearth/shared';
import { api } from '../lib/api';
import { useServerConfig } from '../lib/queries';
import { toast, useStore } from '../lib/store';
import { fileSize } from '../lib/time';
import { detectArch, detectOS, type OS } from '../lib/platform';
import { Logo } from '../components/Logo';
import { IconButton, Spinner } from '../components/ui';
import { openSidebar } from './Shell';

type Listing = { files: Download[]; iosUrl: string | null };

const KIND_LABEL: Record<Download['kind'], string> = { dmg: 'Disk image (.dmg)', exe: 'Installer (.exe)', appimage: 'AppImage, any distro', deb: 'Ubuntu, Debian (.deb)', rpm: 'Fedora, RHEL (.rpm)' };
const ARCH_LABEL = (d: Download) => d.platform === 'mac' ? (d.arch === 'arm64' ? 'Apple Silicon' : 'Intel') : d.arch === 'universal' ? 'x64 and Arm' : d.arch === 'arm64' ? 'Arm' : 'x64';
const OS_NAME: Record<OS, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux', ios: 'iPhone', android: 'Android', other: 'your computer' };
const ORDER: Record<Download['kind'], number> = { dmg: 0, exe: 0, deb: 0, appimage: 1, rpm: 2 };

export const useDownloads = () => useQuery({ queryKey: ['downloads'], queryFn: () => api.get<Listing>('/api/downloads'), staleTime: 60_000 });

function pick(files: Download[], os: OS, arch: 'arm64' | 'x64'): Download | undefined {
  if (os === 'mac') return files.find((f) => f.platform === 'mac' && f.arch === arch) ?? files.find((f) => f.platform === 'mac');
  if (os === 'windows') return files.find((f) => f.platform === 'windows');
  if (os === 'linux') return files.filter((f) => f.platform === 'linux').sort((a, b) => Number(b.arch === arch) - Number(a.arch === arch) || ORDER[a.kind] - ORDER[b.kind])[0];
  return undefined;
}

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text).then(() => toast(`${what} copied`)).catch(() => toast(`Couldn’t copy. Select it and copy it yourself.`, 'error'));
}

/** Standalone page shown to browsers. `invite` is set when someone opened an invite link. */
export function DownloadPage({ invite }: { invite?: string }) {
  return (
    <div className="dl-site">
      <div className="dl-card">
        <div className="auth-brand"><Logo size={30} /><span>{BRAND.name}</span></div>
        <DownloadBody standalone invite={invite} />
      </div>
      <p className="dl-foot">Already installed? <a href={invite ? `hearth://invite/${invite}` : 'hearth://'}>Open {BRAND.name}</a></p>
    </div>
  );
}

/** "Get the apps", inside the app. */
export function DownloadsView() {
  return (
    <div className="page">
      <header className="page-head">
        <IconButton label="Back" className="mobile-only back-btn" onClick={openSidebar}><ChevronLeft size={22} /></IconButton>
        <div><h1>Get the apps</h1><p className="muted">Install {BRAND.name} on your other computers and your phone.</p></div>
      </header>
      <div className="page-body narrow"><DownloadBody /></div>
    </div>
  );
}

function DownloadBody({ standalone, invite }: { standalone?: boolean; invite?: string }) {
  const { data, isLoading } = useDownloads();
  const cfg = useServerConfig().data;
  const appsOnly = cfg?.browserAccess === 'apps';
  const isAdmin = useStore((s) => !!s.me?.isAdmin);
  const signedIn = useStore((s) => !!s.me);
  const os = useMemo(detectOS, []);
  const [arch, setArch] = useState<'arm64' | 'x64'>(os === 'mac' ? 'arm64' : 'x64');
  useEffect(() => { detectArch(os).then(setArch); }, [os]);
  const files = data?.files ?? [];
  const best = pick(files, os, arch);
  // The server's configured address (HEARTH_PUBLIC_URL), so a page opened by IP doesn't hand out the IP.
  const server = cfg?.publicUrl || location.origin;
  // Every organization runs its own server. Only point people at this one when they're joining it (an invite link)
  // or already belong to it; a stranger who lands here is told to ask their own organization for its address.
  const showServer = !standalone || signedIn || !!invite;
  const groups: { os: OS; icon: React.ReactNode; files: Download[] }[] = [
    { os: 'mac', icon: <Laptop size={20} />, files: files.filter((f) => f.platform === 'mac').sort((a) => (a.arch === 'arm64' ? -1 : 1)) },
    { os: 'windows', icon: <Monitor size={20} />, files: files.filter((f) => f.platform === 'windows') },
    { os: 'linux', icon: <Terminal size={20} />, files: files.filter((f) => f.platform === 'linux').sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.arch.localeCompare(b.arch)) },
  ];

  if (isLoading) return <div className="dl-loading"><Spinner /></div>;

  return (
    <div className="dl">
      {standalone && (
        <div className="dl-hero">
          <h1>{invite ? 'You’re invited' : best ? `Get ${BRAND.name} for ${OS_NAME[os]}` : `${BRAND.name} runs as an app`}</h1>
          <p>{invite
            ? `Install the ${BRAND.name} app, connect it to this server, then open your invite in it.`
            : `Conversations happen in the ${BRAND.name} app. Install it, then connect it to your organization’s ${BRAND.name} server.`}</p>
        </div>
      )}

      {best && (
        <div className="dl-primary">
          <a className="btn btn-primary btn-lg dl-main" href={best.url} download>
            <DownloadIcon size={18} /> Download for {OS_NAME[os]}{best.platform === 'mac' ? ` (${ARCH_LABEL(best)})` : ''}
          </a>
          <span className="muted small">Version {best.version} · {fileSize(best.size)}{best.platform === 'linux' ? ` · ${KIND_LABEL[best.kind]}` : ''}</span>
        </div>
      )}
      {os === 'ios' && data?.iosUrl && (
        <div className="dl-primary"><a className="btn btn-primary btn-lg dl-main" href={data.iosUrl}><Smartphone size={18} /> Get the iPhone app</a></div>
      )}

      <ol className="dl-steps">
        <li><strong>Install</strong> the app for your device below.</li>
        {showServer ? (
          <li>
            <strong>Open it</strong> and enter this server address:
            <span className="dl-server"><code>{server}</code><button onClick={() => copy(server, 'Address')} title="Copy address"><Copy size={14} /></button></span>
          </li>
        ) : (
          <li>
            <strong>Open it</strong> and enter your organization’s server address. Each organization runs its own {BRAND.name} server,
            so ask your organization’s admin for the address and an invite.
          </li>
        )}
        <li>{invite ? <><strong>Open your invite</strong> in the app: <a href={`hearth://invite/${invite}`}>open invite</a>, or paste the code <code className="dl-code">{invite}</code> under “Join with an invite”.</> : <><strong>Sign in</strong>, or create an account if you don’t have one.</>}</li>
      </ol>

      <div className="dl-grid">
        {groups.map((g) => (
          <section key={g.os} className={`dl-platform${g.os === os ? ' current' : ''}`}>
            <h3><span className="dl-icon">{g.icon}</span>{OS_NAME[g.os]}</h3>
            {g.files.length ? (
              <ul>
                {g.files.map((f) => (
                  <li key={f.url}>
                    <a href={f.url} download><DownloadIcon size={14} />{g.os === 'linux' ? KIND_LABEL[f.kind] : ARCH_LABEL(f)}</a>
                    <span className="muted small">{g.os === 'linux' ? `${ARCH_LABEL(f)} · ` : ''}{fileSize(f.size)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="muted small">Not available yet.</p>}
          </section>
        ))}
        <section className={`dl-platform${os === 'ios' ? ' current' : ''}`}>
          <h3><span className="dl-icon"><Smartphone size={20} /></span>iPhone and iPad</h3>
          {data?.iosUrl ? <ul><li><a href={data.iosUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} />Get the app</a></li></ul> : <p className="muted small">Coming soon.</p>}
        </section>
      </div>

      {!files.length && (
        <p className="dl-empty muted">{isAdmin
          ? <>No installers are published on this server yet. Build them (docs/desktop.md), then run <code>hearth-admin publish-downloads</code> on the server.</>
          : 'The person who runs this server hasn’t published the apps yet. Check back soon.'}</p>
      )}
      {!standalone && appsOnly && <p className="muted small dl-share">To invite someone, share <button className="btn-link" onClick={() => copy(server, 'Link')}>{server}</button>. In a web browser it opens this page.</p>}
    </div>
  );
}
