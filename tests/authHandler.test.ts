import bcrypt from 'bcryptjs';
import { createEvent } from 'h3';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/utils/db', () => ({
  executeQuery: vi.fn(),
}));

import { executeQuery } from '../server/utils/db';
import authHandler from '../server/api/auth.post';
import sessionHandler from '../server/api/session.get';
import logoutHandler from '../server/api/logout.post';
import { clearRevokedTokens } from '../server/utils/auth';
import {
  authAccountRateLimiter,
  authGlobalAccountRateLimiter,
  authIpRateLimiter,
} from '../server/utils/rateLimit';

const executeQueryMock = vi.mocked(executeQuery);

function makeEvent(
  method: string,
  url: string,
  body?: string,
  headers: Record<string, string> = {},
  remoteAddress = '127.0.0.1'
) {
  const socket = new Socket();
  Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = url;
  const buf = body !== undefined ? Buffer.from(body, 'utf8') : undefined;
  req.headers = {
    host: 'admin.example.com',
    origin: 'https://admin.example.com',
    ...(buf !== undefined
      ? {
          'content-type': 'application/json',
          'content-length': String(buf.length),
        }
      : {}),
    ...headers,
  };
  if (buf !== undefined) {
    req.push(buf);
    req.push(null);
  }
  const res = new ServerResponse(req);
  return { event: createEvent(req, res), res };
}

