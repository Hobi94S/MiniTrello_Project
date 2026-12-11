import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { apiRequest } from '../lib/api';
import type { AssignedTask } from '../types/cards';
import { formatDateTime } from '../types/details';

interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  role: 'owner' | 'member';
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

function boardPath(projectId: string, cardId?: string) {
  const path = `/projetos/${encodeURIComponent(projectId)}`;
  return cardId ? `${path}?cartao=${encodeURIComponent(cardId)}` : path;
}

export function HomePage() {
  const { user } = useAuth();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [tasks, setTasks] = useState<AssignedTask[]>([]);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Os projetos continuam visíveis mesmo que a lista de tarefas falhe.
  const load = useCallback(async () => {
    const [projectResult, taskResult] = await Promise.allSettled([
      apiRequest<{ projects: ProjectSummary[] }>('/projects'),
      apiRequest<{ tasks: AssignedTask[] }>('/me/tasks'),
    ]);
    if (projectResult.status === 'rejected') throw projectResult.reason;
    return {
      projects: projectResult.value.projects,
      tasks: taskResult.status === 'fulfilled' ? taskResult.value.tasks : [],
      tasksError: taskResult.status === 'rejected'
        ? (taskResult.reason instanceof Error ? taskResult.reason.message : 'Não foi possível carregar suas tarefas.')
        : null,
    };
  }, []);

  const refresh = useCallback(() => {
    let active = true;
    setRefreshing(true);
    setError(null);
    load()
      .then((result) => {
        if (!active) return;
        setProjects(result.projects);
        setTasks(result.tasks);
        setTasksError(result.tasksError);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível carregar a visão geral.');
      })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [load]);

  useEffect(() => refresh(), [refresh]);

  const tasksByProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) counts.set(task.projectId, (counts.get(task.projectId) ?? 0) + 1);
    return counts;
  }, [tasks]);

  const firstName = (user?.name || user?.email || '').split(/[\s@]/)[0];
  const loading = projects === null;

  return (
    <section className="home-page">
      <header className="page-heading home-heading">
        <div>
          <p className="eyebrow">VISÃO GERAL</p>
          <h1>{firstName ? `Olá, ${firstName}.` : 'Olá.'}</h1>
          <p>Seus projetos e as tarefas atribuídas a você.</p>
        </div>
        <button type="button" className="project-action" onClick={() => { refresh(); }} disabled={refreshing}>
          {refreshing ? 'Atualizando…' : 'Atualizar'}
        </button>
      </header>

      {error && <p className="notice" role="alert">{error}</p>}

      {loading ? (!error && <p role="status">Carregando visão geral…</p>) : <>
        <section className="home-section" aria-labelledby="home-tasks-heading">
          <div className="home-section-heading">
            <h2 id="home-tasks-heading">Minhas tarefas</h2>
            {!tasksError && <span className="home-count">{plural(tasks.length, 'tarefa', 'tarefas')}</span>}
          </div>
          {tasksError ? (
            <p className="notice" role="alert">Não foi possível carregar suas tarefas: {tasksError}</p>
          ) : tasks.length === 0 ? (
            <p className="home-empty">
              Nenhuma tarefa atribuída a você ainda. Abra um cartão no quadro e use <strong>Atribuir a mim</strong>,
              ou escolha um responsável ao criar uma tarefa em <Link className="task-link" to="/projetos">Projetos</Link>.
            </p>
          ) : (
            <ul className="home-task-list">
              {tasks.map((task) => (
                <li key={task.id}>
                  <Link className="home-task" to={boardPath(task.projectId, task.id)}>
                    <span className="home-task-status">{task.columnTitle}</span>
                    <span className="home-task-main">
                      <strong>{task.title}</strong>
                      {task.description && <small>{task.description}</small>}
                    </span>
                    <span className="home-task-meta">
                      <span>{task.projectName}</span>
                      <time dateTime={task.updatedAt}>Atualizada em {formatDateTime(task.updatedAt)}</time>
                    </span>
                    <span className="home-task-arrow" aria-hidden="true">↗</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="home-section" aria-labelledby="home-projects-heading">
          <div className="home-section-heading">
            <h2 id="home-projects-heading">Projetos</h2>
            <span className="home-count">{plural(projects.length, 'projeto', 'projetos')}</span>
            <Link className="task-link home-manage" to="/projetos">Gerenciar projetos →</Link>
          </div>
          {projects.length === 0 ? (
            <p className="home-empty">
              Você ainda não participa de projetos. <Link className="task-link" to="/projetos">Crie o primeiro</Link>.
            </p>
          ) : (
            <ul className="home-project-list">
              {projects.map((project) => {
                const count = tasksByProject.get(project.id) ?? 0;
                return (
                  <li key={project.id}>
                    <Link className="home-project" to={boardPath(project.id)}>
                      <span className="project-role">{project.role === 'owner' ? 'PROPRIETÁRIO' : 'COMPARTILHADO'}</span>
                      <strong>{project.name}</strong>
                      {project.description && <small>{project.description}</small>}
                      <span className={`home-project-count${count > 0 ? ' has-tasks' : ''}`}>
                        {count > 0 ? `${plural(count, 'tarefa sua', 'tarefas suas')}` : 'Nenhuma tarefa sua'}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </>}
    </section>
  );
}
