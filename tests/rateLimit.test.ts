import { createEvent } from 'h3';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  getClientIp,
  normalizeClientIp,
  RateLimiter,
} from '../server/utils/rateLimit';

describe('server/utils/rateLimit', () => {
  it('enforces maxRequests within the window and resets after window expiration', () => {
    const limiter = new RateLimiter({ windowMs: 10_000, maxRequests: 2 });
    const start = 1_000_000;

    expect(limiter.check('1.2.3.4', start).allowed).toBe(true);
    expect(limiter.check('1.2.3.4', start + 1000).allowed).toBe(true);

    const blocked = limiter.check('1.2.3.4', start + 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(8);

    expect(limiter.check('1.2.3.4', start + 10_001).allowed).toBe(true);
  });

  it('refreshes Map recency on expired bucket renewal and never evicts blocked buckets', () => {
    const limiter = new RateLimiter({
      windowMs: 10_000,
      maxRequests: 2,
      maxEntries: 2,
    });
    const t0 = 1_000_000;

    limiter.check('ip-1', t0);
    limiter.check('ip-2', t0 + 100);
    limiter.check('ip-2', t0 + 200);
    expect(limiter.check('ip-2', t0 + 300).allowed).toBe(false);

    // ip-3 arrives: must evict unblocked ip-1, NOT blocked ip-2.
    expect(limiter.check('ip-3', t0 + 400).allowed).toBe(true);
    expect(limiter.check('ip-2', t0 + 500).allowed).toBe(false);

    // Block ip-3 too: now ALL entries are actively blocked.
    limiter.check('ip-3', t0 + 600);
    // New key fails closed instead of evicting an active ban.
    expect(limiter.check('ip-4', t0 + 700).allowed).toBe(false);
  });

  it('updates insertion order when renewing an expired bucket', () => {
    const limiter = new RateLimiter({
      windowMs: 10_000,
      maxRequests: 5,
      maxEntries: 2,
    });
    const t0 = 1_000_000;

    limiter.check('ip-1', t0);
    limiter.check('ip-2', t0 + 5_000);
    limiter.check('ip-1', t0 + 11_000);
    limiter.check('ip-1', t0 + 11_100);

    limiter.check('ip-3', t0 + 11_200);
    expect(limiter.check('ip-1', t0 + 11_300).remaining).toBe(2);
  });

  it('normalizes all RFC 4291 IPv4-mapped IPv6 forms and collapses IPv6 addresses to /64', () => {
    expect(normalizeClientIp('::ffff:192.0.2.10')).toBe('192.0.2.10');
    expect(normalizeClientIp('::ffff:c000:020a')).toBe('192.0.2.10');
    expect(normalizeClientIp('0:0:0:0:0:ffff:192.0.2.10')).toBe('192.0.2.10');
    expect(normalizeClientIp('0000:0000:0000:0000:0000:ffff:c000:020a')).toBe(
      '192.0.2.10'
    );
    expect(normalizeClientIp('2001:db8:85a3:1::1')).toBe(
      '2001:0db8:85a3:0001::/64'
    );
    expect(normalizeClientIp('2001:db8:85a3:1:ffff::9999')).toBe(
      '2001:0db8:85a3:0001::/64'
    );
    expect(normalizeClientIp('203.0.113.5:54321')).toBe('203.0.113.5');
    expect(normalizeClientIp('[2001:db8:85a3:1::2]:443')).toBe(
      '2001:0db8:85a3:0001::/64'
    );
    expect(normalizeClientIp('not-an-ip')).toBe('unknown');
  });

  it('uses positional X-Forwarded-For indexing without left-shifting or X-Real-IP fallback', () => {
    const makeEv = (
      headers: Record<string, string>,
      remoteAddress?: string
    ) => {
      const socket = new Socket();
      if (remoteAddress !== undefined) {
        Object.defineProperty(socket, 'remoteAddress', {
          value: remoteAddress,
        });
      }
      const req = new IncomingMessage(socket);
      req.headers = headers;
      return createEvent(req, new ServerResponse(req));
    };

    const ev = makeEv(
      { 'x-forwarded-for': '198.51.100.1, 203.0.113.9' },
      '10.0.0.5'
    );
    expect(getClientIp(ev, { enabled: false, hops: 1 })).toBe('10.0.0.5');
    expect(getClientIp(ev, { enabled: true, hops: 1 })).toBe('203.0.113.9');
    expect(getClientIp(ev, { enabled: true, hops: 2 })).toBe('198.51.100.1');

    // Under-length X-Forwarded-For must NOT clamp to leftmost client-spoofed entry.
    expect(getClientIp(ev, { enabled: true, hops: 3 })).toBe('10.0.0.5');

    // Invalid rightmost entry must NOT shift left into spoofed client IP.
    const badRightEv = makeEv(
      { 'x-forwarded-for': '198.51.100.99, unknown' },
      '10.0.0.5'
    );
    expect(getClientIp(badRightEv, { enabled: true, hops: 1 })).toBe(
      '10.0.0.5'
    );

    // IPv4:port in X-Forwarded-For is parsed cleanly.
    const withPortEv = makeEv(
      { 'x-forwarded-for': '198.51.100.1, 203.0.113.9:54321' },
      '10.0.0.5'
    );
    expect(getClientIp(withPortEv, { enabled: true, hops: 1 })).toBe(
      '203.0.113.9'
    );

    // X-Real-IP is NOT trusted implicitly when X-Forwarded-For is absent.
    const realIpEv = makeEv({ 'x-real-ip': '203.0.113.42' }, '10.0.0.5');
    expect(getClientIp(realIpEv, { enabled: true, hops: 1 })).toBe('10.0.0.5');

    const noRemoteEv = makeEv({});
    expect(getClientIp(noRemoteEv, false)).toBe('unknown');
  });
});
