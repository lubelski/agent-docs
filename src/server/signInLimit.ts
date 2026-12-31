import crypto from 'node:crypto';

/** Wrong passwords allowed in a row for one username before it has to wait. */
export const SIGN_IN_BURST = 10;
/** After that, one more try is allowed each time this passes. */
export const SIGN_IN_REFILL_MS = 60_000;
/**
 * Password checks run on Node's shared pool of four threads, which also reads files.
 * Using at most two leaves room for everything else.
 */
export const MAX_CONCURRENT_CHECKS = 2;
/** Bounds memory. Checks are too slow to fill this before the oldest entries have refilled. */
const MAX_TRACKED_USERNAMES = 50_000;

export type SignInAttempt =
  | { allowed: true; finish: (succeeded: boolean) => void }
  | { allowed: false; reason: 'busy' | 'too-many-failures'; retryAfterSeconds: number };

/**
 * Limits password guessing per username, known or not, so the answer does not reveal which
 * usernames exist. It does not use the client's address: behind a proxy, every caller has
 * the proxy's address unless a forwarded header is trusted.
 * Held in memory, so a restart clears it.
 */
export class SignInLimiter {
  // When each username will have all its tries back. Least recently used first.
  private readonly refilledAt = new Map<string, number>();
  private running = 0;

  constructor(private readonly now: () => number = Date.now) {}

  start(username: string): SignInAttempt {
    if (this.running >= MAX_CONCURRENT_CHECKS) {
      return { allowed: false, reason: 'busy', retryAfterSeconds: 1 };
    }

    // Hashed so that a very long username takes no more memory than a short one.
    const key = crypto.createHash('sha256').update(username).digest('base64');
    const now = this.now();
    const refilledAt = Math.max(now, this.refilledAt.get(key) ?? 0) + SIGN_IN_REFILL_MS;
    const waitMs = refilledAt - now - SIGN_IN_BURST * SIGN_IN_REFILL_MS;
    if (waitMs > 0) {
      return { allowed: false, reason: 'too-many-failures', retryAfterSeconds: Math.ceil(waitMs / 1000) };
    }

    // Counted before the check runs, so guesses sent at the same time all count.
    this.refilledAt.delete(key);
    this.refilledAt.set(key, refilledAt);
    if (this.refilledAt.size > MAX_TRACKED_USERNAMES) {
      this.refilledAt.delete(this.refilledAt.keys().next().value!);
    }

    this.running += 1;
    return {
      allowed: true,
      finish: (succeeded) => {
        this.running -= 1;
        if (succeeded) this.refilledAt.delete(key);
      },
    };
  }
}
