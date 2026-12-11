import { useEffect, useState } from 'react';
import { apiRequest } from './api';

export interface ProjectMember {
  user_id: string;
  name: string | null;
  email: string | null;
  role: 'owner' | 'member';
}

export async function fetchProjectMembers(projectId: string) {
  const { members } = await apiRequest<{ members: ProjectMember[] }>(`/projects/${encodeURIComponent(projectId)}/members`);
  return members;
}

export function memberLabel(member: Pick<ProjectMember, 'name' | 'email'>) {
  return member.name?.trim() || member.email || 'Membro do projeto';
}

export function memberInitials(label: string) {
  const parts = label.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const initials = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2);
  return initials.toUpperCase();
}

export function useProjectMembers(projectId: string) {
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetchProjectMembers(projectId)
      .then((result) => { if (active) setMembers(result); })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível carregar os membros do projeto.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId]);

  return { members, loading, error };
}
