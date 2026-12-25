import { getHeader, type H3Event } from 'h3';
import { isIP } from 'node:net';
import type { TrustProxyConfig } from './config';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  maxEntries?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxEntries: number;
  private readonly buckets = new Map<string, BucketEntry>();

  constructor(options: RateLimitOptions) {
    this.windowMs = options.windowMs;
    this.maxRequests = options.maxRequests;
    this.maxEntries = options.maxEntries ?? 10_000;
  }

  check(key: string, now = Date.now()): RateLimitResult {
    this.pruneExpiredIfNeeded(now);

    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (existing) {
        // Delete before re-inserting so Map order tracks recency.
        this.buckets.delete(key);
      } else if (this.buckets.size >= this.maxEntries) {
        if (!this.evictOldestUnblocked()) {
          // All tracked buckets are actively blocked; fail closed instead of clearing bans.
          return {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(1, Math.ceil(this.windowMs / 1000)),
          };
        }
      }

      const entry: BucketEntry = {
        count: 1,
        resetAt: now + this.windowMs,
      };
      this.buckets.set(key, entry);
      return {
        allowed: true,
        remaining: Math.max(0, this.maxRequests - 1),
        retryAfterSeconds: Math.ceil(this.windowMs / 1000),
      };
    }

    if (existing.count >= this.maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((existing.resetAt - now) / 1000)
        ),
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - existing.count),
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((existing.resetAt - now) / 1000)
      ),
    };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  clear(): void {
    this.buckets.clear();
  }

  private pruneExpiredIfNeeded(now: number): void {
    if (this.buckets.size < this.maxEntries) {
      return;
    }
    for (const [key, entry] of this.buckets) {
      if (entry.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
  }

  private evictOldestUnblocked(): boolean {
    for (const [key, entry] of this.buckets) {
      if (entry.count < this.maxRequests) {
        this.buckets.delete(key);
        return true;
      }
    }
    return false;
  }
}

function expandIpv6ToNormalizedKey(ip: string): string {
  const withoutZone = ip.split('%')[0] ?? ip;
  const lower = withoutZone.toLowerCase();

  const [leftPart = '', rightPart] = lower.split('::');
  const leftGroups = leftPart ? leftPart.split(':') : [];
  const rightGroups = rightPart ? rightPart.split(':') : [];

  // Convert trailing embedded IPv4 (if present) into two 16-bit groups.
  const expandTrailingIpv4 = (groups: string[]): string[] => {
    const last = groups[groups.length - 1];
    if (last && last.includes('.') && isIP(last) === 4) {
      const octets = last.split('.').map(Number);
      const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
      const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
      return [...groups.slice(0, -1), hi, lo];
    }
    return groups;
  };

  const expandedLeft = expandTrailingIpv4(leftGroups);
  const expandedRight = expandTrailingIpv4(rightGroups);
  const missing = 8 - (expandedLeft.length + expandedRight.length);
  const full =
    rightPart !== undefined && missing >= 0
      ? [...expandedLeft, ...Array<string>(missing).fill('0'), ...expandedRight]
      : expandedLeft;

  if (full.length !== 8) {
    return lower;
  }

  const normalized = full.map((group) => group.padStart(4, '0'));

  // Detect all RFC 4291 IPv4-mapped IPv6 forms (dotted-quad, hex, and expanded)
  // after full expansion so they normalize consistently to dotted-quad IPv4.
  if (
    normalized[0] === '0000' &&
    normalized[1] === '0000' &&
    normalized[2] === '0000' &&
    normalized[3] === '0000' &&
    normalized[4] === '0000' &&
    normalized[5] === 'ffff'
  ) {
    const hi = parseInt(normalized[6]!, 16);
    const lo = parseInt(normalized[7]!, 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }

  return `${normalized.slice(0, 4).join(':')}::/64`;
}

function extractValidIp(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  // Handle bracketed IPv6 with optional port: [2001:db8::1] or [2001:db8::1]:12345
  if (trimmed.startsWith('[')) {
    const closeBracket = trimmed.indexOf(']');
    if (closeBracket === -1) {
      return null;
    }
    const host = trimmed.slice(1, closeBracket);
    const remainder = trimmed.slice(closeBracket + 1);
    if (remainder && !/^:\d{1,5}$/.test(remainder)) {
      return null;
    }
    const stripped = host.split('%')[0] ?? host;
    return isIP(stripped) === 6 ? stripped : null;
  }

  // Handle bare IPv4 or IPv6 (with optional zone ID)
  const stripped = trimmed.split('%')[0] ?? trimmed;
  if (isIP(stripped) !== 0) {
    return stripped;
  }

  // Handle IPv4 with port: 203.0.113.5:54321
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx > 0 && trimmed.indexOf(':') === colonIdx) {
    const host = trimmed.slice(0, colonIdx);
    const port = trimmed.slice(colonIdx + 1);
    if (/^\d{1,5}$/.test(port) && isIP(host) === 4) {
      return host;
    }
  }

  return null;
}

export function normalizeClientIp(rawIp: string): string {
  const extracted = extractValidIp(rawIp);
  if (!extracted) {
    return 'unknown';
  }
  const version = isIP(extracted);
  if (version === 4) {
    return extracted;
  }
  if (version === 6) {
    return expandIpv6ToNormalizedKey(extracted);
  }
  return 'unknown';
}

export const authIpRateLimiter = new RateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 20,
});

export const authAccountRateLimiter = new RateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
});

export const authGlobalAccountRateLimiter = new RateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
});

export const gitPullerRateLimiter = new RateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
});

export function getClientIp(
  event: H3Event,
  trustProxy: boolean | TrustProxyConfig
): string {
  const config: TrustProxyConfig =
    typeof trustProxy === 'boolean'
      ? { enabled: trustProxy, hops: 1 }
      : trustProxy;

  if (config.enabled) {
    const forwardedFor = getHeader(event, 'x-forwarded-for');
    if (forwardedFor) {
      // Preserve exact comma-delimited positions without pre-filtering so an
      // unparseable proxy entry can never shift indexing left into client-spoofed IPs.
      const entries = forwardedFor.split(',').map((part) => part.trim());
      if (entries.length >= config.hops) {
        const candidate = entries[entries.length - config.hops];
        if (candidate) {
          const validIp = extractValidIp(candidate);
          if (validIp) {
            return normalizeClientIp(validIp);
          }
        }
      }
    }
  }

  const remote = event.node.req.socket?.remoteAddress;
  return remote ? normalizeClientIp(remote) : 'unknown';
}
