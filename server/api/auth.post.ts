import { createError, defineEventHandler, isError, setHeader } from 'h3';
import { z } from 'zod';
import {
  assertSameOrigin,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
} from '../utils/auth';
import { getTrustProxyConfig } from '../utils/config';
import { executeQuery } from '../utils/db';
import { readJsonBody } from '../utils/http';
import {
  authAccountRateLimiter,
  authGlobalAccountRateLimiter,
  authIpRateLimiter,
  getClientIp,
} from '../utils/rateLimit';

const AuthSchema = z.object({
  username: z.string().trim().min(1).max(255).toLowerCase(),
  password: z.string().min(1).max(128),
});

interface UserAuthRow {
  username: string;
  email?: string | null;
  password: string;
}

const SELECT_BY_EMAIL_SQL =
  'SELECT username, email, password FROM users WHERE email = ? LIMIT 1';
const SELECT_BY_USERNAME_SQL =
  'SELECT username, password FROM users WHERE username = ? LIMIT 1';

export default defineEventHandler(async (event) => {
  assertSameOrigin(event);

  const trustProxy = getTrustProxyConfig(event);
  const clientIp = getClientIp(event, trustProxy);

  const ipLimit = authIpRateLimiter.check(clientIp);
  if (!ipLimit.allowed) {
    setHeader(event, 'Retry-After', ipLimit.retryAfterSeconds);
    throw createError({
      statusCode: 429,
      statusMessage: 'Too many requests',
    });
  }

  const body = await readJsonBody(event);
  const parsedBody = AuthSchema.safeParse(body);

  if (!parsedBody.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid input',
    });
  }

  const { username, password } = parsedBody.data;
  const accountKey = `${clientIp}:${username}`;
  const accountLimit = authAccountRateLimiter.check(accountKey);
  if (!accountLimit.allowed) {
    setHeader(event, 'Retry-After', accountLimit.retryAfterSeconds);
    throw createError({
      statusCode: 429,
      statusMessage: 'Too many requests',
    });
  }

  const globalAccountLimit = authGlobalAccountRateLimiter.check(username);
  if (!globalAccountLimit.allowed) {
    setHeader(event, 'Retry-After', globalAccountLimit.retryAfterSeconds);
    throw createError({
      statusCode: 429,
      statusMessage: 'Too many requests',
    });
  }

  try {
    const isEmail = username.includes('@');
    const query = isEmail ? SELECT_BY_EMAIL_SQL : SELECT_BY_USERNAME_SQL;

    const users = await executeQuery<UserAuthRow[]>(query, [username], event);
    const row = Array.isArray(users) && users.length > 0 ? users[0] : null;

    // Enforce exact code-point equality after trimming/lowercasing so MariaDB
    // accent-insensitive collations cannot be abused to bypass per-account rate limits.
    const matchedIdentifier = isEmail ? row?.email : row?.username;
    const isExactMatch =
      typeof matchedIdentifier === 'string' &&
      matchedIdentifier.trim().toLowerCase() === username &&
      typeof row?.username === 'string' &&
      row.username.trim().length > 0;

    const passwordHash = isExactMatch ? row?.password : null;
    const isValid = await verifyPassword(password, passwordHash);

    if (!isValid || !isExactMatch || !row) {
      throw createError({
        statusCode: 401,
        statusMessage: 'Invalid credentials',
      });
    }

    const canonicalUsername = row.username.trim().toLowerCase();
    const token = signSessionToken(canonicalUsername, event);
    authAccountRateLimiter.reset(accountKey);
    authGlobalAccountRateLimiter.reset(username);
    if (canonicalUsername !== username) {
      authGlobalAccountRateLimiter.reset(canonicalUsername);
    }
    setSessionCookie(event, token);

    return {
      statusCode: 200,
      username: canonicalUsername,
    };
  } catch (error) {
    if (isError(error)) {
      throw error;
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('Authentication error:', message);
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal server error',
    });
  }
});
