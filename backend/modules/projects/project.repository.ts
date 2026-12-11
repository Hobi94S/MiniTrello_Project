import { prisma } from '../../infrastructure/database';

const projectFields = {
  id: true,
  name: true,
  description: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function findProjectsForMember(userId: string) {
  const projects = await prisma.project.findMany({
    where: { members: { some: { userId } } },
    select: {
      ...projectFields,
      members: { where: { userId }, select: { role: true }, take: 1 },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
  });

  return projects.map(({ members, ...project }) => ({
    id: project.id,
    name: project.name,
    description: project.description,
    created_by: project.createdBy,
    created_at: project.createdAt,
    updated_at: project.updatedAt,
    role: members[0]?.role,
  }));
}

export async function findProjectRole(projectId: string, userId: string) {
  const member = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true },
  });
  return member?.role;
}

export async function createProject(input: {
  projectId: string;
  boardId: string;
  userId: string;
  name: string;
  description: string;
}) {
  const defaults = ['A Fazer', 'Em Andamento', 'Concluído'];

  return prisma.$transaction(async (transaction) => {
    const project = await transaction.project.create({
      data: {
        id: input.projectId,
        name: input.name,
        description: input.description,
        createdBy: input.userId,
      },
      select: projectFields,
    });
    await transaction.projectMember.create({
      data: { projectId: input.projectId, userId: input.userId, role: 'owner' },
    });
    await transaction.board.create({
      data: { id: input.boardId, projectId: input.projectId, title: input.name },
    });
    await transaction.boardColumn.createMany({
      data: defaults.map((title, position) => ({
        id: crypto.randomUUID(),
        boardId: input.boardId,
        title,
        position,
      })),
    });

    return {
      id: project.id,
      name: project.name,
      description: project.description,
      created_by: project.createdBy,
      created_at: project.createdAt,
      updated_at: project.updatedAt,
      role: 'owner',
    };
  });
}

export async function updateProject(input: {
  projectId: string;
  userId: string;
  name?: string;
  description?: string;
}) {
  return prisma.$transaction(async (transaction) => {
    const project = await transaction.project.updateMany({
      where: { id: input.projectId, createdBy: input.userId },
      data: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.description === undefined ? {} : { description: input.description }),
        updatedAt: new Date(),
      },
    });
    if (project.count === 0) return null;

    if (input.name !== undefined) {
      await transaction.board.updateMany({
        where: { projectId: input.projectId },
        data: { title: input.name, updatedAt: new Date() },
      });
    }

    const updated = await transaction.project.findUniqueOrThrow({
      where: { id: input.projectId },
      select: projectFields,
    });
    return {
      id: updated.id,
      name: updated.name,
      description: updated.description,
      created_by: updated.createdBy,
      created_at: updated.createdAt,
      updated_at: updated.updatedAt,
    };
  });
}