describe('auth / session / logout API handlers', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.JWT_SECRET = '0123456789abcdef0123456789abcdef';
    process.env.COOKIE_SECURE = 'true';
    process.env.TRUST_PROXY = 'false';
    delete process.env.APP_ORIGIN;
    authIpRateLimiter.clear();
    authAccountRateLimiter.clear();
    authGlobalAccountRateLimiter.clear();
    clearRevokedTokens();
    executeQueryMock.mockReset();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    clearRevokedTokens();
  });

  it('authenticates valid username, verifies session, and revokes token on logout', async () => {
    const hash = await bcrypt.hash('secret-pass', 4);
    executeQueryMock.mockResolvedValueOnce([
      { username: 'Alice', password: hash },
    ]);

    const { event, res } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: ' Alice ', password: 'secret-pass' })
    );
    const authRes = await authHandler(event);
    expect(authRes).toEqual({ statusCode: 200, username: 'alice' });
    expect(executeQueryMock).toHaveBeenCalledWith(
      'SELECT username, password FROM users WHERE username = ? LIMIT 1',
      ['alice'],
      event
    );

    const setCookie = String(res.getHeader('set-cookie'));
    const cookiePair = setCookie.split(';')[0]!;
    expect(cookiePair).toMatch(/^__Host-session_id=/);

    const { event: sessionEvent } = makeEvent('GET', '/api/session', undefined, {
      cookie: cookiePair,
    });
    expect(await sessionHandler(sessionEvent)).toEqual({
      statusCode: 200,
      username: 'alice',
    });

    const { event: logoutEvent, res: logoutRes } = makeEvent(
      'POST',
      '/api/logout',
      undefined,
      { cookie: cookiePair }
    );
    expect(await logoutHandler(logoutEvent)).toEqual({ statusCode: 200 });
    expect(String(logoutRes.getHeader('set-cookie'))).toContain(
      '__Host-session_id=;'
    );

    // Reusing the logged-out JWT cookie must be rejected with 401.
    const { event: replaySessionEvent } = makeEvent(
      'GET',
      '/api/session',
      undefined,
      { cookie: cookiePair }
    );
    expect(() => sessionHandler(replaySessionEvent)).toThrow();
  });

  it('rejects cross-origin logout requests with 403', () => {
    const { event } = makeEvent('POST', '/api/logout', undefined, {
      origin: 'https://evil.example.com',
    });
    expect(() => logoutHandler(event)).toThrow();
  });

  it('queries email column when identifier contains @ and signs JWT with canonical DB username', async () => {
    const hash = await bcrypt.hash('secret-pass', 4);
    executeQueryMock.mockResolvedValueOnce([
      { username: 'alice', email: 'alice@example.com', password: hash },
    ]);

    const { event, res } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'Alice@Example.com', password: 'secret-pass' })
    );
    const authRes = await authHandler(event);
    expect(authRes).toEqual({ statusCode: 200, username: 'alice' });
    expect(executeQueryMock).toHaveBeenCalledWith(
      'SELECT username, email, password FROM users WHERE email = ? LIMIT 1',
      ['alice@example.com'],
      event
    );

    const cookiePair = String(res.getHeader('set-cookie')).split(';')[0]!;
    const { event: sessionEvent } = makeEvent('GET', '/api/session', undefined, {
      cookie: cookiePair,
    });
    expect(await sessionHandler(sessionEvent)).toEqual({
      statusCode: 200,
      username: 'alice',
    });
  });

  it('rejects collation-equivalent diacritic username mismatches with 401', async () => {
    const hash = await bcrypt.hash('secret-pass', 4);
    // Simulate MariaDB accent-insensitive collation returning "alice" for "álice"
    executeQueryMock.mockResolvedValueOnce([
      { username: 'alice', password: hash },
    ]);

    const { event } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'álice', password: 'secret-pass' })
    );
    await expect(authHandler(event)).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it('returns 401 for nonexistent users and wrong passwords', async () => {
    executeQueryMock.mockResolvedValueOnce([]);
    const { event: missingUserEvent } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'nobody', password: 'wrong' })
    );
    await expect(authHandler(missingUserEvent)).rejects.toMatchObject({
      statusCode: 401,
    });

    const hash = await bcrypt.hash('real-pass', 4);
    executeQueryMock.mockResolvedValueOnce([
      { username: 'alice', password: hash },
    ]);
    const { event: wrongPassEvent } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'alice', password: 'wrong' })
    );
    await expect(authHandler(wrongPassEvent)).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it('does not leak database error messages on 500 failures', async () => {
    executeQueryMock.mockRejectedValueOnce(
      new Error('ER_ACCESS_DENIED_ERROR: Access denied for user root@10.0.0.1')
    );
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { event } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'alice', password: 'password' })
    );

    await expect(authHandler(event)).rejects.toMatchObject({
      statusCode: 500,
      statusMessage: 'Internal server error',
    });
    consoleSpy.mockRestore();
  });

  it('enforces per-IP+account, global per-account, and per-IP rate limits, and resets on success', async () => {
    const hash = await bcrypt.hash('good-pass', 4);
    executeQueryMock.mockResolvedValue([{ username: 'alice', password: hash }]);

    // 4 failed attempts then 1 successful login resets account limit
    for (let i = 0; i < 4; i++) {
      const { event } = makeEvent(
        'POST',
        '/api/auth',
        JSON.stringify({ username: 'alice', password: 'wrong' })
      );
      await expect(authHandler(event)).rejects.toMatchObject({
        statusCode: 401,
      });
    }

    const { event: successEv } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'alice', password: 'good-pass' })
    );
    await expect(authHandler(successEv)).resolves.toEqual({
      statusCode: 200,
      username: 'alice',
    });

    // Distributed brute force across distinct IPs hits global account limit (15)
    executeQueryMock.mockResolvedValue([{ username: 'bob', password: hash }]);
    for (let i = 0; i < 15; i++) {
      const { event } = makeEvent(
        'POST',
        '/api/auth',
        JSON.stringify({ username: 'bob', password: 'wrong' }),
        {},
        `198.51.100.${i + 1}`
      );
      await expect(authHandler(event)).rejects.toMatchObject({
        statusCode: 401,
      });
    }

    const { event: blockedGlobal, res: blockedRes } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'bob', password: 'wrong' }),
      {},
      '198.51.100.99'
    );
    await expect(authHandler(blockedGlobal)).rejects.toMatchObject({
      statusCode: 429,
    });
    expect(Number(blockedRes.getHeader('retry-after'))).toBeGreaterThan(0);

    // Per-IP limit across distinct usernames (20)
    executeQueryMock.mockResolvedValue([]);
    for (let i = 0; i < 20; i++) {
      const { event } = makeEvent(
        'POST',
        '/api/auth',
        JSON.stringify({ username: `user-${i}`, password: 'wrong' }),
        {},
        '203.0.113.50'
      );
      await expect(authHandler(event)).rejects.toMatchObject({
        statusCode: 401,
      });
    }

    const { event: blockedIp } = makeEvent(
      'POST',
      '/api/auth',
      JSON.stringify({ username: 'user-21', password: 'wrong' }),
      {},
      '203.0.113.50'
    );
    await expect(authHandler(blockedIp)).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  it('returns 400 on malformed JSON body and 415 on non-JSON Content-Type', async () => {
    const { event: badJson } = makeEvent('POST', '/api/auth', '{not valid json');
    await expect(authHandler(badJson)).rejects.toMatchObject({
      statusCode: 400,
    });

    const { event: formEncoded } = makeEvent(
      'POST',
      '/api/auth',
      'username=a&password=b',
      { 'content-type': 'application/x-www-form-urlencoded' }
    );
    await expect(authHandler(formEncoded)).rejects.toMatchObject({
      statusCode: 415,
    });
  });
});
