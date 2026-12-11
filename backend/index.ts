import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createRealtime, rawSql } from '@neon/realtime/server';
import { cors } from 'hono/cors';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './infrastructure/database';
import { runSerializableTransaction } from './infrastructure/transactions';
import projectRoutes from './modules/projects/project.routes';
import { getProjectRole } from './modules/projects/project.service';
import { parseBody, requestBody, type ApiEnvironment } from './shared/http';
import type { BoardSnapshot } from './schema';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required by the Mini Trello API.');

const authBaseUrl = process.env.NEON_AUTH_BASE_URL;
const authJwksUrl = process.env.NEON_AUTH_JWKS_URL;
const jwks = authJwksUrl ? createRemoteJWKSet(new URL(authJwksUrl)) : null;
const authIssuer = authBaseUrl ? new URL(authBaseUrl).origin : null;
const realtimeSecret = process.env.REALTIME_SECRET;
const databaseName = decodeURIComponent(new URL(DATABASE_URL).pathname.slice(1));
const realtime = realtimeSecret ? createRealtime({ secret: realtimeSecret, db: databaseName }) : null;
const attachmentBucket = 'attachments';
const maxAttachmentBytes = 5 * 1024 * 1024;
const allowedOrigins = (process.env.APP_ORIGINS ?? 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const s3 = new S3Client({
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  region: process.env.AWS_REGION,
  forcePathStyle: true,
});

const app = new Hono<ApiEnvironment>();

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

app.route('/api/v1', projectRoutes);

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
const assigneeIdInput = z.string().min(1).max(200).nullable();
const cardInput = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(''),
  assigneeId: assigneeIdInput.default(null),
});
const assignInput = z.object({ assigneeId: assigneeIdInput });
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

