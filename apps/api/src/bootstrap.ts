import type { INestApplication } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'

/** Shared by `main.ts` and the e2e harness so tests run the exact HTTP stack. */
export function configureApp(app: INestApplication) {
  const express = app as NestExpressApplication
  express.set('trust proxy', 'loopback')
  express.disable('x-powered-by')
  // COOP off: OAuth popup callbacks must keep `window.opener` to postMessage the app and close (the app page itself
  // is served by Vite / the static host, not by this API).
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false, crossOriginOpenerPolicy: false }))
  app.use(cookieParser())
  app.setGlobalPrefix('api')
  return app
}
