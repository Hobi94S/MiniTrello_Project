import { parseState } from '../types/state';
import { COLUMNS_KEY } from '../types/board';
import type { LegacyAttachment } from '../types/attachments';
import type { Board, Card, Column } from '../types/cards';

export interface LocalImportProject {
  id: string;
  name: string;
  description: string;
  board: {
    id: string;
    title: string;
    columns: Array<{
      id: string;
      title: string;
      position: number;
      cards: Array<{
        id: string;
        title: string;
        description: string;
        position: number;
      }>;
    }>;
  };
}

export interface LocalImportAttachmentJob {
  cardId: string;
  attachments: LegacyAttachment[];
}

export interface LocalImportSnapshot {
  projects: LocalImportProject[];
  attachmentJobs: LocalImportAttachmentJob[];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readName(value: Record<string, unknown>, fallback: string) {
  for (const key of ['name', 'title', 'nome', 'titulo']) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return fallback;
}

function readLegacyAttachments(value: unknown, cardId: string): LegacyAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Os anexos do cartão "${cardId}" têm formato inválido.`);
  return value.map((item) => {
    const attachment = record(item);
    if (!attachment || typeof attachment.id !== 'string' ||
      typeof attachment.name !== 'string' || typeof attachment.type !== 'string' ||
      typeof attachment.size !== 'number' || typeof attachment.dataUrl !== 'string') {
      throw new Error(`Um anexo do cartão "${cardId}" não contém os dados locais necessários.`);
    }
    return {
      id: attachment.id,
      name: attachment.name,
      type: attachment.type,
      size: attachment.size,
      dataUrl: attachment.dataUrl,
    };
  });
}

function readBoard(value: unknown, key: string): { board: Board; attachmentJobs: LocalImportAttachmentJob[] } | null {
  const board = record(value);
  if (!board || typeof board.projectId !== 'string' || !board.projectId.trim()) return null;
  const attachmentJobs: LocalImportAttachmentJob[] = [];
  const rawColumns = Array.isArray(board.columns) ? board.columns : [];
  const columns: Column[] = rawColumns.map((item, index) => {
    const column = record(item);
    if (!column || typeof column.id !== 'string' || typeof column.title !== 'string') {
      throw new Error(`Uma coluna do quadro "${key}" tem formato inválido.`);
    }
    const columnId = column.id;
    const rawCards = Array.isArray(column.cards) ? column.cards : [];
    const cards: Card[] = rawCards.map((itemCard, cardIndex) => {
      const card = record(itemCard);
      if (!card || typeof card.id !== 'string' || typeof card.title !== 'string') {
        throw new Error(`Um cartão da coluna "${column.id}" tem formato inválido.`);
      }
      const attachments = readLegacyAttachments(card.attachments, card.id);
      if (attachments.length) attachmentJobs.push({ cardId: card.id, attachments });
      return {
        id: card.id,
        title: card.title,
        description: typeof card.description === 'string' ? card.description : '',
        columnId,
        order: Number.isInteger(card.order) && Number(card.order) >= 0 ? Number(card.order) : cardIndex,
        createdAt: typeof card.createdAt === 'string' ? card.createdAt : '',
        updatedAt: typeof card.updatedAt === 'string' ? card.updatedAt : '',
        attachments,
      };
    });
    return {
      id: column.id,
      title: column.title,
      order: Number.isInteger(column.order) && Number(column.order) >= 0 ? Number(column.order) : index,
      cards,
    };
  });
  return {
    board: {
      id: typeof board.id === 'string' && board.id ? board.id : key,
      title: readName(board, `Quadro do projeto ${board.projectId}`),
      projectId: board.projectId,
      columns,
    },
    attachmentJobs,
  };
}

export function buildLocalImportSnapshot(raw: string | null): LocalImportSnapshot {
  if (!raw) return { projects: [], attachmentJobs: [] };
  const state = parseState(raw);
  const data = state.data;
  if (data.projects !== undefined && !Array.isArray(data.projects)) {
    throw new Error('A lista de projetos locais tem formato inválido.');
  }

  const projectNames = new Map<string, string>();
  const projectDescriptions = new Map<string, string>();
  for (const value of Array.isArray(data.projects) ? data.projects : []) {
    const project = record(value);
    if (!project || typeof project.id !== 'string' || !project.id.trim()) {
      throw new Error('Um projeto local não possui um identificador válido.');
    }
    projectNames.set(project.id, readName(project, `Projeto ${project.id}`));
    projectDescriptions.set(project.id, typeof project.description === 'string' ? project.description.slice(0, 300) : '');
  }

  const boardsValue = record(data.boards);
  if (data.boards !== undefined && !boardsValue) {
    throw new Error('Os quadros locais têm formato inválido.');
  }
  const boardsByProject = new Map<string, Board>();
  const attachmentJobs: LocalImportAttachmentJob[] = [];
  for (const [key, value] of Object.entries(boardsValue ?? {})) {
    const result = readBoard(value, key);
    if (!result) continue;
    const { board } = result;
    if (boardsByProject.has(board.projectId)) {
      throw new Error(`Há mais de um quadro local para o projeto "${board.projectId}", e não é possível mesclá-los automaticamente.`);
    }
    attachmentJobs.push(...result.attachmentJobs);
    boardsByProject.set(board.projectId, board);
    if (!projectNames.has(board.projectId)) projectNames.set(board.projectId, readName(record(value) ?? {}, `Projeto ${board.projectId}`));
  }

  const rawLegacyColumns = data[COLUMNS_KEY];
  if (rawLegacyColumns !== undefined && !Array.isArray(rawLegacyColumns)) {
    throw new Error('As colunas locais têm formato inválido.');
  }
  const legacyColumns = (Array.isArray(rawLegacyColumns) ? rawLegacyColumns : []).map((value) => {
    const column = record(value);
    if (!column || typeof column.id !== 'string' || typeof column.projectId !== 'string' ||
      typeof column.title !== 'string') {
      throw new Error('Uma coluna local não possui os campos necessários para importação.');
    }
    return { id: column.id, projectId: column.projectId, title: column.title };
  });
  for (const column of legacyColumns) {
    if (!projectNames.has(column.projectId)) projectNames.set(column.projectId, `Projeto ${column.projectId}`);
    const board = boardsByProject.get(column.projectId) ?? {
      id: `board-${column.projectId}`,
      title: projectNames.get(column.projectId) ?? `Quadro do projeto ${column.projectId}`,
      projectId: column.projectId,
      columns: [],
    };
    if (!board.columns.some((existing) => existing.id === column.id)) {
      board.columns.push({ id: column.id, title: column.title, order: board.columns.length, cards: [] });
    }
    boardsByProject.set(column.projectId, board);
  }

  const projects = [...projectNames.entries()].map(([id, name]) => {
    const board = boardsByProject.get(id) ?? {
      id: `board-${id}`,
      title: name,
      projectId: id,
      columns: [],
    };
    const orderedColumns = [...board.columns].sort((a, b) => a.order - b.order);
    return {
      id,
      name,
      description: projectDescriptions.get(id) ?? '',
      board: {
        id: board.id,
        title: board.title,
        columns: orderedColumns.map((column, position) => ({
          id: column.id,
          title: column.title,
          position,
          cards: [...column.cards].sort((a, b) => a.order - b.order).map((card, cardPosition) => ({
            id: card.id,
            title: card.title,
            description: card.description,
            position: cardPosition,
          })),
        })),
      },
    };
  });

  return { projects, attachmentJobs };
}
