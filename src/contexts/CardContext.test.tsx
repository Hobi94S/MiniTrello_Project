import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { AppProvider } from './AppContext';
import { CardDetailsProvider } from './CardDetailsContext';
import { CardProvider, useCards } from './CardContext';
import { apiRequest } from '../lib/api';

vi.mock('../lib/api', () => ({ apiRequest: vi.fn() }));
vi.mock('./AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-1', name: 'Test', email: 'test@example.com' } }),
}));

function readCards() {
  let value!: ReturnType<typeof useCards>;
  function Probe() { value = useCards(); return null; }
  renderToString(
    <AppProvider>
      <CardDetailsProvider>
        <CardProvider><Probe /></CardProvider>
      </CardDetailsProvider>
    </AppProvider>,
  );
  return value;
}

beforeEach(() => {
  vi.mocked(apiRequest).mockReset();
  vi.mocked(apiRequest).mockResolvedValue({ id: 'card-1' });
});

describe('card API mutations', () => {
  it('sends project-scoped column creation and ordering requests', async () => {
    const cards = readCards();
    expect(await cards.addColumn('project/one', 'Review')).toBe(true);
    expect(apiRequest).toHaveBeenLastCalledWith('/projects/project%2Fone/columns', {
      method: 'POST',
      body: JSON.stringify({ title: 'Review' }),
    });

    await cards.reorderColumns('project/one', ['column-a', 'column-b']);
    expect(apiRequest).toHaveBeenLastCalledWith('/projects/project%2Fone/columns/order', {
      method: 'PUT',
      body: JSON.stringify({ columnIds: ['column-a', 'column-b'] }),
    });
  });

  it('logs created cards only after the API confirms creation', async () => {
    const cards = readCards();
    expect(await cards.addCard('column-a', 'Task', 'Details')).toBe(true);
    expect(apiRequest).toHaveBeenCalledWith('/columns/column-a/cards', {
      method: 'POST',
      body: JSON.stringify({ title: 'Task', description: 'Details' }),
    });
  });

  it('sends the assignee when a card is created for a member', async () => {
    const cards = readCards();
    expect(await cards.addCard('column-a', 'Task', '', 'user-2')).toBe(true);
    expect(apiRequest).toHaveBeenLastCalledWith('/columns/column-a/cards', {
      method: 'POST',
      body: JSON.stringify({ title: 'Task', description: '', assigneeId: 'user-2' }),
    });
  });

  it('assigns and unassigns cards through the assignee endpoint', async () => {
    const cards = readCards();
    expect(await cards.assignCard('card/1', { id: 'user-2', label: 'Ana' })).toBe(true);
    expect(apiRequest).toHaveBeenLastCalledWith('/cards/card%2F1/assignee', {
      method: 'PUT',
      body: JSON.stringify({ assigneeId: 'user-2' }),
    });

    expect(await cards.assignCard('card/1', null)).toBe(true);
    expect(apiRequest).toHaveBeenLastCalledWith('/cards/card%2F1/assignee', {
      method: 'PUT',
      body: JSON.stringify({ assigneeId: null }),
    });
  });

  it('reports failed writes instead of treating them as successful', async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(new Error('offline'));
    expect(await readCards().addCard('column-a', 'Task', 'Details')).toBe(false);
  });
});
