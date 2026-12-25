import { createError, type H3Event } from 'h3';

const DEFAULT_DB_PORT = 3306;
const DEFAULT_TRUST_PROXY_HOPS = 1;
const DEFAULT_GIT_PULLER_URLS = [
  'http://172.17.0.1:3001',
  'http://172.17.0.1:3002',
] as const;

export interface DatabaseConfig {
  host: string;
  user: string;
  password: string;
  database: string;
  port: number;
}

export interface TrustProxyConfig {
  enabled: boolean;
  hops: number;
}

function configError(internalMessage: string): never {
  console.error('Server configuration error:', internalMessage);
  throw createError({
    statusCode: 500,
    statusMessage: 'Server configuration error',
  });
}

function readRuntimeConfig(event?: H3Event): Record<string, unknown> {
  if (typeof useRuntimeConfig === 'function') {
    return useRuntimeConfig(event) as Record<string, unknown>;
  }
  return {};
}

function coerceConfigValue(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  return '';
}

function readConfigValue(event: H3Event | undefined, key: string): string {
  const runtimeConfig = readRuntimeConfig(event);
  const runtimeVal = coerceConfigValue(runtimeConfig[key]);
  if (runtimeVal.length > 0) {
    return runtimeVal;
  }

  const envVal = coerceConfigValue(process.env[key]);
  if (envVal.length > 0) {
    return envVal;
  }

  return '';
}

function parsePort(raw: string): number {
  if (!raw) {
    return DEFAULT_DB_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    configError('Invalid DB_PORT value');
  }
  return port;
}

function parseBooleanFlag(raw: string, fallback: boolean): boolean {
  if (!raw) {
    return fallback;
  }
  const normalized = raw.toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  return fallback;
}

export function parseGitPullerUrls(raw: string): string[] {
  const candidates = raw
    ? raw
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [...DEFAULT_GIT_PULLER_URLS];

  const validUrls: string[] = [];
  for (const candidate of candidates) {
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      configError('Invalid GIT_PULLER_URLS entry');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      configError('Unsupported GIT_PULLER_URLS protocol');
    }
    if (parsed.username || parsed.password) {
      configError('GIT_PULLER_URLS entries must not contain credentials');
    }
    if (parsed.search || parsed.hash) {
      configError(
        'GIT_PULLER_URLS entries must not contain query strings or fragments'
      );
    }
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    validUrls.push(`${parsed.origin}${normalizedPath}`);
  }

  return validUrls;
}

export function getDbConfig(event?: H3Event): DatabaseConfig {
  return {
    host: readConfigValue(event, 'DB_HOST'),
    user: readConfigValue(event, 'DB_USER'),
    password: readConfigValue(event, 'DB_PASSWORD'),
    database: readConfigValue(event, 'DB_DATABASE'),
    port: parsePort(readConfigValue(event, 'DB_PORT')),
  };
}

export function getJwtSecretConfig(event?: H3Event): string {
  return readConfigValue(event, 'JWT_SECRET');
}

export function getGitPullerUrlsConfig(event?: H3Event): string[] {
  return parseGitPullerUrls(readConfigValue(event, 'GIT_PULLER_URLS'));
}

export function getCookieSecureConfig(event?: H3Event): boolean {
  return parseBooleanFlag(
    readConfigValue(event, 'COOKIE_SECURE'),
    process.env.NODE_ENV === 'production'
  );
}

export function getTrustProxyConfig(event?: H3Event): TrustProxyConfig {
  const enabled = parseBooleanFlag(readConfigValue(event, 'TRUST_PROXY'), false);
  const rawHops = readConfigValue(event, 'TRUST_PROXY_HOPS');
  if (!rawHops) {
    return { enabled, hops: DEFAULT_TRUST_PROXY_HOPS };
  }
  const hops = Number(rawHops);
  if (!Number.isInteger(hops) || hops < 1 || hops > 10) {
    configError('Invalid TRUST_PROXY_HOPS value');
  }
  return { enabled, hops };
}

export function getAppOriginConfig(event?: H3Event): URL | null {
  const raw = readConfigValue(event, 'APP_ORIGIN');
  if (!raw) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    configError('Invalid APP_ORIGIN value');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    configError('Unsupported APP_ORIGIN protocol');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    configError('APP_ORIGIN must not include a path');
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    configError('APP_ORIGIN must be a plain origin');
  }
  return parsed;
}
