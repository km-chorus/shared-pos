/**
 * A tiny signal from API calls to the sign-in gate: when any call finds the session has ended (idle
 * timeout, maximum length, restart), the gate returns to the sign-in screen. No token is involved; the
 * token lives only in Electron's main process.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onSessionEnded(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifySessionEnded(): void {
  for (const listener of [...listeners]) listener();
}
