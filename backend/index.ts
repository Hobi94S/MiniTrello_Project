import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { attachDatabasePool } from '@neon/functions';
import { createRealtime, rawSql } from '@neon/realtime/server';
import { cors } from 'hono/cors';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Pool } from 'pg';
import { z } from 'zod';
import type { BoardSnapshot, ProjectMemberRow, ProjectRow } from './schema';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required by the Mini Trello API.');

const pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
attachDatabasePool(pool);

const authBaseUrl = process.env.NEON_AUTH_BASE_URL;
const authJwksUrl = process.env.NEON_AUTH_JWKS_URL;
const jwks = authJwksUrl ? createRemoteJWKSet(new URL(authJwksUrl)) : null;
const authIssuer = authBaseUrl ? new URL(authBaseUrl).origin : null;
const realtimeSecret = process.env.REALTIME_SECRET;
const databaseName = decodeURIComponent(new URL(DATABASE_URL).pathname.slice(1));
const realtime = realtimeSecret ? createRealtime({ secret: realtimeSecret, db: databaseName }) : null;
const attachmentBucket = 'attachments';
const maxAttachmentBytes = 5 * 1024 * 1024;
const maxApiBodyBytes = 2 * 1024 * 1024;
const allowedOrigins = (process.env.APP_ORIGINS ?? 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const s3 = new S3Client({
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  region: process.env.AWS_REGION,
  forcePathStyle: true,
});

type Variables = { userId: string };
const app = new Hono<{ Variables: Variables }>();

app.use('*', cors({
  origin: (origin) => allowedOrigins.includes(origin) ? origin : undefined,
  allowHeaders: ['Authorization', 'Content-Type'],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  maxAge: 600,
}));

app.get('/api/v1/health', (c) => c.json({ status: 'ok' }));

app.use('/api/v1/*', async (c, next) => {
  if (c.req.path === '/api/v1/health') return next();
  if (!jwks || !authIssuer) {
    throw new HTTPException(503, { message: 'Managed Auth is not configured for this branch.' });
  }
  const authorization = c.req.header('Authorization');
  if (!authorization?.toLowerCase().startsWith('bearer ')) {
    throw new HTTPException(401, { message: 'Authentication is required.' });
  }
  try {
    const { payload } = await jwtVerify(authorization.slice(7), jwks, { issuer: authIssuer });
    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new HTTPException(401, { message: 'The access token has no user identity.' });
    }
    c.set('userId', payload.sub);
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(401, { message: 'The access token is invalid or expired.' });
  }
  await next();
});

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: error.message }, error.status);
  }
  console.error('[minitrello-api]', error);
  return c.json({ error: 'An unexpected server error occurred.' }, 500);
});

const projectInput = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(300).default(''),
});
const projectUpdateInput = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(300).optional(),
}).refine((value) => Object.keys(value).length > 0);
const legacyId = z.string().trim().min(1).max(200).refine((value) => !value.includes('\0'));
const localImportInput = z.object({
  projects: z.array(z.object({
    id: legacyId,
    name: z.string().trim().min(1).max(100),
    description: z.string().max(300).default(''),
    board: z.object({
      id: legacyId,
      title: z.string().trim().min(1).max(100),
      columns: z.array(z.object({
        id: legacyId,
        title: z.string().trim().min(1).max(100),
        position: z.number().int().min(0).max(1000),
        cards: z.array(z.object({
          id: legacyId,
          title: z.string().trim().min(1).max(200),
          description: z.string().max(5000),
          position: z.number().int().min(0).max(10000),
        })).max(500),
      })).max(200),
    }),
  })).max(100),
}).refine(({ projects }) => {
  const columnCount = projects.reduce((total, project) => total + project.board.columns.length, 0);
  const cardCount = projects.reduce((total, project) =>
    total + project.board.columns.reduce((columnTotal, column) => columnTotal + column.cards.length, 0), 0);
  return new Set(projects.map((project) => project.id)).size === projects.length &&
    columnCount <= 1000 && cardCount <= 5000;
});
const columnInput = z.object({ title: z.string().trim().min(1).max(100) });
const cardInput = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(''),
});
const cardUpdateInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
}).refine((value) => Object.keys(value).length > 0);
const inviteInput = z.object({ email: z.string().trim().email().max(320) });
const moveInput = z.object({ columnId: z.string().min(1), position: z.number().int().min(0) });
const reorderInput = z.object({ cardIds: z.array(z.string().min(1)).max(500) })
  .refine(({ cardIds }) => new Set(cardIds).size === cardIds.length);
