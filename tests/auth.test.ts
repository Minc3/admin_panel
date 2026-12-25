import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createEvent } from 'h3';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertSameOrigin,
  clearRevokedTokens,
  clearSessionCookie,
  requireSession,
  revokeSessionFromEvent,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../server/utils/auth';

function makeEvent(headers: Record<string, string> = {}) {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = 'POST';
  req.url = '/api/test';
  req.headers = headers;
  const res = new ServerResponse(req);
  return { event: createEvent(req, res), res };
}

describe('server/utils/auth', () => {
  const originalEnv = { ...process.env };
  const secret = '0123456789abcdef0123456789abcdef';

  beforeEach(() => {
    process.env.JWT_SECRET = secret;
    process.env.COOKIE_SECURE = 'true';
    process.env.TRUST_PROXY = 'false';
    delete process.env.APP_ORIGIN;
    clearRevokedTokens();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    clearRevokedTokens();
  });

  it('signs and verifies valid HS256 session tokens with jti', () => {
    const token = signSessionToken('alice');
    const payload = verifySessionToken(token);
    expect(payload.username).toBe('alice');
    expect(payload.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('rejects expired, wrong-secret, alg-none, missing-jti, and revoked tokens', () => {
    const wrongSecretToken = jwt.sign({ username: 'alice' }, 'other-secret', {
      algorithm: 'HS256',
      issuer: 'admin-panel',
      audience: 'admin-panel',
      jwtid: '1',
    });
    expect(() => verifySessionToken(wrongSecretToken)).toThrow();

    const algNoneToken = jwt.sign({ username: 'alice' }, '', {
      algorithm: 'none',
      issuer: 'admin-panel',
      audience: 'admin-panel',
      jwtid: '2',
    });
    expect(() => verifySessionToken(algNoneToken)).toThrow();

    const expiredToken = jwt.sign({ username: 'alice' }, secret, {
      algorithm: 'HS256',
      issuer: 'admin-panel',
      audience: 'admin-panel',
      jwtid: '3',
      expiresIn: -10,
    });
    expect(() => verifySessionToken(expiredToken)).toThrow();

    const missingJtiToken = jwt.sign({ username: 'alice' }, secret, {
      algorithm: 'HS256',
      issuer: 'admin-panel',
      audience: 'admin-panel',
    });
    expect(() => verifySessionToken(missingJtiToken)).toThrow();

    const liveToken = signSessionToken('alice');
    const { event } = makeEvent({ cookie: `__Host-session_id=${liveToken}` });
    revokeSessionFromEvent(event);
    expect(() => verifySessionToken(liveToken)).toThrow();
  });

  it('fails closed when JWT_SECRET is missing, placeholder, or short in production', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    delete process.env.JWT_SECRET;
    expect(() => signSessionToken('alice')).toThrow();

    process.env.JWT_SECRET =
      'replace-with-a-strong-random-secret-at-least-32-chars';
    expect(() => signSessionToken('alice')).toThrow();

    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'too-short-secret';
    expect(() => signSessionToken('alice')).toThrow();

    spy.mockRestore();
  });

  it('verifies valid bcrypt hashes and rejects invalid or missing hashes safely', async () => {
    const hash = await bcrypt.hash('correct-horse-battery', 4);
    expect(await verifyPassword('correct-horse-battery', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('anything', null)).toBe(false);
    expect(await verifyPassword('anything', undefined)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-bcrypt-hash')).toBe(false);
  });

  it('uses __Host- cookie prefix when COOKIE_SECURE=true and plain name when false', () => {
    const { event, res } = makeEvent();
    setSessionCookie(event, 'sample-token');
    const setCookieHeader = String(res.getHeader('set-cookie'));
    expect(setCookieHeader).toContain('__Host-session_id=sample-token');
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Strict');
    expect(setCookieHeader).toContain('Secure');
    expect(setCookieHeader).toContain('Path=/');
    expect(setCookieHeader).toContain('Max-Age=600');

    const { event: logoutEvent, res: logoutRes } = makeEvent();
    clearSessionCookie(logoutEvent);
    const clearHeader = String(logoutRes.getHeader('set-cookie'));
    expect(clearHeader).toContain('__Host-session_id=;');
    expect(clearHeader).toContain('Path=/');

    process.env.COOKIE_SECURE = 'false';
    const { event: devEvent, res: devRes } = makeEvent();
    setSessionCookie(devEvent, 'dev-token');
    const devHeader = String(devRes.getHeader('set-cookie'));
    expect(devHeader).toContain('session_id=dev-token');
    expect(devHeader).not.toContain('__Host-');
  });

  it('requireSession authenticates valid cookies and rejects missing/invalid cookies', () => {
    const token = signSessionToken('admin');
    const { event } = makeEvent({ cookie: `__Host-session_id=${token}` });
    expect(requireSession(event).username).toBe('admin');

    const { event: noCookieEvent } = makeEvent();
    expect(() => requireSession(noCookieEvent)).toThrow();

    const { event: badCookieEvent } = makeEvent({
      cookie: '__Host-session_id=invalid',
    });
    expect(() => requireSession(badCookieEvent)).toThrow();
  });

  it('enforces strict same-origin, scheme, default-port, Referer fallback, and APP_ORIGIN', () => {
    // Valid same-origin with default HTTPS port in Host header
    const { event: okEvent } = makeEvent({
      host: 'admin.example.com:443',
      origin: 'https://admin.example.com',
      'sec-fetch-site': 'same-origin',
    });
    expect(() => assertSameOrigin(okEvent)).not.toThrow();

    // Valid Referer fallback when Origin is absent
    const { event: refererEvent } = makeEvent({
      host: 'admin.example.com',
      referer: 'https://admin.example.com/dashboard',
    });
    expect(() => assertSameOrigin(refererEvent)).not.toThrow();

    // Missing both Origin and Referer fails closed
    const { event: missingOrigin } = makeEvent({
      host: 'admin.example.com',
    });
    expect(() => assertSameOrigin(missingOrigin)).toThrow();

    // Sec-Fetch-Site: none rejected on POST
    const { event: fetchNone } = makeEvent({
      host: 'admin.example.com',
      origin: 'https://admin.example.com',
      'sec-fetch-site': 'none',
    });
    expect(() => assertSameOrigin(fetchNone)).toThrow();

    // Scheme downgrade (http Origin when COOKIE_SECURE=true) rejected
    const { event: httpOrigin } = makeEvent({
      host: 'admin.example.com',
      origin: 'http://admin.example.com',
    });
    expect(() => assertSameOrigin(httpOrigin)).toThrow();

    // Cross-origin rejected
    const { event: crossOrigin } = makeEvent({
      host: 'admin.example.com',
      origin: 'https://evil.example.com',
    });
    expect(() => assertSameOrigin(crossOrigin)).toThrow();

    // Rightmost X-Forwarded-Host used when TRUST_PROXY=true
    process.env.TRUST_PROXY = 'true';
    const { event: proxyEvent } = makeEvent({
      host: '127.0.0.1:3000',
      'x-forwarded-host': 'evil.example.com, admin.example.com',
      origin: 'https://admin.example.com',
    });
    expect(() => assertSameOrigin(proxyEvent)).not.toThrow();

    const { event: spoofedLeftmostHost } = makeEvent({
      host: '127.0.0.1:3000',
      'x-forwarded-host': 'evil.example.com, admin.example.com',
      origin: 'https://evil.example.com',
    });
    expect(() => assertSameOrigin(spoofedLeftmostHost)).toThrow();

    // Explicit APP_ORIGIN override
    process.env.APP_ORIGIN = 'https://panel.internal';
    const { event: appOriginOk } = makeEvent({
      host: 'ignored.local',
      origin: 'https://panel.internal',
    });
    expect(() => assertSameOrigin(appOriginOk)).not.toThrow();

    const { event: appOriginMismatch } = makeEvent({
      host: 'admin.example.com',
      origin: 'https://admin.example.com',
    });
    expect(() => assertSameOrigin(appOriginMismatch)).toThrow();
  });
});
