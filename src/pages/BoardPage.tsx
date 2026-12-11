import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, horizontalListSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { SealedLiveQuery } from '@neon/realtime/client';
import { useLiveQuery } from '@neon/realtime-react';
import { useCards } from '../contexts/CardContext';
import { useCardDetails } from '../contexts/CardDetailsContext';
import { ProjectMembersProvider } from '../contexts/ProjectMembersContext';
import { ColumnCards } from '../components/cards/ColumnCards';
import { CardForm } from '../components/cards/CardForm';
import { CardDetailsModal } from '../components/details/CardDetailsModal';
import { apiRequest } from '../lib/api';
import { realtimeClient } from '../lib/backend';
import type { Board, Column } from '../types/cards';

function ColumnCard({ column }: { column: Column }) {
  const { addCard, renameColumn, removeColumn } = useCards();
  const [addingCard, setAddingCard] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(column.title);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: column.id });

  async function saveName(event: FormEvent) {
    event.preventDefault();
    const title = draft.trim();
    if (title && await renameColumn(column.id, title)) setEditing(false);
  }

  async function deleteColumn() {
    if (!window.confirm(`Remover a coluna "${column.title}" e todos os cartões e anexos dela?`)) return;
    await removeColumn(column.id, column.cards.map((card) => card.id));
  }

  return (
    <section
      ref={setNodeRef}
      className={`column ${isDragging ? 'is-dragging' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      aria-label={`Coluna ${column.title}`}
    >
      <header className="column-header">
        <button className="drag-handle" aria-label={`Arrastar coluna ${column.title}`} {...attributes} {...listeners}>⠿</button>
        {editing ? (
          <form className="column-edit" onSubmit={(event) => void saveName(event)}>
            <input autoFocus value={draft} maxLength={100} aria-label="Novo nome da coluna"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') setEditing(false); }} />
            <button type="submit" className="sr-only">Salvar nome</button>
          </form>
        ) : <h2 className="column-title">{column.title}</h2>}
        <div className="column-actions">
          <button onClick={() => { setDraft(column.title); setEditing(true); }} aria-label={`Renomear coluna ${column.title}`}>✎</button>
          <button onClick={() => void deleteColumn()} aria-label={`Remover coluna ${column.title}`}>✕</button>
        </div>
      </header>
      <div className="column-body">
        <ColumnCards columnId={column.id} cards={column.cards} />
        {addingCard ? (
          <CardForm onSave={(title, description) => {
            void addCard(column.id, title, description).then((success) => {
              if (success) setAddingCard(false);
            });
          }} onCancel={() => setAddingCard(false)} />
        ) : <button className="card-form-add-button" onClick={() => setAddingCard(true)}>+ Adicionar cartão</button>}
      </div>
    </section>
  );
}

function LiveBoard({ projectId, boardId, query }: { projectId: string; boardId: string; query: SealedLiveQuery<Board> }) {
  const { data, status, error } = useLiveQuery(query, {
    refreshQuery: () => apiRequest<SealedLiveQuery<Board>>(`/boards/${encodeURIComponent(boardId)}/live-query`, { method: 'POST' }),
  });
  const { addColumn, reorderColumns } = useCards();
  const [newTitle, setNewTitle] = useState('');
  const [mutationError, setMutationError] = useState<string | null>(null);
  const board = data?.[0];
  const columns = board ? [...board.columns].sort((a, b) => a.order - b.order) : [];
  const { openCard } = useCardDetails();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedCardId = searchParams.get('cartao');

  // Links da visão geral abrem o quadro já com o cartão em destaque (?cartao=<id>).
  useEffect(() => {
    if (!requestedCardId || !board) return;
    if (board.columns.some((column) => column.cards.some((card) => card.id === requestedCardId))) openCard(requestedCardId);
    setSearchParams((params) => {
      params.delete('cartao');
      return params;
    }, { replace: true });
  }, [requestedCardId, board, openCard, setSearchParams]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function onAddColumn(event: FormEvent) {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    if (await addColumn(projectId, title)) setNewTitle('');
  }

  async function onDragEnd({ active, over }: DragEndEvent) {
    if (!board || !over || active.id === over.id) return;
    const from = columns.findIndex((column) => column.id === String(active.id));
    const to = columns.findIndex((column) => column.id === String(over.id));
    if (from < 0 || to < 0) return;
    const reordered = arrayMove(columns, from, to);
    const success = await reorderColumns(projectId, reordered.map((column) => column.id));
    setMutationError(success ? null : 'Não foi possível salvar a nova ordem das colunas.');
  }

  if (error) return <p className="notice" role="alert">A sincronização ao vivo parou: {error.message}</p>;
  if (!data) return <p role="status">Carregando quadro…</p>;
  if (!board) return <p className="notice" role="alert">Este quadro foi removido ou seu acesso foi revogado.</p>;

  return (
    <div className="board-page">
      <header className="board-heading">
        <Link className="text-link" to="/projetos"><span aria-hidden="true">←</span> Projetos</Link>
        <h1>{board.title}</h1>
      </header>
      {status !== 'live' && <p className="sync-status" role="status">Conectando ou atualizando a sincronização…</p>}
      {mutationError && <p className="notice" role="alert">{mutationError}</p>}
      <form className="add-column" onSubmit={(event) => void onAddColumn(event)}>
        <input value={newTitle} maxLength={100} placeholder="Nome da nova coluna" aria-label="Nome da nova coluna"
          onChange={(event) => setNewTitle(event.target.value)} />
        <button type="submit" disabled={!newTitle.trim()}>+ Adicionar coluna</button>
      </form>
      {columns.length === 0 ? <div className="board-empty"><p>Este quadro ainda não tem colunas.</p></div> : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(event) => void onDragEnd(event)}>
          <SortableContext items={columns.map((column) => column.id)} strategy={horizontalListSortingStrategy}>
            <div className="board">{columns.map((column) => <ColumnCard key={column.id} column={column} />)}</div>
          </SortableContext>
        </DndContext>
      )}
      <CardDetailsModal board={board} />
      <span className="sr-only">Estado da sincronização: {status}</span>
    </div>
  );
}

export function BoardPage() {
  const { projectId = '' } = useParams();
  const [liveBoard, setLiveBoard] = useState<{ boardId: string; query: SealedLiveQuery<Board> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadQuery = useCallback(async () => {
    const { board } = await apiRequest<{ board: Board }>(`/projects/${encodeURIComponent(projectId)}/board`);
    const query = await apiRequest<SealedLiveQuery<Board>>(`/boards/${encodeURIComponent(board.id)}/live-query`, { method: 'POST' });
    return { boardId: board.id, query };
  }, [projectId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setLiveBoard(null);
    loadQuery()
      .then((result) => { if (active) setLiveBoard(result); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível abrir o quadro.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loadQuery]);

  if (!realtimeClient) return <div className="board-page"><p className="notice" role="alert">Configure VITE_NEON_REALTIME_URL para ativar a sincronização ao vivo.</p><Link className="text-link" to="/projetos">Voltar aos projetos</Link></div>;
  if (loading) return <div className="board-page"><p role="status">Carregando quadro…</p></div>;
  if (error) return <div className="board-page"><p className="notice" role="alert">{error}</p><Link className="text-link" to="/projetos">Voltar aos projetos</Link></div>;
  if (!liveBoard) return <div className="board-page"><p className="notice" role="alert">A API não retornou uma consulta para o quadro.</p></div>;
  return (
    <ProjectMembersProvider projectId={projectId}>
      <LiveBoard projectId={projectId} boardId={liveBoard.boardId} query={liveBoard.query} />
    </ProjectMembersProvider>
  );
}
