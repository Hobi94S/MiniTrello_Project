import { useProjectMembersContext } from '../../contexts/ProjectMembersContext';
import { memberInitials, memberLabel } from '../../lib/members';

export function AssigneeBadge({ assigneeId }: { assigneeId?: string | null }) {
  const { memberById, currentUserId, loading } = useProjectMembersContext();
  if (!assigneeId) return null;

  const member = memberById(assigneeId);
  const label = member ? memberLabel(member) : loading ? 'Carregando…' : 'Membro do projeto';
  const isMe = assigneeId === currentUserId;

  return (
    <p className={`assignee-badge${isMe ? ' is-me' : ''}`} title={`Responsável: ${label}`}>
      <span className="assignee-avatar" aria-hidden="true">{memberInitials(label)}</span>
      <span><span className="sr-only">Responsável: </span>{isMe ? 'Você' : label}</span>
    </p>
  );
}
