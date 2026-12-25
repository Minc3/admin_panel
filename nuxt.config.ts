// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: process.env.NODE_ENV !== 'production' },
  telemetry: false,

  app: {
    head: {
      title: 'Admin Panel',
      meta: [{ name: 'robots', content: 'noindex, nofollow' }],
    },
  },

  typescript: {
    strict: true,
  },

  // Keep all runtimeConfig values empty at build time so secrets and dev flags
  // are never baked into `.output`. Runtime values come from `NUXT_*` overrides
  // or unprefixed environment variables in `server/utils/config.ts`.
  runtimeConfig: {
    DB_HOST: '',
    DB_USER: '',
    DB_PASSWORD: '',
    DB_DATABASE: '',
    DB_PORT: '',
    JWT_SECRET: '',
    GIT_PULLER_URLS: '',
    COOKIE_SECURE: '',
    TRUST_PROXY: '',
    TRUST_PROXY_HOPS: '',
    APP_ORIGIN: '',
  },

  nitro: {
    preset: 'node-server',
    routeRules: {
      '/**': {
        headers: {
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
          'Permissions-Policy':
            'camera=(), microphone=(), geolocation=(), payment=()',
          'X-Robots-Tag': 'noindex, nofollow',
          'Content-Security-Policy':
            "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
        },
      },
    },
  },
});
