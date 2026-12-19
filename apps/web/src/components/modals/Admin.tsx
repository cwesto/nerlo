import { useQuery } from '@tanstack/react-query';
import { BRAND } from '@hearth/shared';
import { api } from '../../lib/api';
import { useStore, errorToast } from '../../lib/store';
import { fileSize, relative } from '../../lib/time';
import { Avatar, Button, Modal, Spinner } from '../ui';
import { CopyRow } from './OrgSettings';
import { useState } from 'react';

export function AdminModal({ onClose }: { onClose: () => void }) {
  const me = useStore((s) => s.me!);
  const { data: users, refetch } = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api.get<any[]>('/api/admin/users') });
  const { data: stats } = useQuery({ queryKey: ['admin', 'stats'], queryFn: () => api.get('/api/admin/stats') });
  const [temp, setTemp] = useState<{ name: string; password: string } | null>(null);
  const act = (fn: () => Promise<unknown>) => fn().then(() => refetch()).catch(errorToast);
  return (
    <Modal title={`${BRAND.name} server`} onClose={onClose} width={760}>
      {stats && (
        <div className="stat-row">
          <div><strong>{stats.users}</strong><span>accounts</span></div>
          <div><strong>{stats.orgs}</strong><span>organizations</span></div>
          <div><strong>{stats.messages.toLocaleString()}</strong><span>messages</span></div>
          <div><strong>{fileSize(stats.files.bytes)}</strong><span>in {stats.files.n} files</span></div>
        </div>
      )}
      {temp && (
        <div className="callout stack-sm">
          <p>Temporary password for <strong>{temp.name}</strong>. Share it privately; they can change it under Preferences → Account.</p>
          <CopyRow label="Password" value={temp.password} />
        </div>
      )}
      <h4 className="section-label">Accounts</h4>
      {!users ? <div className="center"><Spinner /></div> : (
        <ul className="member-table">
          {users.map((u) => (
            <li key={u.id} className={u.disabled ? 'disabled' : ''}>
              <Avatar user={u} size={32} />
              <span className="list-text">
                <span className="list-title">{u.displayName}{u.isAdmin && <span className="role-pill role-owner">Server admin</span>}{u.disabled && <span className="role-pill">Disabled</span>}</span>
                <span className="list-sub">@{u.username}{u.email ? ` · ${u.email}` : ''} · {u.orgCount} orgs · {u.lastSeen ? `seen ${relative(u.lastSeen)}` : 'never signed in'}</span>
              </span>
              {u.id !== me.id && (
                <span className="row">
                  <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Reset ${u.displayName}'s password? They'll be signed out everywhere.`)) api.post(`/api/admin/users/${u.id}/reset-password`).then((r) => setTemp({ name: u.displayName, password: r.password })).catch(errorToast); }}>Reset password</Button>
                  <Button size="sm" variant="ghost" onClick={() => act(() => api.patch(`/api/admin/users/${u.id}`, { isAdmin: !u.isAdmin }))}>{u.isAdmin ? 'Remove admin' : 'Make admin'}</Button>
                  <Button size="sm" variant={u.disabled ? 'default' : 'danger'} onClick={() => act(() => api.patch(`/api/admin/users/${u.id}`, { disabled: !u.disabled }))}>{u.disabled ? 'Enable' : 'Disable'}</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
