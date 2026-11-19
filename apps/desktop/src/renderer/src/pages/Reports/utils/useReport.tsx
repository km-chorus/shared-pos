import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { ApiResult } from '../../../api/productsApi.js';

/**
 * Loads one report from the service whenever its filters (`key`) change. While new figures load, the
 * previous ones stay on screen marked as updating, so the page never flashes empty.
 */
export function useReport<T>(load: () => Promise<ApiResult<T>>, key: string) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    void load().then((result) => {
      if (!current) return;
      setState((previous) => (result.ok ? { data: result.data, error: null, loading: false } : { data: previous.data, error: result.failure.message, loading: false }));
    });
    return () => { current = false; };
  }, [key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, retry: () => setAttempt((value) => value + 1) };
}

/** Loading and error states for a report section. */
export function ReportStatus({ loading, error, retry, what }: { loading: boolean; error: string | null; retry: () => void; what: string }) {
  if (error) {
    return (
      <div className="list-error report-error" role="alert">
        <p>The {what} could not be loaded. {error}</p>
        <button className="button" type="button" onClick={retry}><RefreshCw size={15} aria-hidden="true" />Try again</button>
      </div>
    );
  }
  return loading ? <p className="report-empty" role="status">Loading the {what}…</p> : null;
}
