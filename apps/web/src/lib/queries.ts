import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { Group, ID, SavedItem, ScheduledMessage } from '@hearth/shared';
import { api } from './api';

export const useGroups = (orgId: ID | null) =>
  useQuery({ queryKey: ['groups', orgId], queryFn: () => api.get<Group[]>(`/api/orgs/${orgId}/groups`), enabled: !!orgId });

export const useSaved = () => useQuery({ queryKey: ['saved'], queryFn: () => api.get<SavedItem[]>('/api/me/saved') });
export const useScheduled = () => useQuery({ queryKey: ['scheduled'], queryFn: () => api.get<ScheduledMessage[]>('/api/me/scheduled') });

const EMPTY = new Set<ID>();
/** Ids of messages I've saved, for the "Saved" tag and menu label. */
export function useSavedIds(): Set<ID> {
  const { data } = useSaved();
  return useMemo(() => (data ? new Set(data.map((i) => i.message.id)) : EMPTY), [data]);
}
