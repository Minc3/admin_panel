import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import {
  createError,
  deleteCookie,
  getCookie,
  getHeader,
  setCookie,
  type H3Event,
} from 'h3';
import {
  getAppOriginConfig,
  getCookieSecureConfig,
  getJwtSecretConfig,
  getTrustProxyConfig,
} from './config';

export const SESSION_COOKIE_BASE_NAME = 'session_id';
export const SESSION_COOKIE_HOST_NAME = '__Host-session_id';
export const SESSION_TTL_SECONDS = 60 * 10;

const JWT_ALGORITHM = 'HS256' as const;
const JWT_ISSUER = 'admin-panel';
const JWT_AUDIENCE = 'admin-panel';
const MAX_REVOKED_TOKENS = 50_000;

// Valid bcrypt hash used for constant-time verification when a user does not exist.
const DUMMY_BCRYPT_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

const BCRYPT_HASH_PATTERN = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

const DISALLOWED_PLACEHOLDER_SECRETS = new Set([
  'replace-with-a-strong-random-secret-at-least-32-chars',
  'change-me',
  'secret',
  'jwt-secret',
  'your-secret-key',
]);

let warnedWeakSecret = false;

// Bounded in-memory token revocation list (jti -> expMs).
const revokedTokens = new Map<string, number>();

export interface SessionPayload {
  username: string;
  jti: string;
  exp: number;
}

function pruneRevokedTokens(now: number): void {
  for (const [jti, expMs] of revokedTokens) {
    if (expMs <= now) {
      revokedTokens.delete(jti);
    }
  }
}

export function clearRevokedTokens(): void {
  revokedTokens.clear();
}

export function isTokenRevoked(jti: string, now = Date.now()): boolean {
  const expMs = revokedTokens.get(jti);
  if (expMs === undefined) {
    return false;
  }
  if (expMs <= now) {
    revokedTokens.delete(jti);
    return false;
  }
  return true;
}

export function revokeTokenByJti(
  jti: string,
  expSeconds: number,
  now = Date.now()
): void {
  const expMs = expSeconds * 1000;
  if (expMs <= now) {
    return;
  }
  if (revokedTokens.size >= MAX_REVOKED_TOKENS) {
    pruneRevokedTokens(now);
    if (revokedTokens.size >= MAX_REVOKED_TOKENS) {
      const oldestKey = revokedTokens.keys().next().value;
      if (oldestKey !== undefined) {
        revokedTokens.delete(oldestKey);
      }
    }
  }
  revokedTokens.set(jti, expMs);
}

export function getSessionCookieName(event?: H3Event): string {
  return getCookieSecureConfig(event)
    ? SESSION_COOKIE_HOST_NAME
    : SESSION_COOKIE_BASE_NAME;
}

export function getJwtSecret(event?: H3Event): string {
  const jwtSecret = getJwtSecretConfig(event);
  if (
    !jwtSecret ||
    DISALLOWED_PLACEHOLDER_SECRETS.has(jwtSecret.toLowerCase())
  ) {
    console.error('Server configuration error: JWT_SECRET is missing or uses a placeholder value.');
    throw createError({
      statusCode: 500,
      statusMessage: 'Server configuration error',
    });
  }

  if (jwtSecret.length < 32) {
    if (process.env.NODE_ENV === 'production') {
      console.error(
        'Server configuration error: JWT_SECRET must be at least 32 characters in production.'
      );
      throw createError({
        statusCode: 500,
        statusMessage: 'Server configuration error',
      });
    }
    if (!warnedWeakSecret) {
      warnedWeakSecret = true;
      console.warn(
        'Security warning: JWT_SECRET is shorter than 32 characters; use a stronger secret.'
      );
    }
  }

  return jwtSecret;
}

export function signSessionToken(username: string, event?: H3Event): string {
  const secret = getJwtSecret(event);
  return jwt.sign({ username }, secret, {
    algorithm: JWT_ALGORITHM,
    expiresIn: SESSION_TTL_SECONDS,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    subject: username,
    jwtid: randomUUID(),
  });
}

