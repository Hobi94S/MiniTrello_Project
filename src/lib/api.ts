import { getAuthToken, apiBaseUrl } from './backend';

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!apiBaseUrl) throw new Error('Configure VITE_NEON_API_URL para conectar à API.');

  const token = await getAuthToken();
  if (!token) throw new Error('Sua sessão expirou. Entre novamente.');

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}/api/v1${path}`, { ...init, headers });
  } catch {
    throw new Error('Não foi possível conectar à API do Mini Trello.');
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // Erros da própria API vêm em JSON; um 404 sem corpo JSON significa que a rota não existe
    // na Function publicada (normalmente uma versão anterior ao frontend).
    const message = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : response.status === 404
        ? `Esta função ainda não existe na API publicada (${init.method ?? 'GET'} /api/v1${path}). Publique a versão mais recente da API.`
        : `A API respondeu com status ${response.status}.`;
    throw new ApiError(message, response.status);
  }
  if (body === null) throw new Error('A API retornou uma resposta vazia ou inválida.');
  return body as T;
}
