import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useCards } from '../contexts/CardContext';
import { apiRequest } from '../lib/api';
import { uploadLegacyAttachment } from '../lib/attachments';
import { buildLocalImportSnapshot } from '../lib/legacyImport';
import type { LocalImportSnapshot } from '../lib/legacyImport';
import { fetchProjectMembers, memberLabel, useProjectMembers } from '../lib/members';
import type { ProjectMember } from '../lib/members';
import { STORAGE_KEY } from '../types/state';

interface Project {
  id: string;
  name: string;
  description: string;
  role: 'owner' | 'member';
}

interface BoardColumnSummary {
  id: string;
  title: string;
  order: number;
}

function ProjectTaskForm({ project, onClose }: { project: Project; onClose: () => void }) {
  const { addCard, error: cardsError, clearError } = useCards();
  const { user } = useAuth();
  const { members } = useProjectMembers(project.id);
  const [columns, setColumns] = useState<BoardColumnSummary[] | null>(null);
  const [columnId, setColumnId] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const boardPath = `/projetos/${encodeURIComponent(project.id)}`;

  useEffect(() => {
    let active = true;
    clearError();
    apiRequest<{ board: { columns: BoardColumnSummary[] } }>(`/projects/${encodeURIComponent(project.id)}/board`)
      .then(({ board }) => {
        if (!active) return;
        const sorted = [...board.columns].sort((a, b) => a.order - b.order);
        setColumns(sorted);
        setColumnId(sorted[0]?.id ?? '');
      })
      .catch((reason: unknown) => {
        if (active) setLoadError(reason instanceof Error ? reason.message : 'Não foi possível carregar as colunas do quadro.');
      });
    return () => { active = false; };
  }, [project.id, clearError]);

  async function createTask(event: FormEvent) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || !columnId) return;
    setBusy(true);
    setSubmitFailed(false);
    setCreated(null);
    const success = await addCard(columnId, cleanTitle, description.trim(), assigneeId || null);
    setBusy(false);
    if (!success) {
      setSubmitFailed(true);
      return;
    }
    const column = columns?.find((item) => item.id === columnId);
    const assignee = members.find((member) => member.user_id === assigneeId);
    const assigneeText = !assignee ? '' : assignee.user_id === user?.id ? ' e atribuída a você' : ` e atribuída a ${memberLabel(assignee)}`;
    setCreated(`Tarefa "${cleanTitle}" criada em ${column?.title ?? 'quadro'}${assigneeText}.`);
    setTitle('');
    setDescription('');
  }

  const ready = columns !== null && columns.length > 0;

  return (
    <form className="task-form" onSubmit={(event) => void createTask(event)} aria-label={`Nova tarefa em ${project.name}`}>
      {loadError ? <p className="auth-error" role="alert">{loadError}</p>
        : columns === null ? <p className="empty-copy" role="status">Carregando colunas…</p>
        : columns.length === 0 ? (
          <p className="empty-copy">Este quadro ainda não tem colunas. <Link className="task-link" to={boardPath}>Abra o quadro</Link> para criar uma.</p>
        ) : <>
          <label>Título<input value={title} onChange={(event) => setTitle(event.target.value)}
            placeholder="Ex.: Revisar layout da tela inicial" maxLength={200} required autoFocus /></label>
          <label>Descrição<textarea value={description} onChange={(event) => setDescription(event.target.value)}
            placeholder="Detalhes da tarefa (opcional)" maxLength={5000} rows={2} /></label>
          <label>Coluna<select value={columnId} onChange={(event) => setColumnId(event.target.value)}>
            {columns.map((column) => <option key={column.id} value={column.id}>{column.title}</option>)}
          </select></label>
          <label>Responsável<select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>
            <option value="">Sem responsável</option>
            {members.map((member) => (
              <option key={member.user_id} value={member.user_id}>
                {memberLabel(member)}{member.user_id === user?.id ? ' (você)' : ''}
              </option>
            ))}
          </select></label>
        </>}
      {submitFailed && cardsError && <p className="auth-error" role="alert">{cardsError}</p>}
      {created && <p className="task-feedback" role="status">{created} <Link className="task-link" to={boardPath}>Abrir quadro ↗</Link></p>}
      <div className="task-form-actions">
        <button type="button" className="project-action" onClick={onClose}>{created ? 'Fechar' : 'Cancelar'}</button>
        {ready && <button type="submit" className="project-action is-primary" disabled={busy}>{busy ? 'Criando…' : 'Criar tarefa'}</button>}
      </div>
    </form>
  );
}

