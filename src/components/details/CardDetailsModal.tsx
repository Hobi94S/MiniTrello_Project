import { useEffect, useMemo, useRef, useState } from 'react';
import { useCards } from '../../contexts/CardContext';
import { useCardDetails } from '../../contexts/CardDetailsContext';
import { formatDateTime } from '../../types/details';
import type { Board, Card, Column } from '../../types/cards';
import { CardAttachments } from '../cards/CardAttachments';
import { CardForm } from '../cards/CardForm';
import { CommentSection } from './CommentSection';
import { ActivityLog } from './ActivityLog';
import { AssigneePicker } from './AssigneePicker';

function findCard(board: Board, cardId: string): { card: Card; column: Column } | null {
  for (const column of board.columns) {
    const card = column.cards.find((item) => item.id === cardId);
    if (card) return { card, column };
  }
  return null;
}

export function CardDetailsModal({ board }: { board: Board }) {
  const { updateCard, deleteCard } = useCards();
  const { openCardId, closeCard } = useCardDetails();
  const [editing, setEditing] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  const found = useMemo(() => (openCardId ? findCard(board, openCardId) : null), [board, openCardId]);

  useEffect(() => {
    if (!openCardId) return;
    setEditing(false);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') closeCard();
      if (event.key === 'Tab') {
        const elements = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input, textarea, select, [tabindex="0"]');
        if (!elements?.length) { event.preventDefault(); return; }
        const first = elements[0];
        const last = elements[elements.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) { event.preventDefault(); first.focus(); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [openCardId, closeCard]);

  // O cartão pode ter sido removido em outra ação (ex.: coluna excluída).
  useEffect(() => {
    if (openCardId && !found) closeCard();
  }, [openCardId, found, closeCard]);

  if (!openCardId || !found) return null;
  const { card, column } = found;

  async function handleSave(title: string, description: string) {
    if (await updateCard(card.id, { title, description })) setEditing(false);
  }

  async function handleDelete() {
    if (window.confirm('Excluir este cartão?')) await deleteCard(card.id);
  }

  return (
    <div className="details-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeCard(); }}>
      <div
        ref={panel}
        className="details-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="details-title"
        tabIndex={-1}
      >
        <header className="details-header">
          <div className="details-heading">
            <p className="eyebrow details-eyebrow">Na coluna {column.title}</p>
            <h2 id="details-title" className="details-title">{editing ? 'Editar cartão' : card.title}</h2>
            {editing ? (
              <CardForm card={card} onSave={handleSave} onCancel={() => setEditing(false)} />
            ) : (
              <>
                <p className="details-description">{card.description || 'Sem descrição.'}</p>
              </>
            )}
          </div>
          <div className="details-actions">
            {!editing && <button onClick={() => setEditing(true)} aria-label="Editar cartão">✎</button>}
            <button onClick={() => void handleDelete()} aria-label="Excluir cartão">🗑</button>
            <button onClick={closeCard} aria-label="Fechar detalhes">✕</button>
          </div>
        </header>
        <p className="details-dates">
          Criado em {formatDateTime(card.createdAt)} · Atualizado em {formatDateTime(card.updatedAt)}
        </p>
        <AssigneePicker key={card.id} card={card} />
        <div className="details-body">
          <CardAttachments key={card.id} card={card} />
          <CommentSection cardId={card.id} />
          <ActivityLog cardId={card.id} />
        </div>
      </div>
    </div>
  );
}
