import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { api } from '../lib/api';
import { refreshOrgs } from '../lib/actions';
import { AuthPage, AuthShell } from './Auth';
import { Button, Spinner } from '../components/ui';

export function InvitePage({ code, signedIn }: { code: string; signedIn: boolean }) {
  const [info, setInfo] = useState<{ org: { id: number; name: string; color: string; iconUrl: string | null; members: number } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [, navigate] = useLocation();

  useEffect(() => { api.get(`/api/invites/${code}`).then(setInfo).catch((e) => setError(e.message)); }, [code]);

  async function accept() {
    setBusy(true);
    try {
      const r = await api.post(`/api/invites/${code}/accept`);
      await refreshOrgs();
      if (r.pending) { setPending(true); setBusy(false); return; }
      navigate(`/o/${r.slug}`);
    } catch (e: any) { setError(e.message); setBusy(false); }
  }

  if (error) return <AuthShell><h1>Invite unavailable</h1><p className="auth-sub">{error}</p><Button onClick={() => navigate('/')}>Go home</Button></AuthShell>;
  if (!info) return <div className="boot"><Spinner size={22} /></div>;
  if (pending) return <AuthShell><h1>Request sent</h1><p className="auth-sub">An admin of {info.org.name} needs to approve you before you can join. You’ll be let in as soon as they do.</p><Button onClick={() => navigate('/welcome')}>OK</Button></AuthShell>;
  if (!signedIn) return <AuthPage mode="signup" inviteCode={code} orgName={info.org.name} onDone={() => navigate('/')} />;
  return (
    <AuthShell>
      <div className="invite-org">
        <span className="org-badge lg" style={{ background: info.org.color }}>{info.org.iconUrl ? <img src={info.org.iconUrl} alt="" /> : info.org.name[0]}</span>
        <h1>Join {info.org.name}</h1>
        <p className="auth-sub">{info.org.members} {info.org.members === 1 ? 'member' : 'members'}</p>
      </div>
      <Button variant="primary" size="lg" loading={busy} onClick={accept}>Accept invite</Button>
    </AuthShell>
  );
}
