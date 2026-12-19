import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { AtSign, ChevronLeft } from 'lucide-react';
import type { Message } from '@hearth/shared';
import { api } from '../lib/api';
import { useOrg, useStore, upsertMessages, displayName } from '../lib/store';
import { relative } from '../lib/time';
import { renderMarkdown } from '../lib/markdown';
import { useRenderCtx } from '../components/Message';
import { Avatar, Empty, IconButton, Spinner } from '../components/ui';
import { openSidebar } from './Shell';
import { channelLabel } from '../components/Sidebar';

export function ActivityView() {
  const org = useOrg()!;
  const users = useStore((s) => s.users);
  const channels = useStore((s) => s.channels);
  const me = useStore((s) => s.me!.id);
  const stored = useStore((s) => s.messages);
  const ctx = useRenderCtx();
  const [, navigate] = useLocation();
  const { data, isLoading } = useQuery({
    queryKey: ['activity', org.id],
    queryFn: async () => { const r = await api.get<Message[]>(`/api/orgs/${org.id}/activity`); upsertMessages(r); return r; },
    refetchInterval: 30000,
  });
  return (
    <div className="page">
      <header className="page-head">
        <IconButton label="Back" className="mobile-only back-btn" onClick={openSidebar}><ChevronLeft size={22} /></IconButton>
        <div><h1>Activity</h1><p className="muted">Where people mentioned you or replied to your threads.</p></div>
      </header>
      <div className="page-body narrow">
        {isLoading ? <div className="center"><Spinner /></div> : !data?.length ? <Empty icon={<AtSign size={24} />} title="All quiet">When someone mentions you or replies to your thread, it shows up here.</Empty> : (
          <ul className="activity-list">
            {data.map((raw) => {
              const m = stored[raw.id] ?? raw;
              const c = channels[m.channelId];
              return (
                <li key={m.id} onClick={() => navigate(`/o/${org.slug}/c/${m.channelId}?${m.parentId ? `thread=${m.parentId}&` : ''}msg=${m.parentId ?? m.id}`)}>
                  <Avatar user={users[m.userId]} size={34} />
                  <div className="activity-text">
                    <div className="activity-meta"><strong>{displayName(users[m.userId])}</strong><span className="muted">{m.parentId ? 'replied' : 'mentioned you'} in {c ? (c.kind === 'channel' ? `#${c.name}` : channelLabel(c, me, users)) : 'a conversation'}</span><span className="muted">· {relative(m.createdAt)}</span></div>
                    <div className="activity-body">{renderMarkdown(m.body, ctx)}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
