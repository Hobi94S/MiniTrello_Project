import { describe, expect, it } from 'vitest';
import { buildLocalImportSnapshot } from './legacyImport';

describe('local data import snapshot', () => {
  it('combines legacy columns with persisted boards and retains attachment upload data', () => {
    const snapshot = buildLocalImportSnapshot(JSON.stringify({
      version: 1,
      data: {
        projects: [{ id: 'p1', title: 'Projeto local', description: 'Resumo local' }],
        columns: [{ id: 'todo', projectId: 'p1', title: 'A fazer' }, { id: 'review', projectId: 'p1', title: 'Revisão' }],
        boards: {
          'board-p1': {
            id: 'board-p1',
            projectId: 'p1',
            title: 'Quadro',
            columns: [{
              id: 'todo',
              title: 'A fazer',
              order: 0,
              cards: [{
                id: 'card-1',
                title: 'Tarefa',
                description: 'Detalhes',
                order: 0,
                attachments: [{
                  id: 'attachment-1',
                  name: 'notas.txt',
                  type: 'text/plain',
                  size: 4,
                  dataUrl: 'data:text/plain;base64,dGVzdA==',
                }],
              }],
            }],
          },
        },
      },
    }));

    expect(snapshot.projects).toEqual([{
      id: 'p1',
      name: 'Projeto local',
      description: 'Resumo local',
      board: {
        id: 'board-p1',
        title: 'Quadro',
        columns: [
          { id: 'todo', title: 'A fazer', position: 0, cards: [{ id: 'card-1', title: 'Tarefa', description: 'Detalhes', position: 0 }] },
          { id: 'review', title: 'Revisão', position: 1, cards: [] },
        ],
      },
    }]);
    expect(snapshot.attachmentJobs).toEqual([{
      cardId: 'card-1',
      attachments: [{
        id: 'attachment-1',
        name: 'notas.txt',
        type: 'text/plain',
        size: 4,
        dataUrl: 'data:text/plain;base64,dGVzdA==',
      }],
    }]);
  });

  it('does not silently import malformed local project data', () => {
    const raw = JSON.stringify({ version: 1, data: { projects: [{ name: 'Sem ID' }] } });
    expect(() => buildLocalImportSnapshot(raw)).toThrow('identificador válido');
  });
});
