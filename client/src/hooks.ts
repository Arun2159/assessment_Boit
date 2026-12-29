import type { RunDetail } from '@boit/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, messageOf } from './api.ts';

export type Route = { page: 'case'; id: string } | { page: 'new'; from: string | null } | { page: 'autonomy' } | { page: 'home' };

function parseHash(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?');
  const [section, id] = path.split('/');
  if (section === 'cases' && id) return { page: 'case', id };
  if (section === 'new') return { page: 'new', from: new URLSearchParams(query).get('from') };
  if (section === 'autonomy') return { page: 'autonomy' };
  return { page: 'home' };
}

/** The selected page lives in the address, so a reload or a shared link comes back to it. */
export function useRoute(): Route {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return parseHash(hash);
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  reload: () => void;
}

/** Loads on mount and whenever `key` changes. A late answer to an old key is ignored. */
export function useLoad<T>(key: string, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({ key, data: null, error: null });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let current = true;
    load().then(
      (data) => current && setState({ key, data, error: null }),
      (error: unknown) => current && setState((old) => ({ key, data: old.key === key ? old.data : null, error: messageOf(error) })),
    );
    return () => {
      current = false;
    };
  }, [key, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return state.key === key ? { data: state.data, error: state.error, reload } : { data: null, error: null, reload };
}

export const isActive = (run: Pick<RunDetail, 'status'>): boolean => run.status === 'QUEUED' || run.status === 'RUNNING';

const POLL_MS = 400;

/** Follows a run while the agents are working, and stops once it settles. */
export function useRun(runId: string | null, onSettled: () => void) {
  const [run, setRun] = useState<RunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRun(null);
    setError(null);
    if (!runId) return;
    let stopped = false;
    let wasActive = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const next = await api.run(runId);
        if (stopped) return;
        setRun(next);
        setError(null);
        if (isActive(next)) {
          wasActive = true;
          timer = setTimeout(poll, POLL_MS);
        } else if (wasActive) {
          onSettled();
        }
      } catch (e) {
        if (stopped) return;
        setError(messageOf(e));
        timer = setTimeout(poll, POLL_MS * 5);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [runId, onSettled]);

  return { run: run?.id === runId ? run : null, error, setRun };
}
