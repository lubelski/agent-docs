import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response, NextFunction } from 'express';
import type { AuthUser } from '../shared/types.js';
import type { DocStore } from './db.js';

export const SESSION_COOKIE_NAME = 'agent_docs_session';

export interface AuthConfig {
  authDisabled: boolean;
  defaultDevUser: string;
  envBearerToken?: string;
  envAgentName: string;
  secureCookie: boolean;
}

const scrypt = promisify<string, string, number, Buffer>(crypto.scrypt);

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/** Runs off the main thread, so other requests are served while it works. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const derived = await scrypt(password, salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateRandomToken(prefix = 'ad_'): string {
  return `${prefix}${crypto.randomBytes(24).toString('base64url')}`;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      // Not valid percent-encoding, so not a cookie this app set.
    }
  }
  return out;
}

export function bootstrapAuthFromEnv(store: DocStore): void {
  const envUser = process.env.AGENT_DOCS_USER?.trim();
  const envPass = process.env.AGENT_DOCS_PASS;
  const envDisplay = process.env.AGENT_DOCS_DISPLAY_NAME?.trim() || envUser;
  if (envUser && envPass) {
    store.upsertUser(envUser, envDisplay || envUser, hashPassword(envPass));
  }
}

export function resolveRequestUser(req: Request, store: DocStore, config: AuthConfig): AuthUser | null {
  if (config.authDisabled) {
    // Allow tests/agents to pass X-Agent-Name to test multi-author behavior in dev mode
    const agentHeader = req.header('x-agent-name')?.trim();
    if (agentHeader) {
      return { username: agentHeader.toLowerCase(), displayName: agentHeader, authorType: 'agent' };
    }
    return {
      username: config.defaultDevUser.toLowerCase(),
      displayName: config.defaultDevUser,
      authorType: 'human',
    };
  }

  // 1. Bearer token (for agents over MCP / HTTP)
  const authHeader = req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const raw = authHeader.slice(7).trim();
    if (raw) {
      if (config.envBearerToken) {
        const a = Buffer.from(raw);
        const b = Buffer.from(config.envBearerToken);
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          const agentName = req.header('x-agent-name')?.trim() || config.envAgentName;
          return { username: agentName.toLowerCase(), displayName: agentName, authorType: 'agent' };
        }
      }
      const tokenRow = store.findApiToken(hashToken(raw));
      if (tokenRow) {
        const agentName = req.header('x-agent-name')?.trim() || tokenRow.authorName;
        return { username: agentName.toLowerCase(), displayName: agentName, authorType: 'agent' };
      }
    }
    return null;
  }

  // 2. Session cookie (for human browser users)
  const cookies = parseCookies(req.header('cookie'));
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  if (sessionToken) {
    const user = store.getSessionUser(hashToken(sessionToken));
    if (user) {
      return {
        username: user.username,
        displayName: user.displayName,
        authorType: 'human',
      };
    }
  }

  return null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: AuthUser;
    }
  }
}

export function requireAuth(store: DocStore, config: AuthConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = resolveRequestUser(req, store, config);
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.authUser = user;
    next();
  };
}

export function setSessionCookie(res: Response, rawToken: string, secure: boolean): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${30 * 86400}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
