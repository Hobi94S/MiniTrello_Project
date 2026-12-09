import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { CardDetailsProvider, useCardDetails } from './CardDetailsContext';
import { appReducer, initialState } from '../types/state';
import type { AppAction, AppState } from '../types/state';
import type { AuthUser } from './AuthContext';

let state: AppState;
let authUser: AuthUser | null;
vi.mock('./AppContext', () => ({
  useApp: () => ({ state, dispatch: (action: AppAction) => { state = appReducer(state, action); } }),
}));
vi.mock('./AuthContext', () => ({ useAuth: () => ({ user: authUser }) }));

function readDetails() {
  let value!: ReturnType<typeof useCardDetails>;
  function Probe() { value = useCardDetails(); return null; }
  renderToString(<CardDetailsProvider><Probe /></CardDetailsProvider>);
  return value;
}

beforeEach(() => {
  state = initialState;
  authUser = { id: 'u1', name: 'Pedro', email: 'pedro@example.com' };
});

describe('card details, comments and audit trail', () => {
  it('records card lifecycle actions against the authenticated user', () => {
    const details = readDetails();
    details.logActivity('c1', 'created', 'Cartão criado');
    readDetails().logActivity('c1', 'updated', 'Cartão atualizado');
    const log = readDetails().activitiesOf('c1');
    expect(log.map((activity) => activity.message)).toEqual(['Cartão atualizado', 'Cartão criado']);
    expect(log.every((activity) => activity.actorId === 'u1' && activity.actorName === 'Pedro')).toBe(true);
  });

  it('binds comments to their author and removes card history when requested', () => {
    const details = readDetails();
    details.addComment('c1', 'Primeiro comentário');
    readDetails().addComment('c1', '   ');
    const [comment] = readDetails().commentsOf('c1');
    expect(readDetails().commentsOf('c1')).toHaveLength(1);
    expect(comment).toMatchObject({ authorId: 'u1', authorName: 'Pedro', text: 'Primeiro comentário' });

    readDetails().updateComment(comment.id, 'Editado');
    expect(readDetails().commentsOf('c1')[0].text).toBe('Editado');
    readDetails().clearCardHistory('c1');
    expect(readDetails().commentsOf('c1')).toEqual([]);
    expect(readDetails().activitiesOf('c1')).toEqual([]);
  });

  it('uses the local fallback identity when there is no authenticated user', () => {
    authUser = null;
    expect(readDetails().currentUser).toEqual({ id: 'anonimo', name: 'Usuário local' });
  });

  it('keeps authorship and prevents another account editing or deleting a comment', () => {
    readDetails().addComment('c1', 'Original');
    const comment = readDetails().commentsOf('c1')[0];
    authUser = { id: 'u2', name: 'Outro', email: 'outro@example.com' };
    readDetails().updateComment(comment.id, 'Alterado');
    readDetails().deleteComment(comment.id);
    readDetails().addComment('c1', 'Novo');
    expect(readDetails().commentsOf('c1')).toEqual([
      expect.objectContaining({ authorId: 'u1', text: 'Original' }),
      expect.objectContaining({ authorId: 'u2', text: 'Novo' }),
    ]);
  });
});
