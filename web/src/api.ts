import { useCallback, useEffect, useState } from 'react';
import { storedSession } from './session';

/** Calls `fn` every `ms` milliseconds while the component is mounted. */
export function usePolling(fn: () => void, ms: number) {
  useEffect(() => {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  }, [fn, ms]);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = storedSession()?.token;
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { ...init?.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (res.status === 401) {
    // Expired or revoked: back to the sign-in page.
    sessionStorage.clear();
    window.location.assign('/');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(body?.error ?? `${res.status} ${res.statusText}`, res.status, body);
  }
  return res.json() as Promise<T>;
}

/** An error response from the API. `body` holds the full JSON, e.g. the duplicates on a 409. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
  }
}

export const getJson = <T>(path: string) => request<T>(path);

export const deleteJson = <T>(path: string) => request<T>(path, { method: 'DELETE' });

export const postJson = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Fetches `path` whenever it changes. `null` skips the request. `reload` fetches again. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setError(null);
    getJson<T>(path)
      .then((d) => !cancelled && setData(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [path, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { data, error, loading: !data && !error, reload, setData };
}
