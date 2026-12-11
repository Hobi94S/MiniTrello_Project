import { HTTPException } from 'hono/http-exception';
import type { Context, Hono } from 'hono';
import { z } from 'zod';

const maxApiBodyBytes = 2 * 1024 * 1024;

export type ApiEnvironment = { Variables: { userId: string } };
export type ApiContext = Context<ApiEnvironment>;
export type ApiApp = Hono<ApiEnvironment>;

export function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? 'Invalid request.' });
  }
  return parsed.data;
}

export async function requestBody(c: ApiContext) {
  const contentLength = Number(c.req.header('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxApiBodyBytes) {
    throw new HTTPException(413, { message: 'Request body is too large.' });
  }

  let body: string;
  try {
    body = await c.req.text();
  } catch {
    throw new HTTPException(400, { message: 'Request body could not be read.' });
  }
  if (new TextEncoder().encode(body).byteLength > maxApiBodyBytes) {
    throw new HTTPException(413, { message: 'Request body is too large.' });
  }

  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new HTTPException(400, { message: 'Request body must be valid JSON.' });
  }
}
