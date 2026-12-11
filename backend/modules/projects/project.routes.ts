import { Hono } from 'hono';
import { parseBody, requestBody, type ApiEnvironment } from '../../shared/http';
import * as projectService from './project.service';
import { projectInput, projectUpdateInput } from './project.schemas';

const routes = new Hono<ApiEnvironment>();

routes.get('/projects', async (c) => {
  const projects = await projectService.listProjects(c.get('userId'));
  return c.json({ projects });
});

routes.post('/projects', async (c) => {
  const { name, description } = parseBody(projectInput, await requestBody(c));
  const project = await projectService.createProject({
    userId: c.get('userId'),
    name,
    description,
  });
  return c.json({ project }, 201);
});

routes.patch('/projects/:projectId', async (c) => {
  const updates = parseBody(projectUpdateInput, await requestBody(c));
  const project = await projectService.updateProject({
    projectId: c.req.param('projectId'),
    userId: c.get('userId'),
    ...updates,
  });
  return c.json({ project });
});

export default routes;
