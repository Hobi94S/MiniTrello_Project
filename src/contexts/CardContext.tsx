import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { apiRequest } from '../lib/api';
import { useCardDetails } from './CardDetailsContext';

interface CardContextValue {
  error: string | null;
  clearError: () => void;
  addColumn: (projectId: string, title: string) => Promise<boolean>;
  reorderColumns: (projectId: string, columnIds: string[]) => Promise<boolean>;
  renameColumn: (columnId: string, title: string) => Promise<boolean>;
  removeColumn: (columnId: string, cardIds: string[]) => Promise<boolean>;
  addCard: (columnId: string, title: string, description: string, assigneeId?: string | null) => Promise<boolean>;
  updateCard: (cardId: string, updates: { title: string; description: string }) => Promise<boolean>;
  assignCard: (cardId: string, assignee: { id: string; label: string } | null) => Promise<boolean>;
  deleteCard: (cardId: string) => Promise<boolean>;
  moveCard: (cardId: string, targetColumnId: string, targetOrder: number) => Promise<boolean>;
  reorderCardsInColumn: (columnId: string, cardIds: string[]) => Promise<boolean>;
}

const CardContext = createContext<CardContextValue | null>(null);

export function CardProvider({ children }: { children: ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const { logActivity, clearCardHistory, clearCardHistories } = useCardDetails();

  const perform = useCallback(async <T,>(
    path: string,
    init: RequestInit,
    onSuccess?: (result: T) => void,
  ) => {
    try {
      const result = await apiRequest<T>(path, init);
      setError(null);
      onSuccess?.(result);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar a alteração.');
      return false;
    }
  }, []);

  const addColumn = useCallback(
    (projectId: string, title: string) => perform(`/projects/${encodeURIComponent(projectId)}/columns`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
    [perform],
  );
  const renameColumn = useCallback(
    (columnId: string, title: string) => perform(`/columns/${encodeURIComponent(columnId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
    [perform],
  );
  const reorderColumns = useCallback(
    (projectId: string, columnIds: string[]) => perform(`/projects/${encodeURIComponent(projectId)}/columns/order`, {
      method: 'PUT',
      body: JSON.stringify({ columnIds }),
    }),
    [perform],
  );
  const removeColumn = useCallback(
    (columnId: string, cardIds: string[]) => perform(
      `/columns/${encodeURIComponent(columnId)}`,
      { method: 'DELETE' },
      () => clearCardHistories(cardIds),
    ),
    [perform, clearCardHistories],
  );
  const addCard = useCallback(
    (columnId: string, title: string, description: string, assigneeId?: string | null) => perform<{ id: string }>(
      `/columns/${encodeURIComponent(columnId)}/cards`,
      { method: 'POST', body: JSON.stringify(assigneeId ? { title, description, assigneeId } : { title, description }) },
      ({ id }) => logActivity(id, 'created', 'Cartão criado'),
    ),
    [perform, logActivity],
  );
  const assignCard = useCallback(
    (cardId: string, assignee: { id: string; label: string } | null) => perform(
      `/cards/${encodeURIComponent(cardId)}/assignee`,
      { method: 'PUT', body: JSON.stringify({ assigneeId: assignee?.id ?? null }) },
      () => logActivity(cardId, 'assigned', assignee ? `Responsável: ${assignee.label}` : 'Responsável removido'),
    ),
    [perform, logActivity],
  );
  const updateCard = useCallback(
    (cardId: string, updates: { title: string; description: string }) => perform(
      `/cards/${encodeURIComponent(cardId)}`,
      { method: 'PATCH', body: JSON.stringify(updates) },
      () => logActivity(cardId, 'updated', 'Cartão atualizado'),
    ),
    [perform, logActivity],
  );
  const deleteCard = useCallback(
    (cardId: string) => perform(
      `/cards/${encodeURIComponent(cardId)}`,
      { method: 'DELETE' },
      () => clearCardHistory(cardId),
    ),
    [perform, clearCardHistory],
  );
  const moveCard = useCallback(
    (cardId: string, targetColumnId: string, targetOrder: number) => perform(
      `/cards/${encodeURIComponent(cardId)}/move`,
      { method: 'POST', body: JSON.stringify({ columnId: targetColumnId, position: targetOrder }) },
      () => logActivity(cardId, 'moved', 'Cartão movido'),
    ),
    [perform, logActivity],
  );
  const reorderCardsInColumn = useCallback(
    (columnId: string, cardIds: string[]) => perform(`/columns/${encodeURIComponent(columnId)}/cards/order`, {
      method: 'PUT',
      body: JSON.stringify({ cardIds }),
    }),
    [perform],
  );
  const clearError = useCallback(() => setError(null), []);

  const value = useMemo(() => ({
    error,
    clearError,
    addColumn,
    reorderColumns,
    renameColumn,
    removeColumn,
    addCard,
    updateCard,
    assignCard,
    deleteCard,
    moveCard,
    reorderCardsInColumn,
  }), [
    error, clearError, addColumn, reorderColumns, renameColumn, removeColumn, addCard,
    updateCard, assignCard, deleteCard, moveCard, reorderCardsInColumn,
  ]);

  return <CardContext.Provider value={value}>{children}</CardContext.Provider>;
}

export function useCards() {
  const context = useContext(CardContext);
  if (!context) throw new Error('useCards deve ser usado dentro de CardProvider.');
  return context;
}
