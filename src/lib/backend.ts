import { createInternalNeonAuth } from '@neon/auth';
import { createRealtimeClient } from '@neon/realtime/client';
import { BetterAuthReactAdapter } from '@neon/auth/react/adapters';

const authUrl = import.meta.env.VITE_NEON_AUTH_URL?.trim();
const realtimeUrl = import.meta.env.VITE_NEON_REALTIME_URL?.trim();
const apiUrl = import.meta.env.VITE_NEON_API_URL?.trim();

const neonAuth = authUrl
  ? createInternalNeonAuth(authUrl, { adapter: BetterAuthReactAdapter() })
  : null;

export const authClient = neonAuth?.adapter ?? null;
export const getAuthToken = () => neonAuth?.getJWTToken() ?? Promise.resolve(null);

export const realtimeClient = realtimeUrl
  ? createRealtimeClient({ url: realtimeUrl })
  : null;

export const apiBaseUrl = apiUrl?.replace(/\/+$/, '') ?? '';

export const missingBackendVariables = [
  !authUrl && 'VITE_NEON_AUTH_URL',
  !realtimeUrl && 'VITE_NEON_REALTIME_URL',
  !apiUrl && 'VITE_NEON_API_URL',
].filter((value): value is string => Boolean(value));