function legacyAttachmentId(userId: string, cardId: string, legacyId: string) {
  const bytes = createHash('sha256').update(`${userId}\0${cardId}\0${legacyId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function projectRole(projectId: string, userId: string) {
  return getProjectRole(projectId, userId);
}

async function requireProjectRole(projectId: string, userId: string, ownerOnly = false) {
  const role = await projectRole(projectId, userId);
  if (!role || (ownerOnly && role !== 'owner')) {
    throw new HTTPException(404, { message: 'Project not found or access denied.' });
  }
  return role;
}

async function requireAssignee(projectId: string, assigneeId: string | null) {
  if (assigneeId === null) return;
  if (!await projectRole(projectId, assigneeId)) {
    throw new HTTPException(400, { message: 'The assignee must be a member of this project.' });
  }
}

async function requireColumnAccess(columnId: string, userId: string) {
  const column = await prisma.boardColumn.findFirst({
    where: { id: columnId, board: { project: { members: { some: { userId } } } } },
    select: { board: { select: { projectId: true } } },
  });
  const row = column ? { project_id: column.board.projectId } : null;
  if (!row) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  return row;
}

async function requireCardAccess(cardId: string, userId: string) {
  const card = await prisma.card.findFirst({
    where: { id: cardId, column: { board: { project: { members: { some: { userId } } } } } },
    select: {
      columnId: true,
      column: { select: { board: { select: { projectId: true } } } },
    },
  });
  const row = card
    ? { project_id: card.column.board.projectId, column_id: card.columnId }
    : null;
  if (!row) throw new HTTPException(404, { message: 'Card not found or access denied.' });
  return row;
}

async function loadBoard(boardId: string, userId: string) {
  const board = await prisma.board.findFirst({
    where: { id: boardId, project: { members: { some: { userId } } } },
    select: {
      id: true,
      projectId: true,
      title: true,
      columns: {
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          title: true,
          position: true,
          cards: {
            orderBy: [{ position: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              title: true,
              description: true,
              columnId: true,
              position: true,
              assigneeId: true,
              createdAt: true,
              updatedAt: true,
              attachments: {
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                select: { id: true, fileName: true, contentType: true, sizeBytes: true },
              },
            },
          },
        },
      },
    },
  });
  if (!board) return undefined;
  return {
    id: board.id,
    projectId: board.projectId,
    title: board.title,
    columns: board.columns.map((column) => ({
      id: column.id,
      title: column.title,
      order: column.position,
      cards: column.cards.map((card) => ({
        id: card.id,
        title: card.title,
        description: card.description,
        columnId: card.columnId,
        order: card.position,
        assigneeId: card.assigneeId,
        createdAt: card.createdAt.toISOString(),
        updatedAt: card.updatedAt.toISOString(),
        attachments: card.attachments.map((attachment) => ({
          id: attachment.id,
          name: attachment.fileName,
          type: attachment.contentType,
          size: attachment.sizeBytes,
        })),
      })),
    })),
  } satisfies BoardSnapshot;
}

async function deleteCardFiles(cardId: string, userId: string) {
  await requireCardAccess(cardId, userId);
  const attachments = await prisma.attachment.findMany({
    where: { cardId },
    select: { objectKey: true },
  });
  for (const { objectKey } of attachments) {
    await s3.send(new DeleteObjectCommand({ Bucket: attachmentBucket, Key: objectKey }));
  }
}

app.delete('/api/v1/projects/:projectId', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');
  await requireProjectRole(projectId, userId, true);
  const files = await prisma.attachment.findMany({
    where: { card: { column: { board: { projectId } } } },
    select: { objectKey: true },
  });
  for (const { objectKey } of files) {
    await s3.send(new DeleteObjectCommand({ Bucket: attachmentBucket, Key: objectKey }));
  }
  const result = await prisma.project.deleteMany({ where: { id: projectId, createdBy: userId } });
  if (!result.count) throw new HTTPException(404, { message: 'Project not found or access denied.' });
  return c.json({ deleted: true });
});

app.post('/api/v1/import/local', async (c) => {
  const { projects } = parseBody(localImportInput, await requestBody(c));
  if (!projects.length) throw new HTTPException(400, { message: 'No local projects were provided for import.' });
  const userId = c.get('userId');
  const fingerprint = createHash('sha256').update(JSON.stringify(projects)).digest('hex');
  const alreadyImported = await runSerializableTransaction(async (transaction) => {
    const completedImport = await transaction.localImportBatch.findUnique({
      where: { userId_fingerprint: { userId, fingerprint } },
      select: { fingerprint: true },
    });
    if (completedImport) return true;
    for (const project of projects) {
      const existingProject = await transaction.project.findUnique({
        where: { id: project.id },
        select: { createdBy: true },
      });
      if (existingProject && existingProject.createdBy !== userId) {
        throw new HTTPException(409, { message: `Local project ID "${project.id}" is already in use.` });
      }
      if (!existingProject) {
        await transaction.project.create({
          data: {
            id: project.id,
            name: project.name,
            description: project.description,
            createdBy: userId,
          },
        });
      }
      await transaction.projectMember.createMany({
        data: [{ projectId: project.id, userId, role: 'owner' }],
        skipDuplicates: true,
      });

      const existingBoards = await transaction.board.findMany({
        where: { OR: [{ id: project.board.id }, { projectId: project.id }] },
        select: { id: true, projectId: true },
      });
      if (existingBoards.some((board) => board.projectId !== project.id) || existingBoards.length > 1) {
        throw new HTTPException(409, { message: `Local board ID "${project.board.id}" is already in use.` });
      }
      const board = existingBoards[0];
      const boardId = board?.id ?? project.board.id;
      if (!board) {
        await transaction.board.create({
          data: { id: boardId, projectId: project.id, title: project.board.title },
        });
      }

      for (const column of project.board.columns) {
        const existingColumn = await transaction.boardColumn.findUnique({
          where: { id: column.id },
          select: { boardId: true },
        });
        if (existingColumn && existingColumn.boardId !== boardId) {
          throw new HTTPException(409, { message: `Local column ID "${column.id}" is already in use.` });
        }
        if (!existingColumn) {
          await transaction.boardColumn.create({
            data: { id: column.id, boardId, title: column.title, position: column.position },
          });
        }

        for (const card of column.cards) {
          const existingCard = await transaction.card.findUnique({
            where: { id: card.id },
            select: { columnId: true },
          });
          if (existingCard && existingCard.columnId !== column.id) {
            throw new HTTPException(409, { message: `Local card ID "${card.id}" is already in use.` });
          }
          if (!existingCard) {
            await transaction.card.create({
              data: {
                id: card.id,
                columnId: column.id,
                title: card.title,
                description: card.description,
                position: card.position,
                createdBy: userId,
              },
            });
          }
        }
      }
    }
    await transaction.localImportBatch.createMany({
      data: [{ userId, fingerprint }],
      skipDuplicates: true,
    });
    return false;
  });
  return c.json({
    importedProjects: alreadyImported ? 0 : projects.length,
    alreadyImported,
  });
});

app.post('/api/v1/projects/:projectId/members', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');
  await requireProjectRole(projectId, userId, true);
  const { email } = parseBody(inviteInput, await requestBody(c));
  const invitedUser = await prisma.neonAuthUser.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true },
  });
  if (!invitedUser) throw new HTTPException(404, { message: 'No registered account was found for that email.' });
  await prisma.projectMember.createMany({
    data: [{ projectId, userId: invitedUser.id, role: 'member' }],
    skipDuplicates: true,
  });
  return c.json({ message: 'Member added.' }, 201);
});

app.get('/api/v1/projects/:projectId/members', async (c) => {
  const projectId = c.req.param('projectId');
  await requireProjectRole(projectId, c.get('userId'));
  const projectMembers = await prisma.projectMember.findMany({
    where: { projectId },
    select: { userId: true, role: true },
  });
  const users = await prisma.neonAuthUser.findMany({
    where: { id: { in: projectMembers.map(({ userId }) => userId) } },
    select: { id: true, name: true, email: true },
  });
  const usersById = new Map(users.map((user) => [user.id, user]));
  const members = projectMembers
    .map(({ userId, role }) => ({
      user_id: userId,
      name: usersById.get(userId)?.name ?? null,
      email: usersById.get(userId)?.email ?? null,
      role,
    }))
    .sort((left, right) => {
      if (left.role !== right.role) return left.role === 'owner' ? -1 : 1;
      if (left.email === null) return right.email === null ? 0 : 1;
      if (right.email === null) return -1;
      return left.email.localeCompare(right.email, undefined, { sensitivity: 'base' });
    });
  return c.json({ members });
});

app.delete('/api/v1/projects/:projectId/members/:memberId', async (c) => {
  const projectId = c.req.param('projectId');
  const memberId = c.req.param('memberId');
  await requireProjectRole(projectId, c.get('userId'), true);
  if (memberId === c.get('userId')) {
    throw new HTTPException(400, { message: 'The project owner cannot remove themselves.' });
  }
  const removed = await runSerializableTransaction(async (transaction) => {
    const result = await transaction.projectMember.deleteMany({
      where: { projectId, userId: memberId, role: 'member' },
    });
    if (!result.count) return false;
    // Quem sai do projeto deixa de ser responsável pelos cartões dele.
    await transaction.card.updateMany({
      where: { assigneeId: memberId, column: { board: { projectId } } },
      data: { assigneeId: null, updatedAt: new Date() },
    });
    return true;
  });
  if (!removed) throw new HTTPException(404, { message: 'Member not found.' });
  return c.json({ removed: true });
});

app.get('/api/v1/projects/:projectId/board', async (c) => {
  const projectId = c.req.param('projectId');
  await requireProjectRole(projectId, c.get('userId'));
  const boardRecord = await prisma.board.findUnique({
    where: { projectId },
    select: { id: true },
  });
  if (!boardRecord) throw new HTTPException(404, { message: 'Board not found.' });
  const board = await loadBoard(boardRecord.id, c.get('userId'));
  if (!board) throw new HTTPException(404, { message: 'Board not found or access denied.' });
  return c.json({ board });
});

app.post('/api/v1/projects/:projectId/columns', async (c) => {
  const projectId = c.req.param('projectId');
  await requireProjectRole(projectId, c.get('userId'));
  const { title } = parseBody(columnInput, await requestBody(c));
  const column = await runSerializableTransaction(async (transaction) => {
    const board = await transaction.board.findUnique({
      where: { projectId },
      select: { id: true },
    });
    if (!board) throw new HTTPException(404, { message: 'Board not found.' });
    const aggregate = await transaction.boardColumn.aggregate({
      where: { boardId: board.id },
      _max: { position: true },
    });
    return transaction.boardColumn.create({
      data: {
        id: crypto.randomUUID(),
        boardId: board.id,
        title,
        position: (aggregate._max.position ?? -1) + 1,
      },
      select: { id: true },
    });
  });
  return c.json(column, 201);
});

app.put('/api/v1/projects/:projectId/columns/order', async (c) => {
  const projectId = c.req.param('projectId');
  const { columnIds } = parseBody(columnOrderInput, await requestBody(c));
  await requireProjectRole(projectId, c.get('userId'));
  await runSerializableTransaction(async (transaction) => {
    const board = await transaction.board.findUnique({
      where: { projectId },
      select: { id: true },
    });
    if (!board) throw new HTTPException(404, { message: 'Board not found.' });
    const columns = await transaction.boardColumn.findMany({
      where: { boardId: board.id },
      select: { id: true },
    });
    if (columns.length !== columnIds.length || columns.some(({ id }) => !columnIds.includes(id))) {
      throw new HTTPException(400, { message: 'The order must include every column exactly once.' });
    }
    await Promise.all(columnIds.map((id, position) =>
      transaction.boardColumn.update({
        where: { id },
        data: { position, updatedAt: new Date() },
      })));
  });
  return c.json({ reordered: true });
});

app.patch('/api/v1/columns/:columnId', async (c) => {
  const { title } = parseBody(columnInput, await requestBody(c));
  const result = await prisma.boardColumn.updateMany({
    where: {
      id: c.req.param('columnId'),
      board: { project: { members: { some: { userId: c.get('userId') } } } },
    },
    data: { title, updatedAt: new Date() },
  });
  if (!result.count) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  return c.json({ updated: true });
});

app.delete('/api/v1/columns/:columnId', async (c) => {
  const columnId = c.req.param('columnId');
  const userId = c.get('userId');
  const column = await prisma.boardColumn.findFirst({
    where: {
      id: columnId,
      board: { project: { members: { some: { userId } } } },
    },
    select: { cards: { select: { id: true } } },
  });
  if (!column) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  for (const { id } of column.cards) await deleteCardFiles(id, userId);
  const deleted = await prisma.boardColumn.deleteMany({
    where: {
      id: columnId,
      board: { project: { members: { some: { userId } } } },
    },
  });
  if (!deleted.count) throw new HTTPException(404, { message: 'Column not found or access denied.' });
  return c.json({ deleted: true });
});

app.post('/api/v1/columns/:columnId/cards', async (c) => {
  const columnId = c.req.param('columnId');
  const userId = c.get('userId');
  const { title, description, assigneeId } = parseBody(cardInput, await requestBody(c));
  const { project_id: projectId } = await requireColumnAccess(columnId, userId);
  await requireAssignee(projectId, assigneeId);
  const card = await runSerializableTransaction(async (transaction) => {
    const column = await transaction.boardColumn.findFirst({
      where: {
        id: columnId,
        board: { project: { members: { some: { userId } } } },
      },
      select: { board: { select: { projectId: true } } },
    });
    if (!column) throw new HTTPException(404, { message: 'Column not found or access denied.' });
    if (assigneeId !== null) {
      const assignee = await transaction.projectMember.findUnique({
        where: {
          projectId_userId: { projectId: column.board.projectId, userId: assigneeId },
        },
        select: { userId: true },
      });
      if (!assignee) throw new HTTPException(400, { message: 'The assignee must be a member of this project.' });
    }
    const aggregate = await transaction.card.aggregate({
      where: { columnId },
      _max: { position: true },
    });
    return transaction.card.create({
      data: {
        id: crypto.randomUUID(),
        columnId,
        title,
        description,
        position: (aggregate._max.position ?? -1) + 1,
        createdBy: userId,
        assigneeId,
      },
      select: { id: true },
    });
  });
  return c.json(card, 201);
});

app.put('/api/v1/cards/:cardId/assignee', async (c) => {
  const cardId = c.req.param('cardId');
  const userId = c.get('userId');
  const { assigneeId } = parseBody(assignInput, await requestBody(c));
  const { project_id: projectId } = await requireCardAccess(cardId, userId);
  await requireAssignee(projectId, assigneeId);
  const result = await prisma.card.updateMany({
    where: {
      id: cardId,
      column: {
        board: {
          project: {
            members: { some: { userId } },
            ...(assigneeId === null
              ? {}
              : { AND: [{ members: { some: { userId: assigneeId } } }] }),
          },
        },
      },
    },
    data: { assigneeId, updatedAt: new Date() },
  });
  if (!result.count) throw new HTTPException(409, { message: 'The card or project membership changed. Reload and try again.' });
  return c.json({ assigneeId });
});

app.get('/api/v1/me/tasks', async (c) => {
  const userId = c.get('userId');
  const cards = await prisma.card.findMany({
    where: {
      assigneeId: userId,
      column: { board: { project: { members: { some: { userId } } } } },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: 500,
    select: {
      id: true,
      title: true,
      description: true,
      createdAt: true,
      updatedAt: true,
      column: {
        select: {
          id: true,
          title: true,
          board: {
            select: {
              project: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  });
  const tasks = cards.map((card) => ({
    id: card.id,
    title: card.title,
    description: card.description,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    columnId: card.column.id,
    columnTitle: card.column.title,
    projectId: card.column.board.project.id,
    projectName: card.column.board.project.name,
  }));
  return c.json({ tasks });
});

app.patch('/api/v1/cards/:cardId', async (c) => {
  const { title, description } = parseBody(cardUpdateInput, await requestBody(c));
  const result = await prisma.card.updateMany({
    where: {
      id: c.req.param('cardId'),
      column: { board: { project: { members: { some: { userId: c.get('userId') } } } } },
    },
    data: {
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      updatedAt: new Date(),
    },
  });
  if (!result.count) throw new HTTPException(404, { message: 'Card not found or access denied.' });
  return c.json({ updated: true });
});

app.post('/api/v1/cards/:cardId/move', async (c) => {
  const cardId = c.req.param('cardId');
  const { columnId, position } = parseBody(moveInput, await requestBody(c));
  const userId = c.get('userId');
  await runSerializableTransaction(async (transaction) => {
    const source = await transaction.card.findFirst({
      where: {
        id: cardId,
        column: { board: { project: { members: { some: { userId } } } } },
      },
      select: {
        columnId: true,
        position: true,
        column: { select: { boardId: true } },
      },
    });
    if (!source) throw new HTTPException(404, { message: 'Card not found or access denied.' });
    const targetColumn = await transaction.boardColumn.findFirst({
      where: { id: columnId, boardId: source.column.boardId },
      select: { id: true },
    });
    if (!targetColumn) throw new HTTPException(404, { message: 'Target column not found.' });

    const targetCount = await transaction.card.count({
      where: { columnId, id: { not: cardId } },
    });
    const targetPosition = Math.min(position, targetCount);
    if (source.columnId === columnId) {
      if (targetPosition < source.position) {
        await transaction.card.updateMany({
          where: {
            columnId,
            position: { gte: targetPosition, lt: source.position },
          },
          data: { position: { increment: 1 } },
        });
      } else if (targetPosition > source.position) {
        await transaction.card.updateMany({
          where: {
            columnId,
            position: { gt: source.position, lte: targetPosition },
          },
          data: { position: { decrement: 1 } },
        });
      }
    } else {
      await transaction.card.updateMany({
        where: { columnId: source.columnId, position: { gt: source.position } },
        data: { position: { decrement: 1 } },
      });
      await transaction.card.updateMany({
        where: { columnId, position: { gte: targetPosition } },
        data: { position: { increment: 1 } },
      });
    }
    await transaction.card.update({
      where: { id: cardId },
      data: { columnId, position: targetPosition, updatedAt: new Date() },
    });
  });
  return c.json({ moved: true });
});

app.put('/api/v1/columns/:columnId/cards/order', async (c) => {
  const columnId = c.req.param('columnId');
  const { cardIds } = parseBody(reorderInput, await requestBody(c));
  const userId = c.get('userId');
  await runSerializableTransaction(async (transaction) => {
    const column = await transaction.boardColumn.findFirst({
      where: {
        id: columnId,
        board: { project: { members: { some: { userId } } } },
      },
      select: { id: true },
    });
    if (!column) throw new HTTPException(404, { message: 'Column not found or access denied.' });
    const cards = await transaction.card.findMany({
      where: { columnId },
      select: { id: true },
    });
    if (cards.length !== cardIds.length || cards.some(({ id }) => !cardIds.includes(id))) {
      throw new HTTPException(400, { message: 'The order must include every card in this column exactly once.' });
    }
    await Promise.all(cardIds.map((id, position) =>
      transaction.card.update({
        where: { id },
        data: { position, updatedAt: new Date() },
      })));
  });
  return c.json({ reordered: true });
});

app.delete('/api/v1/cards/:cardId', async (c) => {
  const cardId = c.req.param('cardId');
  const userId = c.get('userId');
  await deleteCardFiles(cardId, userId);
  const deleted = await prisma.card.deleteMany({
    where: {
      id: cardId,
      column: { board: { project: { members: { some: { userId } } } } },
    },
  });
  if (!deleted.count) throw new HTTPException(404, { message: 'Card not found or access denied.' });
  return c.json({ deleted: true });
});

app.post('/api/v1/cards/:cardId/attachments/upload-url', async (c) => {
  const cardId = c.req.param('cardId');
  const userId = c.get('userId');
  await requireCardAccess(cardId, userId);
  const { fileName, contentType, size, legacyId } = parseBody(uploadInput, await requestBody(c));
  const id = legacyId ? legacyAttachmentId(userId, cardId, legacyId) : crypto.randomUUID();
  const objectKey = `${cardId}/${id}`;
  const existing = await prisma.attachment.findUnique({
    where: { id },
    select: { cardId: true, createdBy: true },
  });
  if (existing && (existing.cardId !== cardId || existing.createdBy !== userId)) {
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
  try {
    const saved = await runSerializableTransaction(async (transaction) => {
      const existing = await transaction.attachment.findUnique({
        where: { id },
        select: { cardId: true, createdBy: true },
      });
      if (existing && (existing.cardId !== cardId || existing.createdBy !== userId)) return false;
      if (existing) {
        await transaction.attachment.update({
          where: { id },
          data: { fileName, contentType, sizeBytes: size },
        });
      } else {
        await transaction.attachment.create({
          data: { id, cardId, objectKey, fileName, contentType, sizeBytes: size, createdBy: userId },
        });
      }
      return true;
    });
    if (!saved) throw new HTTPException(409, { message: 'Could not save attachment metadata.' });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new HTTPException(409, { message: 'Could not save attachment metadata.' });
    }
    throw error;
  }
  return c.json({ id }, 201);
});

app.get('/api/v1/attachments/:attachmentId/download-url', async (c) => {
  const attachment = await prisma.attachment.findFirst({
    where: {
      id: c.req.param('attachmentId'),
      card: { column: { board: { project: { members: { some: { userId: c.get('userId') } } } } } },
    },
    select: { objectKey: true, fileName: true, contentType: true },
  });
  if (!attachment) throw new HTTPException(404, { message: 'Attachment not found or access denied.' });
  const downloadUrl = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: attachmentBucket,
      Key: attachment.objectKey,
      ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      ResponseContentType: attachment.contentType,
    }),
    { expiresIn: 60 },
  );
  return c.json({ downloadUrl, expiresIn: 60 });
});

app.delete('/api/v1/attachments/:attachmentId', async (c) => {
  const userId = c.get('userId');
  const attachmentId = c.req.param('attachmentId');
  const attachment = await prisma.attachment.findFirst({
    where: {
      id: attachmentId,
      card: { column: { board: { project: { members: { some: { userId } } } } } },
    },
    select: { objectKey: true },
  });
  if (!attachment) throw new HTTPException(404, { message: 'Attachment not found or access denied.' });
  await s3.send(new DeleteObjectCommand({ Bucket: attachmentBucket, Key: attachment.objectKey }));
  await prisma.attachment.delete({ where: { id: attachmentId } });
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
               'assigneeId', card.assignee_id,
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
