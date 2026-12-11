import { HTTPException } from 'hono/http-exception';
import * as projectRepository from './project.repository';

export function listProjects(userId: string) {
  return projectRepository.findProjectsForMember(userId);
}

export async function createProject(input: {
  userId: string;
  name: string;
  description: string;
}) {
  return projectRepository.createProject({
    ...input,
    projectId: crypto.randomUUID(),
    boardId: crypto.randomUUID(),
  });
}

export async function updateProject(input: {
  projectId: string;
  userId: string;
  name?: string;
  description?: string;
}) {
  const role = await projectRepository.findProjectRole(input.projectId, input.userId);
  if (role !== 'owner') {
    throw new HTTPException(404, { message: 'Project not found or access denied.' });
  }
  const project = await projectRepository.updateProject(input);
  if (!project) {
    throw new HTTPException(404, { message: 'Project not found or access denied.' });
  }
  return project;
}

export function getProjectRole(projectId: string, userId: string) {
  return projectRepository.findProjectRole(projectId, userId);
}
