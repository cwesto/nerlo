import { useEffect, useMemo } from 'react';
import { Redirect, Route, Switch, useLocation, useRoute } from 'wouter';
import { get, set, useStore, errorToast } from '../lib/store';
import { loadOrg } from '../lib/actions';
import { updateBadge, requestNotificationPermission } from '../lib/notify';
import { Sidebar } from '../components/Sidebar';
import { ChannelView } from '../components/ChannelView';
import { RightPanel } from '../components/RightPanel';
import { Modals } from '../components/Modals';
import { Welcome } from './Welcome';
import { GroupsView, GroupView } from './Groups';
import { ActivityView } from './Activity';
import { SavedView } from './Saved';
import { DownloadsView } from './Download';
import { OfflineBanner } from '../components/OfflineBanner';
import { QuickSwitcher } from '../components/QuickSwitcher';
import { Spinner } from '../components/ui';

const LAST_ORG = 'hearth.lastOrg';
const lastChannelKey = (orgId: number) => `hearth.lastChannel.${orgId}`;

export function Shell() {
  const orgs = useStore((s) => s.orgs);
  const [, params] = useRoute('/o/:slug/*?');
  const slug = params?.slug;
  const org = useMemo(() => orgs.find((o) => o.slug === slug) ?? null, [orgs, slug]);
  const [loc] = useLocation();

  useEffect(() => {
    if (!org) return;
    set({ orgId: org.id });
    localStorage.setItem(LAST_ORG, org.slug);
    loadOrg(org.id).catch(errorToast);
  }, [org?.id]);

  useEffect(() => { requestNotificationPermission(); }, []);
  useEffect(() => useStore.subscribe((s, p) => { if (s.channels !== p.channels || s.orgId !== p.orgId) updateBadge(); }), []);
  useEffect(() => {
    set({ sidebarOpen: false });
    // Channel-specific panels don't make sense on other pages.
    const k = get().panel?.kind;
    if (!/\/c\/\d+/.test(loc) && (k === 'thread' || k === 'pins' || k === 'members')) set({ panel: null });
  }, [loc]);
  useEffect(() => {
    // Deep links from the native shells (hearth://...).
    const native = (window as any).hearthNative;
    native?.onNavigate?.((path: string) => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')); });
    const onModal = (e: Event) => { if ((e as CustomEvent).detail === 'settings') set({ modal: { kind: 'settings' } }); };
    window.addEventListener('hearth:modal', onModal);
    return () => window.removeEventListener('hearth:modal', onModal);
  }, []);

  if (loc === '/' || loc === '') {
    if (!orgs.length) return <Redirect to="/welcome" />;
    const last = localStorage.getItem(LAST_ORG);
    const target = orgs.find((o) => o.slug === last) ?? orgs[0];
    return <Redirect to={`/o/${target.slug}`} />;
  }
  if (loc.startsWith('/welcome')) return <Layout><Welcome /></Layout>;
  if (slug && !org) return orgs.length ? <Redirect to="/" /> : <Redirect to="/welcome" />;
  if (!org) return <Redirect to="/" />;

  return (
    <Layout withSidebar>
      <Switch>
        <Route path="/o/:slug/c/:id">{(p) => <ChannelView key={p.id} channelId={Number(p.id)} />}</Route>
        <Route path="/o/:slug/groups">{() => <GroupsView />}</Route>
        <Route path="/o/:slug/g/:id">{(p) => <GroupView key={p.id} groupId={Number(p.id)} />}</Route>
        <Route path="/o/:slug/activity">{() => <ActivityView />}</Route>
        <Route path="/o/:slug/saved">{() => <SavedView />}</Route>
        <Route path="/o/:slug/downloads">{() => <DownloadsView />}</Route>
        <Route path="/o/:slug">{() => <OrgHome orgId={org.id} slug={org.slug} />}</Route>
        <Route>{() => <Redirect to={`/o/${org.slug}`} />}</Route>
      </Switch>
    </Layout>
  );
}

function OrgHome({ orgId, slug }: { orgId: number; slug: string }) {
  const channels = useStore((s) => s.channels);
  const loaded = useStore((s) => !!s.members[orgId]);
  // On phones the inbox is the home screen.
  if (isNarrow()) return null;
  if (!loaded) return <div className="main-loading"><Spinner /></div>;
  const last = Number(localStorage.getItem(lastChannelKey(orgId)));
  const mine = Object.values(channels).filter((c) => c.orgId === orgId);
  const target = mine.find((c) => c.id === last) ?? mine.find((c) => c.name === 'general' && !c.groupId) ?? mine[0];
  if (!target) return <Redirect to={`/o/${slug}/groups`} />;
  return <Redirect to={`/o/${slug}/c/${target.id}`} />;
}

export function rememberChannel(orgId: number, channelId: number) {
  localStorage.setItem(lastChannelKey(orgId), String(channelId));
}

const narrowQuery = typeof matchMedia !== 'undefined' ? matchMedia('(max-width: 760px)') : null;
export const isNarrow = () => !!narrowQuery?.matches;

function Layout({ children, withSidebar }: { children: React.ReactNode; withSidebar?: boolean }) {
  const panel = useStore((s) => s.panel);
  const inboxOpen = useStore((s) => s.sidebarOpen);
  const [loc] = useLocation();
  const atHome = /^\/o\/[^/]+\/?$/.test(loc);
  return (
    <div className={`shell${panel ? ' has-panel' : ''}${inboxOpen || atHome ? ' show-inbox' : ''}${withSidebar ? '' : ' no-sidebar'}`}>
      {withSidebar && <Sidebar />}
      <main className="stage">
        <OfflineBanner />
        {children}
        {panel && <RightPanel />}
      </main>
      <Modals />
      <QuickSwitcher />
    </div>
  );
}

/** Phones: go back to the inbox. */
export const openSidebar = () => set({ sidebarOpen: true });