const columnOrderInput = z.object({ columnIds: z.array(z.string().min(1)).max(200) })
  .refine(({ columnIds }) => new Set(columnIds).size === columnIds.length);
const uploadInput = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(255),
  size: z.number().int().min(0).max(maxAttachmentBytes),
  legacyId: z.string().min(1).max(200).optional(),
});
const uploadedAttachmentInput = z.object({
  id: z.string().regex(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9a-f]{64})$/i),
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(255),
  size: z.number().int().min(0).max(maxAttachmentBytes),
});

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? 'Invalid request.' });
  return parsed.data;
}

function legacyAttachmentId(userId: string, cardId: string, legacyId: string) {
  const bytes = createHash('sha256').update(`${userId}\0${cardId}\0${legacyId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function requestBody(c: Context<{ Variables: Variables }>) {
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

async function projectRole(projectId: string, userId: string) {
  const { rows } = await pool.query<ProjectMemberRow>(
    'SELECT project_id, user_id, role, created_at FROM project_members WHERE project_id = $1 AND user_id = $2',
    [projectId, userId],
  );
  return rows[0]?.role;
}

async function requireProjectRole(projectId: string, userId: string, ownerOnly = false) {
  const role = await projectRole(projectId, userId);
  if (!role || (ownerOnly && role !== 'owner')) {
    throw new HTTPException(404, { message: 'Project not found or access denied.' });
  }
  return role;
}

async function requireCardAccess(cardId: string, userId: string) {
  const { rows } = await pool.query<{ project_id: string; column_id: string }>(
    `SELECT b.project_id, c.column_id
     FROM cards c
     JOIN board_columns bc ON bc.id = c.column_id
     JOIN boards b ON b.id = bc.board_id
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE c.id = $1 AND pm.user_id = $2`,
    [cardId, userId],
  );
  const row = rows[0];
  if (!row) throw new HTTPException(404, { message: 'Card not found or access denied.' });
  return row;
}

async function loadBoard(boardId: string, userId: string) {
  const { rows } = await pool.query<{ board: BoardSnapshot }>(
    `SELECT jsonb_build_object(
       'id', b.id,
       'projectId', b.project_id,
       'title', b.title,
       'columns', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', col.id,
           'title', col.title,
           'order', col.position,
           'cards', COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'id', card.id,
               'title', card.title,
               'description', card.description,
               'columnId', card.column_id,
               'order', card.position,
               'createdAt', card.created_at,
               'updatedAt', card.updated_at,
               'attachments', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                   'id', a.id,
                   'name', a.file_name,
                   'type', a.content_type,
                   'size', a.size_bytes
                 ) ORDER BY a.created_at, a.id)
                 FROM attachments a WHERE a.card_id = card.id
               ), '[]'::jsonb)
             ) ORDER BY card.position, card.id)
             FROM cards card WHERE card.column_id = col.id
           ), '[]'::jsonb)
         ) ORDER BY col.position, col.id)
         FROM board_columns col WHERE col.board_id = b.id
       ), '[]'::jsonb)
     ) AS board
     FROM boards b
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE b.id = $1 AND pm.user_id = $2`,
    [boardId, userId],
  );
  return rows[0]?.board;
}

async function deleteCardFiles(cardId: string, userId: string) {
  await requireCardAccess(cardId, userId);
  const { rows } = await pool.query<{ object_key: string }>(
    'SELECT a.object_key FROM attachments a WHERE a.card_id = $1',
    [cardId],
  );
  for (const { object_key } of rows) {
    await s3.send(new DeleteObjectCommand({ Bucket: attachmentBucket, Key: object_key }));
  }
}

app.get('/api/v1/projects', async (c) => {
  const { rows } = await pool.query<ProjectRow & { role: 'owner' | 'member' }>(
    `SELECT p.id, p.name, p.description, p.created_by, p.created_at, p.updated_at, pm.role
     FROM projects p
     JOIN project_members pm ON pm.project_id = p.id
     WHERE pm.user_id = $1
     ORDER BY p.updated_at DESC, p.id`,
    [c.get('userId')],
  );
  return c.json({ projects: rows });
});

app.post('/api/v1/projects', async (c) => {
  const { name, description } = parseBody(projectInput, await requestBody(c));
  const userId = c.get('userId');
  const projectId = crypto.randomUUID();
  const boardId = crypto.randomUUID();
  const defaults = ['A Fazer', 'Em Andamento', 'Concluído'];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: projectRows } = await client.query<ProjectRow>(
      `INSERT INTO projects (id, name, description, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
      [projectId, name, description, userId],
    );
    await client.query(
      'INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, $3)',
      [projectId, userId, 'owner'],
    );
    await client.query(
      'INSERT INTO boards (id, project_id, title) VALUES ($1, $2, $3)',
      [boardId, projectId, name],
    );
    for (const [position, title] of defaults.entries()) {
      await client.query(
        'INSERT INTO board_columns (id, board_id, title, position) VALUES ($1, $2, $3, $4)',
        [crypto.randomUUID(), boardId, title, position],
      );
    }
    await client.query('COMMIT');
    return c.json({ project: { ...projectRows[0], role: 'owner' } }, 201);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

