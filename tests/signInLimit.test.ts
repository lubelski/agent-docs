import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';
import { hashPassword } from '../src/server/auth.js';
import { DocStore } from '../src/server/db.js';
import {
  MAX_CONCURRENT_CHECKS,
  SIGN_IN_BURST,
  SIGN_IN_REFILL_MS,
  SignInLimiter,
} from '../src/server/signInLimit.js';

describe('SignInLimiter', () => {
  let now = 0;
  let limiter: SignInLimiter;

  beforeEach(() => {
    now = 1_000_000;
    limiter = new SignInLimiter(() => now);
  });

  function attempt(username: string, succeeded: boolean) {
    const result = limiter.start(username);
    if (result.allowed) result.finish(succeeded);
    return result;
  }

  function useUp(username: string) {
    for (let i = 0; i < SIGN_IN_BURST; i++) expect(attempt(username, false).allowed).toBe(true);
  }

  it('allows a burst of failures, then one more try per refill', () => {
    useUp('will');
    expect(attempt('will', false)).toMatchObject({
      allowed: false,
      reason: 'too-many-failures',
      retryAfterSeconds: SIGN_IN_REFILL_MS / 1000,
    });

    now += SIGN_IN_REFILL_MS - 1000;
    expect(attempt('will', false)).toMatchObject({ allowed: false, retryAfterSeconds: 1 });
    now += 1000;
    expect(attempt('will', false).allowed).toBe(true);
    expect(attempt('will', false).allowed).toBe(false);
  });

  it('never saves up more than one burst', () => {
    attempt('will', false);
    now += SIGN_IN_REFILL_MS * 1000;
    useUp('will');
    expect(attempt('will', false).allowed).toBe(false);
  });

  it('counts usernames separately, and a success resets the count', () => {
    useUp('will');
    expect(attempt('alex', false).allowed).toBe(true);

    now += SIGN_IN_REFILL_MS;
    expect(attempt('will', true).allowed).toBe(true);
    useUp('will');
  });

  it('counts checks that are still running, and limits how many run at once', () => {
    const running = Array.from({ length: MAX_CONCURRENT_CHECKS }, () => limiter.start('will'));
    expect(running.every((r) => r.allowed)).toBe(true);
    expect(limiter.start('alex')).toMatchObject({ allowed: false, reason: 'busy' });
    for (const r of running) if (r.allowed) r.finish(false);

    for (let i = MAX_CONCURRENT_CHECKS; i < SIGN_IN_BURST; i++) expect(attempt('will', false).allowed).toBe(true);
    expect(attempt('will', false).allowed).toBe(false);
  });
});

describe('sign-in over HTTP', () => {
  let store: DocStore;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    store = new DocStore(':memory:');
    store.upsertUser('will', 'Will', hashPassword('right'));
    const { server, hub } = createApp({
      store,
      authConfig: { authDisabled: false, defaultDevUser: 'Will', envAgentName: 'Claude', secureCookie: false },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    closeServer = async () => {
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    };
  });

  afterEach(() => closeServer());

  function signIn(username: string, password: string) {
    return fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  }

  it.each(['will', 'nobody'])('refuses "%s" after too many wrong passwords, and leaves others alone', async (username) => {
    for (let i = 0; i < SIGN_IN_BURST; i++) expect((await signIn(username, 'wrong')).status).toBe(401);

    const refused = await signIn(username, 'right');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(((await refused.json()) as { error: string }).error).toMatch(/^Too many failed sign-ins/);

    if (username !== 'will') expect((await signIn('will', 'right')).status).toBe(200);
  });

  it('refuses extra sign-ins sent at the same moment', async () => {
    const statuses = await Promise.all(Array.from({ length: 30 }, () => signIn('will', 'wrong').then((r) => r.status)));
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(SIGN_IN_BURST);
    expect(new Set(statuses)).toEqual(new Set([401, 429]));
  });
});
