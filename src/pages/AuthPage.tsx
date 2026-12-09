import { useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { missingBackendVariables } from '../lib/backend';

export function AuthPage() {
  const { configured, loading, user, signIn, signUp } = useAuth();
  const navigate = useNavigate();
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (user) return <Navigate to="/inicio" replace />;
  if (!configured) {
    return (
      <main className="setup-page">
        <div className="auth-panel">
          <p className="eyebrow">CONFIGURAÇÃO NECESSÁRIA</p>
          <h1>Conecte o backend</h1>
          <p>As credenciais e URLs do Neon ainda não foram configuradas neste ambiente.</p>
          <ol>{missingBackendVariables.map((variable) => <li key={variable}><code>{variable}</code></li>)}</ol>
          <p>Veja o passo a passo no README. Não coloque credenciais privadas em variáveis com prefixo <code>VITE_</code>.</p>
        </div>
      </main>
    );
  }
  if (loading) return <main className="setup-page"><p role="status">Verificando sessão…</p></main>;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (creatingAccount) await signUp(name.trim(), email.trim(), password);
      else await signIn(email.trim(), password);
      navigate('/inicio', { replace: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível entrar.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="setup-page">
      <section className="auth-panel" aria-labelledby="auth-title">
        <p className="eyebrow">MINI TRELLO</p>
        <h1 id="auth-title">{creatingAccount ? 'Criar conta' : 'Bem-vindo de volta'}</h1>
        <p>{creatingAccount ? 'Cadastre-se para organizar e compartilhar seus quadros.' : 'Entre para acessar seus projetos e quadros.'}</p>
        <form className="auth-form" onSubmit={onSubmit}>
          {creatingAccount && (
            <label>
              Nome
              <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" required maxLength={100} />
            </label>
          )}
          <label>
            E-mail
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required />
          </label>
          <label>
            Senha
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={creatingAccount ? 'new-password' : 'current-password'} minLength={8} required />
          </label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button type="submit" className="form-save-button" disabled={submitting}>
            {submitting ? 'Aguarde…' : creatingAccount ? 'Criar conta' : 'Entrar'}
          </button>
        </form>
        <button className="auth-switch" onClick={() => { setCreatingAccount(!creatingAccount); setError(null); }}>
          {creatingAccount ? 'Já tem uma conta? Entrar' : 'Ainda não tem conta? Criar conta'}
        </button>
      </section>
    </main>
  );
}
