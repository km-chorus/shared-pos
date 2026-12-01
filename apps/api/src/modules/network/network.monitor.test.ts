import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../../test/helpers.js';
import { hasNetworkAdapter, httpProbe, NetworkMonitor, type ProbeResult } from './network.monitor.js';

/** A probe whose answer the test sets, counting how often it was asked. */
function scripted(initial: ProbeResult) {
  const probe = Object.assign(async () => { probe.calls += 1; return probe.result; }, { result: initial, calls: 0 });
  return probe;
}
const ONLINE: ProbeResult = { state: 'online' };
const NO_NETWORK: ProbeResult = { state: 'offline', reason: 'no-network' };
const NO_INTERNET: ProbeResult = { state: 'connection-error', reason: 'no-internet' };

function monitor(probe: ReturnType<typeof scripted>) {
  const network = new NetworkMonitor({ logger: silentLogger, probe, intervalMs: 60_000, recheckMs: 60_000 });
  const changes: string[] = [];
  network.onChange((status) => changes.push(status.reason ? `${status.state}:${status.reason}` : status.state));
  return { network, changes };
}

describe('network monitor: what the state says', () => {
  it('starts as "checking", then takes the first result as it is (internet available)', async () => {
    const { network, changes } = monitor(scripted(ONLINE));
    expect(network.status().state).toBe('checking');
    await network.checkNow();
    expect(network.status()).toMatchObject({ state: 'online', reason: null });
    expect(network.status().checkedAt).not.toBeNull();
    expect(changes).toEqual(['online']);
    expect(network.online).toBe(true);
  });

  it('starts without internet: no network adapter is "offline"', async () => {
    const { network, changes } = monitor(scripted(NO_NETWORK));
    await network.checkNow();
    expect(network.status()).toMatchObject({ state: 'offline', reason: 'no-network' });
    expect(network.online).toBe(false);
    expect(changes).toEqual(['offline:no-network']);
  });

  it('tells "Wi-Fi connected but no internet" apart from no network at all', async () => {
    const { network } = monitor(scripted(NO_INTERNET));
    await network.checkNow();
    expect(network.status()).toMatchObject({ state: 'connection-error', reason: 'no-internet' });
    expect(network.online).toBe(false);
  });

  it('notices the internet going away while running, after confirming it', async () => {
    const probe = scripted(ONLINE);
    const { network, changes } = monitor(probe);
    await network.checkNow();
    probe.result = NO_INTERNET;
    await network.checkNow();
    expect(network.status().state).toBe('online'); // one failed check is not enough
    await network.checkNow();
    expect(network.status().state).toBe('connection-error');
    expect(changes).toEqual(['online', 'connection-error:no-internet']);
  });

  it('notices the internet coming back, after confirming it', async () => {
    const probe = scripted(NO_NETWORK);
    const { network, changes } = monitor(probe);
    await network.checkNow();
    probe.result = ONLINE;
    await network.checkNow();
    expect(network.status().state).toBe('offline');
    await network.checkNow();
    expect(network.status().state).toBe('online');
    expect(changes).toEqual(['offline:no-network', 'online']);
  });

  it('ignores a connection that flickers: no state change, no event', async () => {
    const probe = scripted(ONLINE);
    const { network, changes } = monitor(probe);
    await network.checkNow();
    for (const result of [NO_INTERNET, ONLINE, NO_NETWORK, ONLINE, NO_INTERNET, ONLINE]) {
      probe.result = result;
      await network.checkNow();
    }
    expect(network.status().state).toBe('online');
    expect(changes).toEqual(['online']);
  });

  it('runs one check at a time: a burst of requests shares it', async () => {
    let release!: () => void;
    let calls = 0;
    const network = new NetworkMonitor({ logger: silentLogger, probe: () => { calls += 1; return new Promise<ProbeResult>((resolve) => { release = () => resolve(ONLINE); }); } });
    const checks = [network.checkNow(), network.checkNow(), network.checkNow()];
    release();
    await Promise.all(checks);
    expect(calls).toBe(1);
  });

  it('treats a probe that throws as no internet, never as online', async () => {
    const network = new NetworkMonitor({ logger: silentLogger, probe: () => Promise.reject(new Error('boom')) });
    await network.checkNow();
    expect(network.status().state).toBe('connection-error');
  });

  it('checks on start and again on its own every interval, sooner while confirming a change', async () => {
    const probe = scripted(ONLINE);
    const network = new NetworkMonitor({ logger: silentLogger, probe, intervalMs: 40, recheckMs: 10 });
    network.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const afterOnline = probe.calls;
    expect(afterOnline).toBeGreaterThanOrEqual(3);
    probe.result = NO_INTERNET;
    await new Promise((resolve) => setTimeout(resolve, 120));
    network.stop();
    expect(network.status().state).toBe('connection-error');
    const stoppedAt = probe.calls;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(probe.calls).toBe(stoppedAt);
  });
});

describe('network monitor: the real check (local stand-ins for the internet)', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  });
  async function serve(handler: (respond: (status: number, body?: string) => void) => void): Promise<string> {
    const server = createServer((_request, response) => handler((status, body) => { response.writeHead(status, { 'content-type': 'text/html' }); response.end(body ?? ''); }));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/generate_204`;
  }
  const closedPort = async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    await new Promise((resolve) => server.close(resolve));
    return `http://127.0.0.1:${port}/generate_204`;
  };

  it('online when an address answers 204, even if another is down', async () => {
    const probe = httpProbe({ targets: [await closedPort(), await serve((respond) => respond(204))], adapters: () => true });
    expect(await probe()).toEqual({ state: 'online' });
  });

  it('a sign-in page in the way (200 with a page, or a redirect) is a captive portal, not internet', async () => {
    const page = await serve((respond) => respond(200, '<html>Sign in to Shop Wi-Fi</html>'));
    expect(await httpProbe({ targets: [page], adapters: () => true })()).toEqual({ state: 'connection-error', reason: 'captive-portal' });
    const redirect = await serve((respond) => respond(302));
    expect(await httpProbe({ targets: [redirect], adapters: () => true })()).toEqual({ state: 'connection-error', reason: 'captive-portal' });
  });

  it('adapter up but nothing answers: no internet', async () => {
    expect(await httpProbe({ targets: [await closedPort()], adapters: () => true })()).toEqual({ state: 'connection-error', reason: 'no-internet' });
  });

  it('gives up after the timeout when the address never answers, and does not hang', async () => {
    const silent = await serve(() => undefined);
    const started = Date.now();
    expect(await httpProbe({ targets: [silent], timeoutMs: 300, adapters: () => true })()).toEqual({ state: 'connection-error', reason: 'no-internet' });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('no network adapter: offline, without trying the internet', async () => {
    let asked = false;
    const target = await serve((respond) => { asked = true; respond(204); });
    expect(await httpProbe({ targets: [target], adapters: () => false })()).toEqual({ state: 'offline', reason: 'no-network' });
    expect(asked).toBe(false);
  });

  it('ignores loopback and self-assigned (169.254) addresses when looking for an adapter', () => {
    const loopback = { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: null } as const;
    const selfAssigned = { address: '169.254.10.20', netmask: '255.255.0.0', family: 'IPv4', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: null } as const;
    const real = { address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: null } as const;
    expect(hasNetworkAdapter({ lo: [loopback], wifi: [selfAssigned] })).toBe(false);
    expect(hasNetworkAdapter({ lo: [loopback], wifi: [real] })).toBe(true);
  });
});
