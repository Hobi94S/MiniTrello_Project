import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { authClient } from '../lib/backend';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  configured: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function SessionSync({ client, onUser }: {
  client: NonNullable<typeof authClient>;
  onUser: (user: AuthUser | null) => void;
}) {
  const session = client.useSession();
  useEffect(() => {
    if (session.isPending) return;
    const user = session.data?.user;
    onUser(user ? { id: user.id, name: user.name, email: user.email } : null);
  }, [session.data, session.isPending, onUser]);
  return null;
}

function authErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Não foi possível concluir a autenticação.';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(Boolean(authClient));

  const refreshSession = useCallback(async () => {
    if (!authClient) {
      setLoading(false);
      setUser(null);
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await authClient.getSession();
      if (error) throw new Error(error.message);
      const sessionUser = data?.user;
      setUser(sessionUser
        ? { id: sessionUser.id, name: sessionUser.name, email: sessionUser.email }
        : null);
    } catch (error) {
      setUser(null);
      throw new Error(authErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession().catch((error: unknown) => {
      console.error('[auth-session]', error);
    });
  }, [refreshSession]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!authClient) throw new Error('Configure as variáveis do Neon antes de entrar.');
    const { error } = await authClient.signIn.email({ email, password });
    if (error) throw new Error(error.message);
    await refreshSession();
  }, [refreshSession]);

  const signUp = useCallback(async (name: string, email: string, password: string) => {
    if (!authClient) throw new Error('Configure as variáveis do Neon antes de criar a conta.');
    const { error } = await authClient.signUp.email({ name, email, password });
    if (error) throw new Error(error.message);
    await refreshSession();
  }, [refreshSession]);

  const signOut = useCallback(async () => {
    if (!authClient) return;
    const { error } = await authClient.signOut();
    if (error) throw new Error(error.message);
    setUser(null);
    window.location.assign('/entrar');
  }, []);

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      configured: Boolean(authClient),
      signIn,
      signUp,
      signOut,
    }}>
      {children}
      {authClient && <SessionSync client={authClient} onUser={setUser} />}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth deve ser usado dentro de AuthProvider.');
  return context;
}
