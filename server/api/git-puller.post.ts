import { createError, defineEventHandler, setHeader } from 'h3';
import { z } from 'zod';
import { assertSameOrigin, requireSession } from '../utils/auth';
import { getGitPullerUrlsConfig } from '../utils/config';
import { readJsonBody } from '../utils/http';
import { gitPullerRateLimiter } from '../utils/rateLimit';

const SERVER_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const UPSTREAM_TIMEOUT_MS = 15_000;

const GitPullerSchema = z.object({
  server: z
    .string()
    .trim()
    .regex(SERVER_ID_PATTERN, 'Invalid server identifier'),
});

export function buildGitPullerTargetUrl(
  baseUrl: string,
  serverId: string
): string {
  if (!SERVER_ID_PATTERN.test(serverId)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid server identifier',
    });
  }

  const parsedBase = new URL(baseUrl);
  const basePath = parsedBase.pathname.replace(/\/+$/, '');
  const expectedPath = `${basePath}/update/${encodeURIComponent(serverId)}`;
  const target = new URL(expectedPath, parsedBase.origin);

  if (target.origin !== parsedBase.origin || target.pathname !== expectedPath) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid target URL',
    });
  }

  return target.toString();
}

export default defineEventHandler(async (event) => {
  assertSameOrigin(event);

  const session = requireSession(event);

  const rateLimit = gitPullerRateLimiter.check(session.username);
  if (!rateLimit.allowed) {
    setHeader(event, 'Retry-After', rateLimit.retryAfterSeconds);
    throw createError({
      statusCode: 429,
      statusMessage: 'Too many requests',
    });
  }

  const body = await readJsonBody(event);
  const parsedBody = GitPullerSchema.safeParse(body);

  if (!parsedBody.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid server identifier',
    });
  }

  const { server } = parsedBody.data;
  const gitPullerUrls = getGitPullerUrlsConfig(event);

  if (gitPullerUrls.length === 0) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Server configuration error',
    });
  }

  const failureStatuses: number[] = [];

  for (const baseUrl of gitPullerUrls) {
    const targetUrl = buildGitPullerTargetUrl(baseUrl, server);
    try {
      const response = await fetch(targetUrl, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      await response.body?.cancel().catch(() => {});

      if (response.ok) {
        return { statusCode: 200 };
      }

      failureStatuses.push(response.status);
    } catch {
      failureStatuses.push(0);
    }
  }

  console.error('Git puller failed across all configured upstreams:', {
    server,
    failureStatuses,
  });

  throw createError({
    statusCode: 502,
    statusMessage: 'Error pulling from git',
  });
});
