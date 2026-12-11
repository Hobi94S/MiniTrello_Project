import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useProjectMembers } from '../lib/members';
import type { ProjectMember } from '../lib/members';
import { useAuth } from './AuthContext';

interface ProjectMembersValue {
  members: ProjectMember[];
  loading: boolean;
  error: string | null;
  currentUserId: string | null;
  memberById: (userId: string | null | undefined) => ProjectMember | undefined;
}

// Fora de um quadro não há membros carregados; os componentes apenas deixam de mostrar nomes.
const EMPTY_VALUE: ProjectMembersValue = {
  members: [],
  loading: false,
  error: null,
  currentUserId: null,
  memberById: () => undefined,
};

const ProjectMembersContext = createContext<ProjectMembersValue>(EMPTY_VALUE);

export function ProjectMembersProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const { user } = useAuth();
  const { members, loading, error } = useProjectMembers(projectId);
  const currentUserId = user?.id ?? null;

  const value = useMemo<ProjectMembersValue>(() => {
    const byId = new Map(members.map((member) => [member.user_id, member]));
    return {
      members,
      loading,
      error,
      currentUserId,
      memberById: (userId) => (userId ? byId.get(userId) : undefined),
    };
  }, [members, loading, error, currentUserId]);

  return <ProjectMembersContext.Provider value={value}>{children}</ProjectMembersContext.Provider>;
}

export function useProjectMembersContext() {
  return useContext(ProjectMembersContext);
}