export function verifySessionToken(
  token: string,
  event?: H3Event
): SessionPayload {
  const secret = getJwtSecret(event);

  let decoded: string | JwtPayload;
  try {
    decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
  } catch {
    throw createError({
      statusCode: 401,
      statusMessage: 'Invalid credentials',
    });
  }

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.username !== 'string' ||
    decoded.username.length === 0 ||
    typeof decoded.jti !== 'string' ||
    decoded.jti.length === 0 ||
    typeof decoded.exp !== 'number'
  ) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Invalid credentials',
    });
  }

  if (isTokenRevoked(decoded.jti)) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Invalid credentials',
    });
  }

  return {
    username: decoded.username,
    jti: decoded.jti,
    exp: decoded.exp,
  };
}

export function requireSession(event: H3Event): SessionPayload {
  const cookieName = getSessionCookieName(event);
  const cookie = getCookie(event, cookieName);
  if (!cookie) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Invalid credentials',
    });
  }

  return verifySessionToken(cookie, event);
}

export function revokeSessionFromEvent(event: H3Event): void {
  const cookieName = getSessionCookieName(event);
  const cookie = getCookie(event, cookieName);
  if (!cookie) {
    return;
  }

  try {
    const session = verifySessionToken(cookie, event);
    revokeTokenByJti(session.jti, session.exp);
  } catch {
    // Ignore invalid or expired tokens during logout.
  }
}

export function getSessionCookieOptions(event: H3Event) {
  const cookieSecure = getCookieSecureConfig(event);
  return {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: cookieSecure,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}

export function setSessionCookie(event: H3Event, token: string): void {
  const cookieName = getSessionCookieName(event);
  setCookie(event, cookieName, token, getSessionCookieOptions(event));
}

export function clearSessionCookie(event: H3Event): void {
  const cookieSecure = getCookieSecureConfig(event);
  const cookieName = getSessionCookieName(event);
  deleteCookie(event, cookieName, {
    httpOnly: true,
    sameSite: 'strict',
    secure: cookieSecure,
    path: '/',
  });
}

export async function verifyPassword(
  plainTextPassword: string,
  hashedPassword: string | null | undefined
): Promise<boolean> {
  const hasValidHash =
    typeof hashedPassword === 'string' &&
    BCRYPT_HASH_PATTERN.test(hashedPassword);

  const hashToCheck = hasValidHash ? hashedPassword : DUMMY_BCRYPT_HASH;

  try {
    const match = await bcrypt.compare(plainTextPassword, hashToCheck);
    return hasValidHash && match;
  } catch {
    return false;
  }
}

function getRightmostHeaderValue(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts[parts.length - 1];
}

function resolveRequestOriginCandidate(event: H3Event): URL | null {
  const origin = getHeader(event, 'origin');
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  }

  const referer = getHeader(event, 'referer');
  if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return new URL(parsed.origin);
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function assertSameOrigin(event: H3Event): void {
  const secFetchSite = getHeader(event, 'sec-fetch-site')?.toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin') {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
    });
  }

  const requestOrigin = resolveRequestOriginCandidate(event);
  if (!requestOrigin) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
    });
  }

  const configuredOrigin = getAppOriginConfig(event);
  if (configuredOrigin) {
    if (requestOrigin.origin !== configuredOrigin.origin) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
      });
    }
    return;
  }

  const trustProxy = getTrustProxyConfig(event);
  const cookieSecure = getCookieSecureConfig(event);

  const rawHost =
    (trustProxy.enabled
      ? getRightmostHeaderValue(getHeader(event, 'x-forwarded-host'))
      : undefined) || getHeader(event, 'host');

  if (!rawHost) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
    });
  }

  let expectedProtocol: 'http:' | 'https:';
  if (cookieSecure) {
    expectedProtocol = 'https:';
  } else if (trustProxy.enabled) {
    const forwardedProto = getRightmostHeaderValue(
      getHeader(event, 'x-forwarded-proto')
    )?.toLowerCase();
    expectedProtocol = forwardedProto === 'https' ? 'https:' : 'http:';
  } else {
    const socket = event.node.req.socket as { encrypted?: boolean } | undefined;
    expectedProtocol = socket?.encrypted ? 'https:' : 'http:';
  }

  let expectedOrigin: URL;
  try {
    expectedOrigin = new URL(`${expectedProtocol}//${rawHost.trim()}`);
  } catch {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
    });
  }

  if (requestOrigin.origin !== expectedOrigin.origin) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
    });
  }
}
