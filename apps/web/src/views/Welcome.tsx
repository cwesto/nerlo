import { useLocation } from 'wouter';
import { Building2, LogIn, Inbox, Hourglass } from 'lucide-react';
import { BRAND } from '@hearth/shared';
import { api } from '../lib/api';
import { set, useStore, errorToast, displayName } from '../lib/store';
import { refreshOrgs } from '../lib/actions';
import { useServerConfig } from '../lib/queries';
import { relative } from '../lib/time';
import { Button } from '../components/ui';
import { Logo } from '../components/Logo';
import { OrgBadge } from '../components/OrgRail';

export function Welcome() {
  const me = useStore((s) => s.me!);
  const invites = useStore((s) => s.invites);
  const orgs = useStore((s) => s.orgs);
  const requests = useStore((s) => s.joinRequests);
  const cfg = useServerConfig().data;
  const canCreate = me.isAdmin || cfg?.orgCreation === 'anyone';
  const [, navigate] = useLocation();
  const cancel = async (id: number) => {
    try { await api.del(`/api/me/join-requests/${id}`); set({ joinRequests: requests.filter((r) => r.id !== id) }); } catch (e) { errorToast(e); }
  };
  const respond = async (id: number, action: 'accept' | 'decline') => {
    try {
      const r = await api.post(`/api/me/invites/${id}/${action}`);
      set({ invites: invites.filter((i) => i.id !== id) });
      if (action === 'accept') { await refreshOrgs(); navigate(`/o/${r.org.slug}`); }
    } catch (e) { errorToast(e); }
  };
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <Logo size={44} />
        <h1>{orgs.length ? 'Your invitations' : `Welcome to ${BRAND.name}, ${me.displayName.split(' ')[0]}`}</h1>
        <p className="muted">{orgs.length ? 'Organizations that want you on board.'
          : requests.length ? 'Your request has been sent. An admin will let you in soon.'
          : canCreate ? 'Start your organization, then invite your team.'
          : 'This server belongs to an organization. Ask one of its admins for an invite link to join.'}</p>
        {requests.length > 0 && (
          <section className="invite-inbox">
            <h4 className="section-label"><Hourglass size={14} /> Waiting for approval</h4>
            {requests.map((r) => (
              <div key={r.id} className="invite-row">
                <OrgBadge org={{ name: r.orgName, color: r.orgColor, iconUrl: null }} size={40} />
                <span className="list-text"><span className="list-title">{r.orgName}</span><span className="list-sub">Asked {relative(r.createdAt)} · an admin needs to approve you</span></span>
                <Button variant="ghost" onClick={() => cancel(r.id)}>Withdraw</Button>
              </div>
            ))}
          </section>
        )}
        {invites.length > 0 && (
          <section className="invite-inbox">
            <h4 className="section-label"><Inbox size={14} /> Pending invites</h4>
            {invites.map((i) => (
              <div key={i.id} className="invite-row">
                <OrgBadge org={{ name: i.orgName, color: i.orgColor, iconUrl: null }} size={40} />
                <span className="list-text"><span className="list-title">{i.orgName}</span><span className="list-sub">Invited by {displayName(i.invitedBy)}</span></span>
                <Button variant="ghost" onClick={() => respond(i.id, 'decline')}>Decline</Button>
                <Button variant="primary" onClick={() => respond(i.id, 'accept')}>Join</Button>
              </div>
            ))}
          </section>
        )}
        <div className="welcome-cards">
          {canCreate && (
            <button className="welcome-card" onClick={() => set({ modal: { kind: 'create-org' } })}>
              <Building2 size={22} /><strong>Create an organization</strong><span>For your company, team or club.</span>
            </button>
          )}
          <button className="welcome-card" onClick={() => set({ modal: { kind: 'join-org' } })}>
            <LogIn size={22} /><strong>Join with an invite link</strong><span>Paste a link a teammate sent you.</span>
          </button>
        </div>
        {orgs.length > 0 && <Button variant="link" onClick={() => navigate('/')}>Back to {orgs[0].name}</Button>}
      </div>
    </div>
  );
}