function ProjectMembers({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadMembers = useCallback(async () => {
    setMembers(await fetchProjectMembers(project.id));
  }, [project.id]);

  async function togglePanel() {
    const next = !open;
    setOpen(next);
    setError(null);
    if (next) {
      try { await loadMembers(); }
      catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível carregar os membros.'); }
    }
  }
  async function invite(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/projects/${encodeURIComponent(project.id)}/members`, { method: 'POST', body: JSON.stringify({ email: email.trim() }) });
      setEmail('');
      await loadMembers();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível convidar esse usuário.'); }
    finally { setBusy(false); }
  }
  async function removeMember(member: ProjectMember) {
    if (!window.confirm(`Remover ${member.email ?? member.user_id} deste projeto? As tarefas atribuídas a essa pessoa ficarão sem responsável.`)) return;
    setError(null);
    try {
      await apiRequest(`/projects/${encodeURIComponent(project.id)}/members/${encodeURIComponent(member.user_id)}`, { method: 'DELETE' });
      await loadMembers();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível remover o membro.'); }
  }

  return (
    <section className="project-members">
      <button className="member-toggle" onClick={() => void togglePanel()} aria-expanded={open}>
        {open ? 'Ocultar membros' : 'Membros e compartilhamento'}
      </button>
      {open && <div className="member-panel">
        {project.role === 'owner' && <form className="invite-form" onSubmit={(event) => void invite(event)}>
          <label>Convidar por e-mail<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
          <button type="submit" disabled={busy}>{busy ? 'Enviando…' : 'Adicionar'}</button>
        </form>}
        {members.length === 0 ? <p className="empty-copy">Nenhum membro cadastrado.</p> : (
          <ul className="member-list">{members.map((member) => <li key={member.user_id}>
            <span>{member.name || member.email || member.user_id} <small>{member.role === 'owner' ? 'Proprietário' : 'Membro'}</small></span>
            {project.role === 'owner' && member.role === 'member' && <button onClick={() => void removeMember(member)} aria-label={`Remover ${member.email ?? member.user_id}`}>Remover</button>}
          </li>)}</ul>
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
      </div>}
    </section>
  );
}
export function ProjectsPage() {
  const { user } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [taskProjectId, setTaskProjectId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localSnapshot, setLocalSnapshot] = useState<LocalImportSnapshot | null>(null);
  const [localSnapshotError, setLocalSnapshotError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    const result = await apiRequest<{ projects: Project[] }>('/projects');
    setProjects(result.projects);
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadProjects().catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível carregar os projetos.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loadProjects]);

  useEffect(() => {
    try { setLocalSnapshot(buildLocalImportSnapshot(window.localStorage.getItem(STORAGE_KEY))); }
    catch (reason) { setLocalSnapshotError(reason instanceof Error ? reason.message : 'Não foi possível ler os dados locais.'); }
  }, []);

  function resetForm() {
    setName('');
    setDescription('');
    setEditingId(null);
  }

  async function saveProject(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = JSON.stringify({ name: name.trim(), description: description.trim() });
      await apiRequest(editingId ? `/projects/${encodeURIComponent(editingId)}` : '/projects', {
        method: editingId ? 'PATCH' : 'POST',
        body,
      });
      resetForm();
      await loadProjects();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível salvar o projeto.'); }
    finally { setBusy(false); }
  }

  async function deleteProject(project: Project) {
    if (!window.confirm(`Excluir o projeto "${project.name}" e todos os seus quadros, cartões e anexos?`)) return;
    setError(null);
    try {
      await apiRequest(`/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
      if (editingId === project.id) resetForm();
      if (taskProjectId === project.id) setTaskProjectId(null);
      await loadProjects();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível excluir o projeto.'); }
  }

  async function importLocalData() {
    if (!localSnapshot?.projects.length) return;
    setImportBusy(true);
    setImportFeedback(null);
    setError(null);
    try {
      await apiRequest('/import/local', { method: 'POST', body: JSON.stringify({ projects: localSnapshot.projects }) });
      await loadProjects();
      const failures: string[] = [];
      for (const job of localSnapshot.attachmentJobs) {
        for (const attachment of job.attachments) {
          try { await uploadLegacyAttachment(job.cardId, attachment); }
          catch (reason) { failures.push(reason instanceof Error ? reason.message : `Falha ao importar "${attachment.name}".`); }
        }
      }
      setImportFeedback(failures.length
        ? `Projetos e cartões importados. ${failures.length} anexo(s) falharam; você pode tentar novamente sem duplicar os dados. ${failures.slice(0, 3).join(' ')}`
        : 'Importação concluída. Os dados locais foram mantidos neste navegador.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível importar os dados locais.'); }
    finally { setImportBusy(false); }
  }

  return (
    <section className="projects-page">
      <header className="page-heading">
        <p className="eyebrow">WORKSPACE</p><h1>Projetos</h1>
        <p>Olá, {user?.name || user?.email}. Seus quadros e projetos compartilhados.</p>
      </header>
      <form className="project-form" onSubmit={(event) => void saveProject(event)}>
        <h2>{editingId ? 'Editar projeto' : 'Novo projeto'}</h2>
        <label>Nome do projeto<input aria-label="Nome do projeto" value={name} onChange={(event) => setName(event.target.value)}
          placeholder="Ex.: Projeto da faculdade" maxLength={100} required /></label>
        <label>Descrição do projeto<textarea aria-label="Descrição do projeto" value={description}
          onChange={(event) => setDescription(event.target.value)} placeholder="Descrição do projeto" maxLength={300} /></label>
        <div className="project-form-actions">
          <button type="submit" disabled={busy}>{busy ? 'Salvando…' : editingId ? 'Salvar alterações' : 'Criar projeto'}</button>
          {editingId && <button type="button" onClick={resetForm}>Cancelar edição</button>}
        </div>
      </form>
      {localSnapshotError && <p className="notice" role="alert">Dados locais não foram importados: {localSnapshotError}</p>}
      {localSnapshot && localSnapshot.projects.length > 0 && <section className="local-import">
        <div><h2>Dados encontrados neste navegador</h2>
          <p>{localSnapshot.projects.length} projeto(s) e {localSnapshot.attachmentJobs.reduce((total, job) => total + job.attachments.length, 0)} anexo(s). A importação pode ser repetida com segurança; os dados locais não serão apagados.</p></div>
        <button type="button" onClick={() => void importLocalData()} disabled={importBusy}>{importBusy ? 'Importando…' : 'Importar dados locais'}</button>
      </section>}
      {importFeedback && <p className="notice" role="status">{importFeedback}</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      {loading ? <p role="status">Carregando projetos…</p> : projects.length === 0 ? (
        <div className="board-empty"><p>Você ainda não participa de projetos.</p></div>
      ) : <ul className="project-list">{projects.map((project) => <li className="project-item" key={project.id}>
        <div className="project-item-heading">
          <Link to={`/projetos/${encodeURIComponent(project.id)}`} className="project-board-link">
            <span className="project-role">{project.role === 'owner' ? 'PROPRIETÁRIO' : 'COMPARTILHADO'}</span>
            <h2>{project.name}</h2><span aria-hidden="true">↗</span>
          </Link>
          {project.description && <p>{project.description}</p>}
        </div>
        <div className="project-actions">
          <button type="button" className="project-action is-primary" aria-expanded={taskProjectId === project.id}
            onClick={() => setTaskProjectId((current) => current === project.id ? null : project.id)}>+ Nova tarefa</button>
          {project.role === 'owner' && <>
            <button type="button" className="project-action"
              onClick={() => { setEditingId(project.id); setName(project.name); setDescription(project.description); }}>Editar</button>
            <button type="button" className="project-action is-danger" onClick={() => void deleteProject(project)}>Excluir</button>
          </>}
        </div>
        {taskProjectId === project.id && <ProjectTaskForm project={project} onClose={() => setTaskProjectId(null)} />}
        <ProjectMembers project={project} />
      </li>)}</ul>}
    </section>
  );
}
