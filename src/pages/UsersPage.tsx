import { useAuth } from '../contexts/AuthContext';

export function UsersPage() {
  const { user } = useAuth();
  return (
    <section className="integration-page">
      <header className="page-heading">
        <p className="eyebrow">CONTA</p>
        <h1>Usuários</h1>
      </header>
      <div className="integration-content">
        <h2>{user?.name}</h2>
        <p>{user?.email}</p>
        <p>Convide outras contas para seus projetos em “Membros e compartilhamento”.</p>
      </div>
    </section>
  );
}
