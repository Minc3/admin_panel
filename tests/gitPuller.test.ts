import { createEvent } from 'h3';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRevokedTokens, signSessionToken } from '../server/utils/auth';
import { gitPullerRateLimiter } from '../server/utils/rateLimit';
import gitPullerHandler, {
  buildGitPullerTargetUrl,
} from '../server/api/git-puller.post';

function makeJsonPostEvent(
  body: string,
  headers: Record<string, string> = {}
) {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  const buf = Buffer.from(body, 'utf8');
  req.method = 'POST';
  req.url = '/api/git-puller';
  req.headers = {
    'content-type': 'application/json',
    'content-length': String(buf.length),
    host: 'admin.example.com',
    origin: 'https://admin.example.com',
    ...headers,
  };
  req.push(buf);
  req.push(null);
  const res = new ServerResponse(req);
  return { event: createEvent(req, res), res };
}

describe('server/api/git-puller.post', () => {
  const originalEnv = { ...process.env };
  const fetchMock = vi.fn();

  beforeEach(() => {
    process.env.JWT_SECRET = '0123456789abcdef0123456789abcdef';
    process.env.COOKIE_SECURE = 'true';
    process.env.TRUST_PROXY = 'false';
    delete process.env.APP_ORIGIN;
    process.env.GIT_PULLER_URLS =
      'http://172.17.0.1:3001,http://172.17.0.1:3002';
    gitPullerRateLimiter.clear();
    clearRevokedTokens();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it('builds safe target URLs for valid server identifiers', () => {
    expect(
      buildGitPullerTargetUrl(
        'http://172.17.0.1:3001',
        '80532d10-e419-45c3-b3ed-b62df716c560'
      )
    ).toBe('http://172.17.0.1:3001/update/80532d10-e419-45c3-b3ed-b62df716c560');
  });

  it('rejects path traversal, query injection, fragments, and control chars', () => {
    const payloads = [
      '../admin',
      '..',
      'a/b',
      'a\\b',
      'server?force=1',
      'server#frag',
      '@evil.com',
      'server%2f..',
      'server\r\nX-Injected: 1',
      '',
      'a'.repeat(129),
    ];

    for (const payload of payloads) {
      expect(() =>
        buildGitPullerTargetUrl('http://172.17.0.1:3001', payload)
      ).toThrow();
    }
  });

  it('rejects cross-origin requests with 403 and unauthenticated requests with 401', async () => {
    const { event: crossOrigin } = makeJsonPostEvent(
      JSON.stringify({ server: '80532d10-e419-45c3-b3ed-b62df716c560' }),
      { origin: 'https://evil.example.com' }
    );
    await expect(gitPullerHandler(crossOrigin)).rejects.toMatchObject({
      statusCode: 403,
    });

    const { event: unauth } = makeJsonPostEvent(
      JSON.stringify({ server: '80532d10-e419-45c3-b3ed-b62df716c560' })
    );
    await expect(gitPullerHandler(unauth)).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it('falls back to second upstream when first returns non-2xx and cancels bodies', async () => {
    const cancel1 = vi.fn().mockResolvedValue(undefined);
    const cancel2 = vi.fn().mockResolvedValue(undefined);
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        body: { cancel: cancel1 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { cancel: cancel2 },
      });

    const token = signSessionToken('admin');
    const { event } = makeJsonPostEvent(
      JSON.stringify({ server: '80532d10-e419-45c3-b3ed-b62df716c560' }),
      { cookie: `__Host-session_id=${token}` }
    );

    const res = await gitPullerHandler(event);
    expect(res).toEqual({ statusCode: 200 });
    expect(cancel1).toHaveBeenCalledTimes(1);
    expect(cancel2).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://172.17.0.1:3001/update/80532d10-e419-45c3-b3ed-b62df716c560',
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
      })
    );
  });

  it('returns 502 when all upstreams fail', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const token = signSessionToken('admin');
    const { event } = makeJsonPostEvent(
      JSON.stringify({ server: 'valid-server_1' }),
      { cookie: `__Host-session_id=${token}` }
    );

    await expect(gitPullerHandler(event)).rejects.toMatchObject({
      statusCode: 502,
    });
    consoleSpy.mockRestore();
  });

  it('rejects invalid server identifiers and malformed JSON with 400 before calling upstream', async () => {
    const token = signSessionToken('admin');
    const { event: badServer } = makeJsonPostEvent(
      JSON.stringify({ server: '../../etc/passwd' }),
      { cookie: `__Host-session_id=${token}` }
    );
    await expect(gitPullerHandler(badServer)).rejects.toMatchObject({
      statusCode: 400,
    });

    const { event: badJson } = makeJsonPostEvent('{bad', {
      cookie: `__Host-session_id=${token}`,
    });
    await expect(gitPullerHandler(badJson)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rate limits authenticated user after 30 requests with 429 and Retry-After', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      body: { cancel: vi.fn().mockResolvedValue(undefined) },
    });
    const token = signSessionToken('spammer');

    for (let i = 0; i < 30; i++) {
      const { event } = makeJsonPostEvent(
        JSON.stringify({ server: 'srv-1' }),
        { cookie: `__Host-session_id=${token}` }
      );
      await expect(gitPullerHandler(event)).resolves.toEqual({
        statusCode: 200,
      });
    }

    const { event: limitedEvent, res: limitedRes } = makeJsonPostEvent(
      JSON.stringify({ server: 'srv-1' }),
      { cookie: `__Host-session_id=${token}` }
    );
    await expect(gitPullerHandler(limitedEvent)).rejects.toMatchObject({
      statusCode: 429,
    });
    expect(Number(limitedRes.getHeader('retry-after'))).toBeGreaterThan(0);
  });
});
