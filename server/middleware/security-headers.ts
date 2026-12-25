import { defineEventHandler, setHeader } from 'h3';
import { getCookieSecureConfig } from '../utils/config';

export function isHashedBuildAssetPath(rawPath: string): boolean {
  const pathname = (rawPath || '/').split('?')[0] || '/';
  return (
    pathname.startsWith('/_nuxt/') &&
    !pathname.includes('..') &&
    !pathname.includes('\\') &&
    !/%2e|%2f|%5c/i.test(pathname)
  );
}

export default defineEventHandler((event) => {
  if (getCookieSecureConfig(event)) {
    setHeader(
      event,
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }

  if (!isHashedBuildAssetPath(event.path || '/')) {
    setHeader(
      event,
      'Cache-Control',
      'no-store, no-cache, must-revalidate, private'
    );
    setHeader(event, 'Pragma', 'no-cache');
  }
});
