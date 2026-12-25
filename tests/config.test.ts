import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getAppOriginConfig,
  getCookieSecureConfig,
  getDbConfig,
  getGitPullerUrlsConfig,
  getTrustProxyConfig,
  parseGitPullerUrls,
} from '../server/utils/config';

describe('server/utils/config', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it('returns default git puller URLs when unset', () => {
    expect(parseGitPullerUrls('')).toEqual([
      'http://172.17.0.1:3001',
      'http://172.17.0.1:3002',
    ]);
  });

  it('normalizes trailing slashes in GIT_PULLER_URLS', () => {
    expect(
      parseGitPullerUrls(
        'https://puller.internal:8443/api///, http://127.0.0.1:3001/'
      )
    ).toEqual(['https://puller.internal:8443/api', 'http://127.0.0.1:3001']);
  });

  it('rejects non-http(s) protocols, credentials, query strings, and invalid URLs with 500 H3Error', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const invalid of [
      'file:///etc/passwd',
      'http://user:pass@127.0.0.1:3001',
      'http://127.0.0.1:3001?foo=bar',
      'http://127.0.0.1:3001#frag',
      'not-a-url',
    ]) {
      expect(() => parseGitPullerUrls(invalid)).toThrow();
    }
    spy.mockRestore();
  });

  it('reads env fallback values and handles numeric/boolean NUXT_* runtimeConfig overrides', () => {
    process.env.DB_HOST = 'db.env';
    process.env.DB_PORT = '3307';
    process.env.DB_USER = 'app';
    process.env.DB_PASSWORD = 'secret';
    process.env.DB_DATABASE = 'admin';
    process.env.GIT_PULLER_URLS = 'http://10.0.0.1:4000';

    expect(getDbConfig().port).toBe(3307);
    expect(getGitPullerUrlsConfig()).toEqual(['http://10.0.0.1:4000']);

    // Simulate Nitro destr-coerced numeric and boolean runtimeConfig values.
    vi.stubGlobal('useRuntimeConfig', () => ({
      DB_HOST: '',
      DB_PORT: 3308,
      COOKIE_SECURE: true,
      TRUST_PROXY: true,
      TRUST_PROXY_HOPS: 2,
      APP_ORIGIN: 'https://admin.example.com',
    }));

    expect(getDbConfig().host).toBe('db.env');
    expect(getDbConfig().port).toBe(3308);
    expect(getCookieSecureConfig()).toBe(true);
    expect(getTrustProxyConfig()).toEqual({ enabled: true, hops: 2 });
    expect(getAppOriginConfig()?.origin).toBe('https://admin.example.com');
  });

  it('validates DB_PORT, TRUST_PROXY_HOPS, and APP_ORIGIN independently', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    process.env.DB_PORT = '99999';
    delete process.env.GIT_PULLER_URLS;
    expect(() => getDbConfig()).toThrow();
    // Unrelated config accessors still succeed.
    expect(getGitPullerUrlsConfig()).toEqual([
      'http://172.17.0.1:3001',
      'http://172.17.0.1:3002',
    ]);

    process.env.DB_PORT = '3306';
    process.env.TRUST_PROXY_HOPS = '0';
    expect(() => getTrustProxyConfig()).toThrow();

    process.env.TRUST_PROXY_HOPS = '1';
    process.env.APP_ORIGIN = 'https://admin.example.com/subpath';
    expect(() => getAppOriginConfig()).toThrow();

    spy.mockRestore();
  });
});
