import { useState } from 'react';
import { useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search, Hash, Lock, Users, ChevronLeft, Pencil, Trash2 } from 'lucide-react';
import type { Channel, Group } from '@hearth/shared';
import { api } from '../lib/api';
import { set, useOrg, errorToast, upsertChannel, useStore } from '../lib/store';
import { useGroups } from '../lib/queries';
import { Avatar, Button, Empty, IconButton, Input, Spinner } from '../components/ui';
import { openSidebar } from './Shell';

export function GroupsView() {
  const org = useOrg()!;
  const { data: groups, isLoading } = useGroups(org.id);
  const [q, setQ] = useState('');
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const list = (groups ?? []).filter((g) => !q || g.name.toLowerCase().includes(q.toLowerCase()) || g.description.toLowerCase().includes(q.toLowerCase()));
  const mine = list.filter((g) => g.isMember);
  const others = list.filter((g) => !g.isMember);
  const join = async (g: Group) => {
    try { await api.post(`/api/groups/${g.id}/join`); qc.invalidateQueries({ queryKey: ['groups', org.id] }); } catch (e) { errorToast(e); }
  };
  return (
    <div className="page">
      <header className="page-head">
        <IconButton label="Back" className="mobile-only back-btn" onClick={openSidebar}><ChevronLeft size={22} /></IconButton>
        <div><h1>Groups</h1><p className="muted">Interest groups in {org.name}. Join any of them; each has its own channels.</p></div>
        <Button variant="primary" onClick={() => set({ modal: { kind: 'create-group' } })}><Plus size={16} /> Start a group</Button>
      </header>
      <div className="page-body">
        <div className="input-icon page-search"><Search size={16} /><Input placeholder="Find a group" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {isLoading ? <div className="center"><Spinner /></div> : !groups?.length ? (
          <Empty icon={<Users size={24} />} title="No groups yet">Groups bring people together around interests: running, book club, a side project. <br /><Button variant="primary" onClick={() => set({ modal: { kind: 'create-group' } })}>Start the first one</Button></Empty>
        ) : (
          <>
            {mine.length > 0 && <><h4 className="section-label">Your groups</h4><div className="group-grid">{mine.map((g) => <GroupCard key={g.id} g={g} onOpen={() => navigate(`/o/${org.slug}/g/${g.id}`)} />)}</div></>}
            {others.length > 0 && <><h4 className="section-label">Discover</h4><div className="group-grid">{others.map((g) => <GroupCard key={g.id} g={g} onOpen={() => navigate(`/o/${org.slug}/g/${g.id}`)} onJoin={() => join(g)} />)}</div></>}
          </>
        )}
      </div>
    </div>
  );
}

function GroupCard({ g, onOpen, onJoin }: { g: Group; onOpen: () => void; onJoin?: () => void }) {
  return (
    <div className="group-card" style={{ '--g': g.color } as React.CSSProperties} onClick={onOpen}>
      <span className="group-tile">{g.emoji}</span>
      <div className="group-card-text">
        <strong>{g.name}</strong>
        <p>{g.description || <span className="muted">No description</span>}</p>
        <span className="muted small"><Users size={12} /> {g.memberCount} {g.memberCount === 1 ? 'member' : 'members'}</span>
      </div>
      {onJoin && <Button size="sm" onClick={(e) => { e.stopPropagation(); onJoin(); }}>Join</Button>}
    </div>
  );
}

export function GroupView({ groupId }: { groupId: number }) {
  const org = useOrg()!;
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const live = useStore((s) => s.channels);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['group', groupId], queryFn: () => api.get<{ group: Group; channels: Channel[]; members: any[]; canManage: boolean }>(`/api/groups/${groupId}`) });
  const [editing, setEditing] = useState(false);
  const [desc, setDesc] = useState('');
  if (isLoading) return <div className="main-loading"><Spinner /></div>;
  if (error || !data) return <div className="main-loading"><p className="muted">{(error as Error)?.message ?? 'Group not found'}</p></div>;
  const { group: g, channels, members, canManage } = data;
  const refresh = () => { refetch(); qc.invalidateQueries({ queryKey: ['groups', org.id] }); };
  const toggle = async () => {
    try { await api.post(`/api/groups/${g.id}/${g.isMember ? 'leave' : 'join'}`); refresh(); } catch (e) { errorToast(e); }
  };
  const openChannel = async (c: Channel) => {
    if (!live[c.id]?.isMember && g.isMember && !c.isPrivate) { try { upsertChannel(await api.post(`/api/channels/${c.id}/join`)); } catch {} }
    navigate(`/o/${org.slug}/c/${c.id}`);
  };
  return (
    <div className="page">
      <div className="group-banner" style={{ '--g': g.color } as React.CSSProperties}>
        <IconButton label="Back" className="mobile-only back-btn" onClick={openSidebar}><ChevronLeft size={22} /></IconButton>
        <span className="group-tile lg">{g.emoji}</span>
        <div className="grow">
          <h1>{g.name}</h1>
          {editing ? (
            <div className="row"><Input autoFocus value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={500} /><Button variant="primary" onClick={() => api.patch(`/api/groups/${g.id}`, { description: desc }).then(() => { setEditing(false); refresh(); }).catch(errorToast)}>Save</Button></div>
          ) : <p>{g.description || <span className="muted">No description yet.</span>}</p>}
          <span className="muted small">{g.memberCount} {g.memberCount === 1 ? 'member' : 'members'}</span>
        </div>
        <div className="row">
          {canManage && !editing && <IconButton label="Edit description" onClick={() => { setDesc(g.description); setEditing(true); }}><Pencil size={16} /></IconButton>}
          {canManage && <IconButton label="Delete group" onClick={() => { if (confirm(`Delete ${g.name} and all of its channels?`)) api.del(`/api/groups/${g.id}`).then(() => { qc.invalidateQueries({ queryKey: ['groups', org.id] }); navigate(`/o/${org.slug}/groups`); }).catch(errorToast); }}><Trash2 size={16} /></IconButton>}
          <Button variant={g.isMember ? 'default' : 'primary'} onClick={toggle}>{g.isMember ? 'Leave group' : 'Join group'}</Button>
        </div>
      </div>
      <div className="page-body group-body">
        <section>
          <div className="row-between"><h4 className="section-label">Channels</h4>{g.isMember && <Button size="sm" variant="ghost" onClick={() => set({ modal: { kind: 'create-channel', groupId: g.id } })}><Plus size={14} /> New channel</Button>}</div>
          <ul className="browse-list">
            {channels.map((c) => (
              <li key={c.id} onClick={() => openChannel(c)}>
                <div className="browse-main"><span className="browse-name">{c.isPrivate ? <Lock size={15} /> : <Hash size={15} />}{c.name}</span><span className="muted small">{c.memberIds.length} {c.memberIds.length === 1 ? 'member' : 'members'}{c.topic && ` · ${c.topic}`}</span></div>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h4 className="section-label">Members</h4>
          <ul className="member-table compact">
            {members.map((m) => (
              <li key={m.id} onClick={() => set({ panel: { kind: 'profile', userId: m.id } })}>
                <Avatar user={m} size={28} presence /><span className="list-text"><span className="list-title">{m.displayName}</span><span className="list-sub">@{m.username}</span></span>
                {m.role === 'lead' && <span className="role-pill role-admin">Organizer</span>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