app.patch('/api/v1/projects/:projectId', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');
  await requireProjectRole(projectId, userId, true);
  const updates = parseBody(projectUpdateInput, await requestBody(c));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<ProjectRow>(
      `UPDATE projects SET
         name = COALESCE($2, name),
         description = COALESCE($3, description),
         updated_at = now()
       WHERE id = $1 AND created_by = $4
       RETURNING *`,
      [projectId, updates.name ?? null, updates.description ?? null, userId],
    );
    if (!rows[0]) throw new HTTPException(404, { message: 'Project not found or access denied.' });
    if (updates.name !== undefined) {
      await client.query('UPDATE boards SET title = $2, updated_at = now() WHERE project_id = $1', [projectId, updates.name]);
    }
    await client.query('COMMIT');
    return c.json({ project: rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

app.delete('/api/v1/projects/:projectId', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');
  await requireProjectRole(projectId, userId, true);
  const { rows: files } = await pool.query<{ object_key: string }>(
    `SELECT a.object_key FROM attachments a
     JOIN cards ca ON ca.id = a.card_id
     JOIN board_columns bc ON bc.id = ca.column_id
     JOIN boards b ON b.id = bc.board_id
     WHERE b.project_id = $1`,
    [projectId],
  );
  for (const { object_key } of files) {
    await s3.send(new DeleteObjectCommand({ Bucket: attachmentBucket, Key: object_key }));
  }
  const { rows } = await pool.query(
    'DELETE FROM projects WHERE id = $1 AND created_by = $2 RETURNING id',
    [projectId, userId],
  );
  if (!rows.length) throw new HTTPException(404, { message: 'Project not found or access denied.' });
  return c.json({ deleted: true });
});

app.post('/api/v1/import/local', async (c) => {
  const { projects } = parseBody(localImportInput, await requestBody(c));
  if (!projects.length) throw new HTTPException(400, { message: 'No local projects were provided for import.' });
  const userId = c.get('userId');
  const fingerprint = createHash('sha256').update(JSON.stringify(projects)).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: completedImports } = await client.query(
      'SELECT fingerprint FROM local_import_batches WHERE user_id = $1 AND fingerprint = $2 FOR UPDATE',
      [userId, fingerprint],
    );
    if (completedImports.length) {
      await client.query('COMMIT');
      return c.json({ importedProjects: 0, alreadyImported: true });
    }

    for (const project of projects) {
      const { rows: existingProjects } = await client.query<{ created_by: string }>(
        'SELECT created_by FROM projects WHERE id = $1 FOR UPDATE',
        [project.id],
      );
      if (existingProjects[0] && existingProjects[0].created_by !== userId) {
        throw new HTTPException(409, { message: `Local project ID "${project.id}" is already in use.` });
      }
      if (!existingProjects[0]) {
        await client.query(
          'INSERT INTO projects (id, name, description, created_by) VALUES ($1, $2, $3, $4)',
          [project.id, project.name, project.description, userId],
        );
      }
      await client.query(
        `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner')
         ON CONFLICT (project_id, user_id) DO NOTHING`,
        [project.id, userId],
      );

      const { rows: existingBoards } = await client.query<{ id: string; project_id: string }>(
        'SELECT id, project_id FROM boards WHERE id = $1 OR project_id = $2 FOR UPDATE',
        [project.board.id, project.id],
      );
      if (existingBoards.some((board) => board.project_id !== project.id) || existingBoards.length > 1) {
        throw new HTTPException(409, { message: `Local board ID "${project.board.id}" is already in use.` });
      }
      const board = existingBoards[0];
      const boardId = board?.id ?? project.board.id;
      if (!board) {
        await client.query(
          'INSERT INTO boards (id, project_id, title) VALUES ($1, $2, $3)',
          [boardId, project.id, project.board.title],
        );
      }

      for (const column of project.board.columns) {
        const { rows: existingColumns } = await client.query<{ board_id: string }>(
          'SELECT board_id FROM board_columns WHERE id = $1 FOR UPDATE',
          [column.id],
        );
        if (existingColumns[0] && existingColumns[0].board_id !== boardId) {
          throw new HTTPException(409, { message: `Local column ID "${column.id}" is already in use.` });
        }
        if (!existingColumns[0]) {
          await client.query(
            'INSERT INTO board_columns (id, board_id, title, position) VALUES ($1, $2, $3, $4)',
            [column.id, boardId, column.title, column.position],
          );
        }

        for (const card of column.cards) {
          const { rows: existingCards } = await client.query<{ column_id: string }>(
            'SELECT column_id FROM cards WHERE id = $1 FOR UPDATE',
            [card.id],
          );
          if (existingCards[0] && existingCards[0].column_id !== column.id) {
            throw new HTTPException(409, { message: `Local card ID "${card.id}" is already in use.` });
          }
          if (!existingCards[0]) {
            await client.query(
              `INSERT INTO cards (id, column_id, title, description, position, created_by)
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [card.id, column.id, card.title, card.description, card.position, userId],
            );
          }
        }
      }
    }
    await client.query(
      'INSERT INTO local_import_batches (user_id, fingerprint) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [userId, fingerprint],
    );
    await client.query('COMMIT');
    return c.json({ importedProjects: projects.length, alreadyImported: false });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

app.post('/api/v1/projects/:projectId/members', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');
  await requireProjectRole(projectId, userId, true);
  const { email } = parseBody(inviteInput, await requestBody(c));
  const { rows: users } = await pool.query<{ id: string }>(
    'SELECT id FROM neon_auth."user" WHERE lower(email) = lower($1) LIMIT 1',
    [email],
  );
  const invitedUser = users[0];
  if (!invitedUser) throw new HTTPException(404, { message: 'No registered account was found for that email.' });
  await pool.query(
    `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'member')
     ON CONFLICT (project_id, user_id) DO NOTHING`,
    [projectId, invitedUser.id],
  );
  return c.json({ message: 'Member added.' }, 201);
});

app.get('/api/v1/projects/:projectId/members', async (c) => {
  const projectId = c.req.param('projectId');
  await requireProjectRole(projectId, c.get('userId'));
  const { rows } = await pool.query<{ user_id: string; name: string | null; email: string | null; role: string }>(
    `SELECT pm.user_id, u.name, u.email, pm.role
     FROM project_members pm
     LEFT JOIN neon_auth."user" u ON u.id = pm.user_id
     WHERE pm.project_id = $1
     ORDER BY CASE pm.role WHEN 'owner' THEN 0 ELSE 1 END, lower(u.email)`,
    [projectId],
  );
  return c.json({ members: rows });
});

app.delete('/api/v1/projects/:projectId/members/:memberId', async (c) => {
  const projectId = c.req.param('projectId');
  await requireProjectRole(projectId, c.get('userId'), true);
  if (c.req.param('memberId') === c.get('userId')) {
    throw new HTTPException(400, { message: 'The project owner cannot remove themselves.' });
  }
  const { rows } = await pool.query(
    `DELETE FROM project_members
     WHERE project_id = $1 AND user_id = $2 AND role = 'member'
     RETURNING user_id`,
    [projectId, c.req.param('memberId')],
  );
  if (!rows.length) throw new HTTPException(404, { message: 'Member not found.' });
  return c.json({ removed: true });
});

app.get('/api/v1/projects/:projectId/board', async (c) => {
  const projectId = c.req.param('projectId');
  await requireProjectRole(projectId, c.get('userId'));
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM boards WHERE project_id = $1', [projectId]);
  const boardId = rows[0]?.id;
  if (!boardId) throw new HTTPException(404, { message: 'Board not found.' });
  const board = await loadBoard(boardId, c.get('userId'));
  if (!board) throw new HTTPException(404, { message: 'Board not found or access denied.' });
  return c.json({ board });
});

app.post('/api/v1/projects/:projectId/columns', async (c) => {
  const projectId = c.req.param('projectId');
  await requireProjectRole(projectId, c.get('userId'));
  const { title } = parseBody(columnInput, await requestBody(c));
  const id = crypto.randomUUID();
  const { rows } = await pool.query<{ board_id: string }>('SELECT id AS board_id FROM boards WHERE project_id = $1', [projectId]);
  const boardId = rows[0]?.board_id;
  if (!boardId) throw new HTTPException(404, { message: 'Board not found.' });
  const result = await pool.query(
    `INSERT INTO board_columns (id, board_id, title, position)
     SELECT $1, $2, $3, COALESCE(MAX(position) + 1, 0) FROM board_columns WHERE board_id = $2
     RETURNING id`,
    [id, boardId, title],
  );
  return c.json({ id: result.rows[0].id }, 201);
});

app.put('/api/v1/projects/:projectId/columns/order', async (c) => {
  const projectId = c.req.param('projectId');
  const { columnIds } = parseBody(columnOrderInput, await requestBody(c));
  await requireProjectRole(projectId, c.get('userId'));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: boards } = await client.query<{ id: string }>(
      'SELECT id FROM boards WHERE project_id = $1 FOR UPDATE',
      [projectId],
    );
    const boardId = boards[0]?.id;
    if (!boardId) throw new HTTPException(404, { message: 'Board not found.' });
    const { rows: columns } = await client.query<{ id: string }>(
      'SELECT id FROM board_columns WHERE board_id = $1',
      [boardId],
    );
    if (columns.length !== columnIds.length || columns.some(({ id }) => !columnIds.includes(id))) {
      throw new HTTPException(400, { message: 'The order must include every column exactly once.' });
    }
    await client.query(
      `UPDATE board_columns bc SET position = ordered.position - 1, updated_at = now()
       FROM unnest($2::text[]) WITH ORDINALITY AS ordered(id, position)
       WHERE bc.id = ordered.id AND bc.board_id = $1`,
      [boardId, columnIds],
    );
    await client.query('COMMIT');
    return c.json({ reordered: true });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

app.patch('/api/v1/columns/:columnId', async (c) => {
  const { title } = parseBody(columnInput, await requestBody(c));
  const { rows } = await pool.query(
    `UPDATE board_columns bc SET title = $2, updated_at = now()
     FROM boards b JOIN project_members pm ON pm.project_id = b.project_id
     WHERE bc.id = $1 AND bc.board_id = b.id AND pm.user_id = $3
     RETURNING bc.id`,
    [c.req.param('columnId'), title, c.get('userId')],
  );
  if (!rows.length) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  return c.json({ updated: true });
});

app.delete('/api/v1/columns/:columnId', async (c) => {
  const columnId = c.req.param('columnId');
  const userId = c.get('userId');
  const { rows: cards } = await pool.query<{ id: string }>(
    `SELECT ca.id FROM cards ca
     JOIN board_columns bc ON bc.id = ca.column_id
     JOIN boards b ON b.id = bc.board_id
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE bc.id = $1 AND pm.user_id = $2`,
    [columnId, userId],
  );
  if (!cards.length) {
    const { rows: columns } = await pool.query(
      `SELECT bc.id FROM board_columns bc
       JOIN boards b ON b.id = bc.board_id
       JOIN project_members pm ON pm.project_id = b.project_id
       WHERE bc.id = $1 AND pm.user_id = $2`,
      [columnId, userId],
    );
    if (!columns.length) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  }
  for (const { id } of cards) await deleteCardFiles(id, userId);
  const { rows } = await pool.query(
    `DELETE FROM board_columns bc USING boards b, project_members pm
     WHERE bc.id = $1 AND bc.board_id = b.id AND pm.project_id = b.project_id AND pm.user_id = $2
     RETURNING bc.id`,
    [columnId, userId],
  );
  if (!rows.length) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  return c.json({ deleted: true });
});

app.post('/api/v1/columns/:columnId/cards', async (c) => {
  const columnId = c.req.param('columnId');
  const userId = c.get('userId');
  const { title, description } = parseBody(cardInput, await requestBody(c));
  const id = crypto.randomUUID();
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO cards (id, column_id, title, description, position, created_by)
     SELECT $1, bc.id, $3, $4, COALESCE((SELECT MAX(position) + 1 FROM cards WHERE column_id = bc.id), 0), $5
     FROM board_columns bc
     JOIN boards b ON b.id = bc.board_id
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE bc.id = $2 AND pm.user_id = $5
     RETURNING id`,
    [id, columnId, title, description, userId],
  );
  if (!rows.length) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  return c.json({ id }, 201);
});

app.patch('/api/v1/cards/:cardId', async (c) => {
  const { title, description } = parseBody(cardUpdateInput, await requestBody(c));
  const { rows } = await pool.query(
    `UPDATE cards ca SET
       title = COALESCE($2, ca.title),
       description = COALESCE($3, ca.description),
       updated_at = now()
     FROM board_columns bc
     JOIN boards b ON b.id = bc.board_id
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE ca.id = $1 AND ca.column_id = bc.id AND pm.user_id = $4
     RETURNING ca.id`,
    [c.req.param('cardId'), title ?? null, description ?? null, c.get('userId')],
  );
  if (!rows.length) throw new HTTPException(404, { message: 'Card not found or access denied.' });
  return c.json({ updated: true });
});

app.post('/api/v1/cards/:cardId/move', async (c) => {
  const cardId = c.req.param('cardId');
  const { columnId, position } = parseBody(moveInput, await requestBody(c));
  const userId = c.get('userId');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: sourceRows } = await client.query<{ column_id: string; position: number; board_id: string }>(
      `SELECT ca.column_id, ca.position, bc.board_id FROM cards ca
       JOIN board_columns bc ON bc.id = ca.column_id
       JOIN boards b ON b.id = bc.board_id
       JOIN project_members pm ON pm.project_id = b.project_id
       WHERE ca.id = $1 AND pm.user_id = $2 FOR UPDATE OF ca`,
      [cardId, userId],
    );
    const source = sourceRows[0];
    if (!source) throw new HTTPException(404, { message: 'Card not found or access denied.' });
    const { rows: targetRows } = await client.query<{ id: string }>(
      'SELECT id FROM board_columns WHERE id = $1 AND board_id = $2',
      [columnId, source.board_id],
    );
    if (!targetRows.length) throw new HTTPException(404, { message: 'Target column not found.' });

    const { rows: countRows } = await client.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM cards WHERE column_id = $1 AND id <> $2',
      [columnId, cardId],
    );
    const targetPosition = Math.min(position, Number(countRows[0].count));
    if (source.column_id === columnId) {
      if (targetPosition < source.position) {
        await client.query(
          'UPDATE cards SET position = position + 1 WHERE column_id = $1 AND position >= $2 AND position < $3',
          [columnId, targetPosition, source.position],
        );
      } else if (targetPosition > source.position) {
        await client.query(
          'UPDATE cards SET position = position - 1 WHERE column_id = $1 AND position > $2 AND position <= $3',
          [columnId, source.position, targetPosition],
        );
      }
    } else {
      await client.query(
        'UPDATE cards SET position = position - 1 WHERE column_id = $1 AND position > $2',
        [source.column_id, source.position],
      );
      await client.query(
        'UPDATE cards SET position = position + 1 WHERE column_id = $1 AND position >= $2',
        [columnId, targetPosition],
      );
    }
    await client.query(
      'UPDATE cards SET column_id = $2, position = $3, updated_at = now() WHERE id = $1',
      [cardId, columnId, targetPosition],
    );
    await client.query('COMMIT');
    return c.json({ moved: true });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

app.put('/api/v1/columns/:columnId/cards/order', async (c) => {
  const columnId = c.req.param('columnId');
  const { cardIds } = parseBody(reorderInput, await requestBody(c));
  const userId = c.get('userId');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: columns } = await client.query<{ id: string }>(
      `SELECT bc.id FROM board_columns bc
       JOIN boards b ON b.id = bc.board_id
       JOIN project_members pm ON pm.project_id = b.project_id
       WHERE bc.id = $1 AND pm.user_id = $2 FOR UPDATE OF bc`,
      [columnId, userId],
    );
    if (!columns.length) throw new HTTPException(404, { message: 'Column not found or access denied.' });
    const { rows: cards } = await client.query<{ id: string }>(
      'SELECT id FROM cards WHERE column_id = $1',
      [columnId],
    );
    if (cards.length !== cardIds.length || cards.some(({ id }) => !cardIds.includes(id))) {
      throw new HTTPException(400, { message: 'The order must include every card in this column exactly once.' });
    }
    await client.query(
      `UPDATE cards ca SET position = ordered.position - 1, updated_at = now()
       FROM unnest($2::text[]) WITH ORDINALITY AS ordered(id, position)
       WHERE ca.id = ordered.id AND ca.column_id = $1`,
      [columnId, cardIds],
    );
    await client.query('COMMIT');
    return c.json({ reordered: true });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

app.delete('/api/v1/cards/:cardId', async (c) => {
  const cardId = c.req.param('cardId');
  await deleteCardFiles(cardId, c.get('userId'));
  const { rows } = await pool.query(
    `DELETE FROM cards ca USING board_columns bc, boards b, project_members pm
     WHERE ca.id = $1 AND ca.column_id = bc.id AND bc.board_id = b.id
       AND pm.project_id = b.project_id AND pm.user_id = $2
     RETURNING ca.id`,
    [cardId, c.get('userId')],
  );
  if (!rows.length) throw new HTTPException(404, { message: 'Card not found or access denied.' });
  return c.json({ deleted: true });
});

app.post('/api/v1/cards/:cardId/attachments/upload-url', async (c) => {
  const cardId = c.req.param('cardId');
  const userId = c.get('userId');
  await requireCardAccess(cardId, userId);
  const { fileName, contentType, size, legacyId } = parseBody(uploadInput, await requestBody(c));
  const id = legacyId ? legacyAttachmentId(userId, cardId, legacyId) : crypto.randomUUID();
  const objectKey = `${cardId}/${id}`;
  const { rows: existing } = await pool.query<{ card_id: string; created_by: string }>(
    'SELECT card_id, created_by FROM attachments WHERE id = $1',
    [id],
  );
  if (existing[0] && (existing[0].card_id !== cardId || existing[0].created_by !== userId)) {
    throw new HTTPException(409, { message: 'This attachment ID is already in use.' });
  }
  const command = new PutObjectCommand({
    Bucket: attachmentBucket,
    Key: objectKey,
    ContentType: contentType,
    ContentLength: size,
  });
  const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 300 });
  return c.json({ id, objectKey, fileName, contentType, size, uploadUrl, expiresIn: 300 });
});

app.post('/api/v1/cards/:cardId/attachments', async (c) => {
  const cardId = c.req.param('cardId');
  const userId = c.get('userId');
  await requireCardAccess(cardId, userId);
  const { id, fileName, contentType, size } = parseBody(uploadedAttachmentInput, await requestBody(c));
  const objectKey = `${cardId}/${id}`;
  const object = await s3.send(new HeadObjectCommand({ Bucket: attachmentBucket, Key: objectKey }));
  if (object.ContentLength !== size || object.ContentType !== contentType) {
    throw new HTTPException(400, { message: 'The uploaded file metadata does not match the declared values.' });
  }
  const { rows } = await pool.query(
    `INSERT INTO attachments (id, card_id, object_key, file_name, content_type, size_bytes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET
       file_name = EXCLUDED.file_name,
       content_type = EXCLUDED.content_type,
       size_bytes = EXCLUDED.size_bytes
     WHERE attachments.card_id = EXCLUDED.card_id AND attachments.created_by = EXCLUDED.created_by
     RETURNING id`,
    [id, cardId, objectKey, fileName, contentType, size, userId],
  );
  if (!rows.length) throw new HTTPException(409, { message: 'Could not save attachment metadata.' });
  return c.json({ id }, 201);
});

app.get('/api/v1/attachments/:attachmentId/download-url', async (c) => {
  const { rows } = await pool.query<{ object_key: string; file_name: string; content_type: string }>(
    `SELECT a.object_key, a.file_name, a.content_type
     FROM attachments a
     JOIN cards ca ON ca.id = a.card_id
     JOIN board_columns bc ON bc.id = ca.column_id
     JOIN boards b ON b.id = bc.board_id
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE a.id = $1 AND pm.user_id = $2`,
    [c.req.param('attachmentId'), c.get('userId')],
  );
  const attachment = rows[0];
  if (!attachment) throw new HTTPException(404, { message: 'Attachment not found or access denied.' });
  const downloadUrl = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: attachmentBucket,
      Key: attachment.object_key,
      ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(attachment.file_name)}`,
      ResponseContentType: attachment.content_type,
    }),
    { expiresIn: 60 },
  );
  return c.json({ downloadUrl, expiresIn: 60 });
});

app.delete('/api/v1/attachments/:attachmentId', async (c) => {
  const userId = c.get('userId');
  const attachmentId = c.req.param('attachmentId');
  const { rows } = await pool.query<{ object_key: string }>(
    `SELECT a.object_key
     FROM attachments a
     JOIN cards ca ON ca.id = a.card_id
     JOIN board_columns bc ON bc.id = ca.column_id
     JOIN boards b ON b.id = bc.board_id
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE a.id = $1 AND pm.user_id = $2`,
    [attachmentId, userId],
  );
  const attachment = rows[0];
  if (!attachment) throw new HTTPException(404, { message: 'Attachment not found or access denied.' });
  await s3.send(new DeleteObjectCommand({ Bucket: attachmentBucket, Key: attachment.object_key }));
  await pool.query('DELETE FROM attachments WHERE id = $1', [attachmentId]);
  return c.json({ deleted: true });
});

app.post('/api/v1/boards/:boardId/live-query', async (c) => {
  if (!realtime) throw new HTTPException(503, { message: 'Realtime is not enabled for this branch yet.' });
  const boardId = c.req.param('boardId');
  const userId = c.get('userId');
  const board = await loadBoard(boardId, userId);
  if (!board) throw new HTTPException(404, { message: 'Board not found or access denied.' });
  const query = rawSql<BoardSnapshot>(
    `SELECT b.id, b.project_id AS "projectId", b.title,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', col.id,
           'title', col.title,
           'order', col.position,
           'cards', COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'id', card.id,
               'title', card.title,
               'description', card.description,
               'columnId', card.column_id,
               'order', card.position,
               'createdAt', card.created_at,
               'updatedAt', card.updated_at,
               'attachments', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                   'id', a.id,
                   'name', a.file_name,
                   'type', a.content_type,
                   'size', a.size_bytes
                 ) ORDER BY a.created_at, a.id)
                 FROM attachments a WHERE a.card_id = card.id
               ), '[]'::jsonb)
             ) ORDER BY card.position, card.id)
             FROM cards card WHERE card.column_id = col.id
           ), '[]'::jsonb)
         ) ORDER BY col.position, col.id)
         FROM board_columns col WHERE col.board_id = b.id
       ), '[]'::jsonb) AS columns
     FROM boards b
     JOIN project_members pm ON pm.project_id = b.project_id
     WHERE b.id = $1 AND pm.user_id = $2`,
    [boardId, userId],
  );
  return c.json(await realtime.seal({ query }));
});

export default app;
