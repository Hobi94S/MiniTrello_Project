import { useEffect, useId, useState } from 'react';
import { useCards } from '../../contexts/CardContext';
import { useProjectMembersContext } from '../../contexts/ProjectMembersContext';
import { memberLabel } from '../../lib/members';
import type { Card } from '../../types/cards';

export function AssigneePicker({ card }: { card: Card }) {
  const { assignCard, error: cardsError } = useCards();
  const { members, loading, error, currentUserId, memberById } = useProjectMembersContext();
  const selectId = useId();
  const current = card.assigneeId ?? null;
  // Mantém a escolha visível até a sincronização ao vivo trazer o valor salvo.
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => { setPending(undefined); }, [current]);

  const value = pending !== undefined ? pending : current;
  const unknownValue = value !== null && !memberById(value);
  const canAssignMe = currentUserId !== null && value !== currentUserId && Boolean(memberById(currentUserId));

  async function assign(nextId: string | null) {
    if (nextId === value) return;
    const member = memberById(nextId);
    setPending(nextId);
    setSaving(true);
    setFailed(false);
    const success = await assignCard(card.id, nextId === null ? null : { id: nextId, label: member ? memberLabel(member) : 'Membro do projeto' });
    setSaving(false);
    if (!success) {
      setPending(undefined);
      setFailed(true);
    }
  }

  return (
    <section className="details-assignee">
      <label className="form-label" htmlFor={selectId}>Responsável</label>
      <div className="assignee-controls">
        <select id={selectId} className="form-input" value={value ?? ''} disabled={saving || loading}
          onChange={(event) => void assign(event.target.value || null)}>
          <option value="">Sem responsável</option>
          {unknownValue && <option value={value}>Membro do projeto</option>}
          {members.map((member) => (
            <option key={member.user_id} value={member.user_id}>
              {memberLabel(member)}{member.user_id === currentUserId ? ' (você)' : ''}
            </option>
          ))}
        </select>
        {canAssignMe && (
          <button type="button" className="assign-me-button" disabled={saving}
            onClick={() => void assign(currentUserId)}>Atribuir a mim</button>
        )}
      </div>
      {error && <p className="attachment-error" role="alert">{error}</p>}
      {failed && cardsError && <p className="attachment-error" role="alert">{cardsError}</p>}
    </section>
  );
}
