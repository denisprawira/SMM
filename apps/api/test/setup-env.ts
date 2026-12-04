// Runs in every e2e worker before the test file is imported: point the app at this run's database and namespace.
import { inject } from 'vitest'

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: inject('databaseUrl'),
  REDIS_URL: inject('redisUrl'),
  QUEUE_PREFIX: inject('queuePrefix'),
  APP_ROLE: 'all',
  PROVIDER_MODE: 'sandbox',
  CLOCK_MODE: 'fixed',
  CLOCK_NOW: '2025-11-21T15:40:00.000Z',
  AUTH_SANDBOX_AUTOLOGIN: 'false',
  SANDBOX_LATENCY: 'off',
  RESPONSE_VALIDATION: 'strict',
  LOG_LEVEL: 'silent',
  PUBLIC_URL: 'http://localhost:5173',
  WEB_ORIGIN: 'http://localhost:5173',
  SESSION_TTL_DAYS: '30',
  TOKEN_ENCRYPTION_KEY: 'base64:dGVzdC10ZXN0LXRlc3QtdGVzdC10ZXN0LXRlc3QtMzI=',
  MEDIA_PROXY_SECRET: 'e2e-media-proxy-secret-0123456789',
  // Live credentials never leak into e2e from the developer's shell.
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
})
