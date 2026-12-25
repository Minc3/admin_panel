import { createEvent } from 'h3';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import securityHeadersMiddleware, {
  isHashedBuildAssetPath,
} from '../server/middleware/security-headers';

function runMiddleware(path: string) {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = 'GET';
  req.url = path;
  const res = new ServerResponse(req);
  const event = createEvent(req, res);
  securityHeadersMiddleware(event);
  return res;
}

describe('server/middleware/security-headers', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('sets HSTS only when COOKIE_SECURE is true', () => {
    process.env.COOKIE_SECURE = 'true';
    const secureRes = runMiddleware('/dashboard');
    expect(secureRes.getHeader('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains'
    );

    process.env.COOKIE_SECURE = 'false';
    const insecureRes = runMiddleware('/dashboard');
    expect(insecureRes.getHeader('strict-transport-security')).toBeUndefined();
  });

  it('enforces Cache-Control: no-store on all non-asset routes including case, slash, and encoded variants', () => {
    process.env.COOKIE_SECURE = 'true';
    const sensitivePaths = [
      '/',
      '/dashboard',
      '/DASHBOARD',
      '/%64ashboard',
      '/dashboard//',
      '/nonexistent.css',
      '/api/session',
      '/_nuxt/../dashboard',
      '/_nuxt/%2e%2e/dashboard',
      '/_nuxt/..\\dashboard',
    ];

    for (const path of sensitivePaths) {
      const res = runMiddleware(path);
      expect(res.getHeader('cache-control')).toBe(
        'no-store, no-cache, must-revalidate, private'
      );
      expect(res.getHeader('pragma')).toBe('no-cache');
    }
  });

  it('allows caching for genuine hashed /_nuxt/ assets', () => {
    expect(isHashedBuildAssetPath('/_nuxt/entry.abc123.js')).toBe(true);
    expect(isHashedBuildAssetPath('/_nuxt/style.abc123.css?v=1')).toBe(true);

    const res = runMiddleware('/_nuxt/entry.abc123.js');
    expect(res.getHeader('cache-control')).toBeUndefined();
  });
});
