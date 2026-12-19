import { useEffect, useState } from 'react';
import { Route, Switch, Redirect, useLocation } from 'wouter';
import { bootstrap } from './lib/actions';
import { connectSocket } from './lib/socket';
import { setUnauthorizedHandler } from './lib/api';
import { useStore } from './lib/store';
import { AuthPage } from './views/Auth';
import { InvitePage } from './views/Invite';
import { Shell } from './views/Shell';
import { Spinner } from './components/ui';
import { initMobile } from './lib/mobile';
import { Toasts } from './components/Toasts';

export function App() {
  const me = useStore((s) => s.me);
  const [state, setState] = useState<'loading' | 'in' | 'out'>('loading');
  const [loc, navigate] = useLocation();

  useEffect(() => {
    setUnauthorizedHandler(() => { useStore.setState({ me: null }); setState('out'); });
    bootstrap().then(() => { connectSocket(); setState('in'); initMobile(); }).catch(() => setState('out'));
  }, []);

  useEffect(() => { if (me && state === 'out') { connectSocket(); setState('in'); initMobile(); } }, [me, state]);

  if (state === 'loading') return <div className="boot"><Spinner size={22} /></div>;

  const publicRoute = loc.startsWith('/login') || loc.startsWith('/signup') || loc.startsWith('/invite/');
  if (state === 'out' && !publicRoute) {
    const next = loc !== '/' ? `?next=${encodeURIComponent(loc)}` : '';
    return <Redirect to={`/login${next}`} />;
  }

  return (
    <>
      <Switch>
        <Route path="/login">{state === 'in' ? <Redirect to={nextParam() ?? '/'} /> : <AuthPage mode="login" onDone={() => navigate(nextParam() ?? '/')} />}</Route>
        <Route path="/signup">{state === 'in' ? <Redirect to="/" /> : <AuthPage mode="signup" onDone={() => navigate(nextParam() ?? '/')} />}</Route>
        <Route path="/invite/:code">{(p) => <InvitePage code={p.code} signedIn={state === 'in'} />}</Route>
        <Route>{state === 'in' ? <Shell /> : null}</Route>
      </Switch>
      <Toasts />
    </>
  );
}

function nextParam() {
  const n = new URLSearchParams(location.search).get('next');
  return n && n.startsWith('/') && !n.startsWith('//') ? n : null;
}
