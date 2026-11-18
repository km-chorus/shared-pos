import { pathToFileURL } from 'node:url';

/**
 * IPC calls are accepted only from the app's own page in its main frame. Anything else (an iframe, a page
 * the window was somehow navigated to, a devtools-injected frame on another URL) is refused, so the auth
 * channels cannot be driven by content that is not the app.
 */
export function isTrustedRendererUrl(url: string | undefined, trusted: { devServerUrl?: string | undefined; rendererFile: string }): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (trusted.devServerUrl) {
    const dev = new URL(trusted.devServerUrl);
    return parsed.origin === dev.origin && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  }
  const expected = pathToFileURL(trusted.rendererFile);
  return parsed.protocol === 'file:' && decodeURIComponent(parsed.pathname).toLowerCase() === decodeURIComponent(expected.pathname).toLowerCase();
}
