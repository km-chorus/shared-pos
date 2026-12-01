import { networkInterfaces } from 'node:os';
import type { Logger } from 'pino';
import type { NetworkStatusDto } from '@pos/shared-types';

/**
 * Whether this computer can reach the internet, checked from the API process (never from the page, and never
 * from the browser's `navigator.onLine`, which only says a network adapter is up).
 *
 * A check asks a few well-known "no content" addresses for a 204 answer, within a short timeout:
 * - no usable network adapter at all                          → offline (no-network);
 * - an adapter is up but nothing answers (Wi-Fi without internet,
 *   DNS down, cable to a dead router)                         → connection-error (no-internet);
 * - something answers, but not with the expected 204 (a hotel
 *   or shop Wi-Fi sign-in page in between)                    → connection-error (captive-portal);
 * - any address answers 204                                   → online.
 *
 * Changes are confirmed before they are announced: a different result is checked again a few seconds later and
 * only a second identical result changes the state, so a connection that flickers does not make the status (or
 * the uploads that follow it) jump back and forth. The very first result is taken as it is.
 */

export const CHECK_INTERVAL_MS = 30_000;
export const RECHECK_MS = 5_000;
export const CHECK_TIMEOUT_MS = 5_000;
export const CONFIRMATIONS = 2;

/** Google's connectivity-check addresses (the same Google that holds the backups). They answer 204, empty. */
export const DEFAULT_TARGETS = ['https://www.gstatic.com/generate_204', 'https://clients3.google.com/generate_204', 'http://connectivitycheck.gstatic.com/generate_204'];

export type ProbeResult = { state: 'online' } | { state: 'offline'; reason: 'no-network' } | { state: 'connection-error'; reason: 'no-internet' | 'captive-portal' };
export type Probe = () => Promise<ProbeResult>;

/** True when some adapter other than loopback has a usable (non link-local) address. */
export function hasNetworkAdapter(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): boolean {
  return Object.values(interfaces).some((addresses) => (addresses ?? []).some((address) => !address.internal && !address.address.startsWith('169.254.') && !address.address.toLowerCase().startsWith('fe80')));
}

/** The real check: adapters first, then the addresses in parallel; the first 204 wins. */
export function httpProbe(options: { targets?: string[]; timeoutMs?: number; adapters?: () => boolean } = {}): Probe {
  const targets = options.targets ?? DEFAULT_TARGETS;
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const adapters = options.adapters ?? (() => hasNetworkAdapter());
  return async () => {
    if (!adapters()) return { state: 'offline', reason: 'no-network' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const attempts = targets.map(async (target) => {
      const response = await fetch(target, { method: 'GET', redirect: 'manual', cache: 'no-store', signal: controller.signal });
      await response.body?.cancel().catch(() => undefined);
      return response.status;
    });
    try {
      const status = await Promise.any(attempts.map((attempt) => attempt.then((code) => (code === 204 ? code : Promise.reject(new AnsweredWrongly())))));
      return status === 204 ? { state: 'online' } : { state: 'connection-error', reason: 'no-internet' };
    } catch {
      // Nothing gave 204. If any address answered at all, something is in the way (a sign-in page).
      const answers = await Promise.allSettled(attempts);
      const answered = answers.some((answer) => answer.status === 'fulfilled');
      return { state: 'connection-error', reason: answered ? 'captive-portal' : 'no-internet' };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
}

class AnsweredWrongly extends Error {}

export interface NetworkMonitorOptions {
  logger: Logger;
  probe?: Probe;
  intervalMs?: number;
  recheckMs?: number;
  confirmations?: number;
  now?: () => Date;
}

type Listener = (status: NetworkStatusDto, previous: NetworkStatusDto) => void;

export class NetworkMonitor {
  private current: NetworkStatusDto = { state: 'checking', reason: null, checkedAt: null, changedAt: null };
  private candidate: { result: ProbeResult; count: number } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private checking: Promise<NetworkStatusDto> | null = null;
  private started = false;
  private readonly listeners = new Set<Listener>();
  private readonly probe: Probe;
  private readonly now: () => Date;

  constructor(private readonly options: NetworkMonitorOptions) {
    this.probe = options.probe ?? httpProbe();
    this.now = options.now ?? (() => new Date());
  }

  status(): NetworkStatusDto {
    return { ...this.current };
  }

  /** Online, as far as uploads are concerned. "Checking" counts: nothing is known to be wrong yet. */
  get online(): boolean {
    return this.current.state === 'online' || this.current.state === 'checking';
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Checks now, then every 30 seconds (sooner while a change is being confirmed). */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.checkNow();
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One check. Concurrent callers share it, so a burst of requests never starts several checks. */
  checkNow(): Promise<NetworkStatusDto> {
    this.checking ??= this.runCheck().finally(() => { this.checking = null; });
    return this.checking;
  }

  private async runCheck(): Promise<NetworkStatusDto> {
    let result: ProbeResult;
    try {
      result = await this.probe();
    } catch {
      result = { state: 'connection-error', reason: 'no-internet' };
    }
    const at = this.now().toISOString();
    this.current = { ...this.current, checkedAt: at };
    let wait = this.options.intervalMs ?? CHECK_INTERVAL_MS;

    if (same(result, this.current)) {
      this.candidate = null;
    } else if (this.current.state === 'checking') {
      this.apply(result, at);
    } else {
      this.candidate = this.candidate && sameResult(this.candidate.result, result) ? { result, count: this.candidate.count + 1 } : { result, count: 1 };
      if (this.candidate.count >= (this.options.confirmations ?? CONFIRMATIONS)) {
        this.apply(result, at);
        this.candidate = null;
      } else {
        wait = this.options.recheckMs ?? RECHECK_MS;
      }
    }
    this.schedule(wait);
    return this.status();
  }

  private apply(result: ProbeResult, at: string): void {
    const previous = this.status();
    this.current = { state: result.state, reason: 'reason' in result ? result.reason : null, checkedAt: at, changedAt: at };
    this.options.logger.info({ network: this.current.state, reason: this.current.reason }, 'Internet connection changed');
    for (const listener of this.listeners) {
      try { listener(this.status(), previous); } catch { /* a listener's problem is not the monitor's */ }
    }
  }

  private schedule(ms: number): void {
    if (!this.started) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.checkNow(); }, ms);
    this.timer.unref();
  }
}

const same = (result: ProbeResult, status: NetworkStatusDto) => result.state === status.state && ('reason' in result ? result.reason : null) === status.reason;
const sameResult = (a: ProbeResult, b: ProbeResult) => a.state === b.state && ('reason' in a ? a.reason : null) === ('reason' in b ? b.reason : null);
