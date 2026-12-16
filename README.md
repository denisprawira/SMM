# SMM — Relay

Monorepo for **Relay**, a social media publishing tool. You pick media from Google Drive and schedule it to TikTok,
Instagram, Facebook and YouTube. Media stays in the customer's Drive: Relay stores references and streams bytes from
Drive to the platform at publish time.

```
apps/
  web/        React + Vite frontend (TanStack Router + TanStack Query + Tailwind, shadcn/ui)
  api/        NestJS 12 API (ESM, SWC) · Prisma 7 + PostgreSQL · BullMQ + Redis · sandbox/live providers
packages/
  shared/     @smm/shared — zod contracts + domain helpers shared by web and api
infra/        docker init scripts
```

The backend design (endpoints, data model, work packages) is `apps/api/DESIGN.md`.

## Getting started

Requires Node ≥ 22.12, pnpm 9 and Docker.

```bash
pnpm install
cp .env.example apps/api/.env      # then set TOKEN_ENCRYPTION_KEY (openssl rand -base64 32) and MEDIA_PROXY_SECRET
pnpm infra:up                      # postgres:17 on :5432, redis:7.4 on :6379
pnpm db:deploy                     # apply migrations (pnpm db:migrate when you change the schema)
pnpm db:seed                       # sandbox dataset at Fri Nov 21 2025, 10:40 AM New York
pnpm dev                           # api on http://localhost:3100, web on http://localhost:5173 (proxies /api)
```

Sandbox mode (`PROVIDER_MODE=sandbox`, the default) needs no credentials: providers are simulated, the clock is pinned
to the Figma "now" (`CLOCK_MODE=fixed`), and `AUTH_SANDBOX_AUTOLOGIN=true` signs every browser in as Maya Rahman. With
autologin off, `/sign-in` offers "Continue as Maya Rahman". `POST /api/dev/clock`, `/api/dev/reseed` and
`/api/dev/scenario` drive the sandbox.

## Commands

| What | Command |
|---|---|
| Typecheck everything | `pnpm typecheck` (or `pnpm --filter @smm/api typecheck`, `… @smm/shared …`, `… @smm/web …`) |
| Lint | `pnpm lint` (oxlint) |
| Unit tests | `pnpm test` (api: `pnpm --filter @smm/api test`; shared: `pnpm --filter @smm/shared test`) |
| API e2e | `pnpm test:e2e` = `pnpm --filter @smm/api test:e2e` |
| Seeded API figure check | Start `pnpm dev:api`, then run `pnpm verify:figures` |
| API only / web only | `pnpm dev:api` / `pnpm dev:web` (`PORT=3123 pnpm dev:api` to use another port) |
| Reset the dev data | `pnpm db:seed` (truncates and reseeds) |

**E2E isolation:** every `test:e2e` run creates its own database `relay_test_<pid>_<random>` (through
`TEST_DATABASE_URL`'s server), migrates it with `prisma migrate deploy`, uses its own Redis/BullMQ prefix
`relay-test-<pid>-<random>`, and drops both at the end — parallel runs never share state and never touch the dev
database. Databases left by crashed runs are dropped on the next run.

`pnpm verify:figures` signs in through the sandbox API and checks the seeded read endpoints and canonical Overview,
Analytics, Calendar, Drive, Monitoring and Create Post figures. Set `VERIFY_FIGURES_API_URL` if the API is running on a
different port. It does not write to the seed data.

## Live provider readiness

Live adapters still need developer credentials and platform review before real accounts can publish. TikTok clients
must complete the platform's Content Posting API audit for public posting; URL pulls also require a reachable HTTPS
media URL on a verified domain. YouTube upload quota depends on the Google Cloud project and is shared by its connected
workspaces; check its current quota allocation before estimating capacity. Google Drive's `drive.readonly` scope can
require OAuth verification, and Google OAuth consent-screen testing mode has token-lifetime limits. See the providers'
[TikTok posting requirements](https://developers.tiktok.com/docs/en/content-posting-api-get-started),
[YouTube quota guidance](https://developers.google.com/youtube/data/determine_quota_cost),
[Drive scope guidance](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), and
[Google OAuth guidance](https://developers.google.com/identity/protocols/oauth2). Meta's API version is pinned to
`v27.0` by default and can be overridden with `META_GRAPH_VERSION`; review its
[version guidance](https://developers.facebook.com/docs/graph-api/guides/versioning) before upgrades.

Design source: Figma file `GDPpguPRNcggn7uedypix2` (pages: Design system, Screens, States).
