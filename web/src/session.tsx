import { createContext, useContext, useState, type ReactNode } from 'react';
import type { Session } from './types';

// The token lives in sessionStorage: it is gone when the tab closes, and other sites cannot read it.
const KEY = 'emblaemr.session';

export function storedSession(): Session | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Session | null;
    const exp = s && JSON.parse(atob(s.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp;
    return s && exp * 1000 > Date.now() ? s : null;
  } catch {
    return null;
  }
}

async function authCall(path: string, body: unknown, token?: string): Promise<Session> {
  const res = await fetch(`/api/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data as Session;
}

interface SessionApi {
  session: Session;
  can: (permission: string) => boolean;
  switchTenant: (tenantId: string) => Promise<void>;
  signOut: () => void;
}

const Ctx = createContext<SessionApi | null>(null);

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}

/** Shows `signIn` until there is a session, then `children`. */
export function SessionProvider({ signIn, children }: {
  signIn: (onSignIn: (email: string, password: string) => Promise<void>) => ReactNode;
  children: ReactNode;
}) {
  const [session, setSession] = useState<Session | null>(storedSession);

  const keep = (s: Session | null) => {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
    setSession(s);
  };

  if (!session) return <>{signIn(async (email, password) => keep(await authCall('login', { email, password })))}</>;

  const api: SessionApi = {
    session,
    can: (p) => session.permissions.includes(p),
    switchTenant: async (tenantId) => {
      keep(await authCall('switch', { tenantId }, session.token));
      // Everything on screen belongs to the old clinic: start over.
      window.location.assign('/');
    },
    signOut: () => {
      keep(null);
      window.location.assign('/');
    },
  };
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}
