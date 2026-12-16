# Relay API: backend design (apps/api)

Status: design for implementation. Monorepo `/Users/denisprawira/se-projects/SMM` (pnpm 9.12.2 workspaces, Node 22.19).
Scope: a NestJS backend in `apps/api` that serves every endpoint `apps/web` needs, shared zod contracts in `packages/shared`,
PostgreSQL + Prisma, BullMQ + Redis publishing, real/sandbox provider adapters (`PROVIDER_MODE=sandbox|live`), and the
web swap from `mockRequest()` to the real API.

Product rules that every section below respects:

- **Media stays in the customer's Google Drive.** Relay stores Drive *references* (file id + a metadata snapshot) and
  streams bytes from Drive straight to the platform at publish time. Nothing is written to Relay disk or object storage.
  The only byte path is `Drive files.get?alt=media` → in-memory stream → platform upload (or a signed, short-lived
  pass-through proxy URL for the two platform APIs that can only *pull* media; see §6.6).
- **Publishing status is per target** (post × social account), never per post. `PublishTarget.status` is the only
  status column; post-level status is always derived on the client (`aggregateStatus`, `statusSummary`).

Verification done while writing this design (scratchpad prototypes in
`/private/tmp/claude-501/-Users-denisprawira-se-projects-SMM/73c22faa-63be-4a5a-a1c2-3e9e300d49c6/scratchpad/proto`,
`.../scratchpad/sh`, `.../scratchpad/ws`):

1. NestJS 12.6 (ESM-only) app compiled by `@swc/cli` with legacy decorators + decorator metadata boots, serves
   `GET`/`POST`, resolves constructor DI, and a zod pipe returns 400. ✔
2. `tsc` 7.0.2 (native) type-checks that code with `experimentalDecorators` + `emitDecoratorMetadata` (`--noEmit`). ✔
3. `@nestjs/cli` 12.0.15 **refuses** TypeScript 7 ("does not expose the programmatic compiler API… install TypeScript 6").
   → the Nest CLI is not used (§1.3). ✔
4. Vitest 5.1.1 + `unplugin-swc` runs a Nest `Test.createTestingModule` + supertest e2e. ✔
5. Prisma 7.10.1 `prisma-client` generator with `moduleFormat="esm"`, `importFileExtension="js"`, output in `src/`,
   driver adapter `@prisma/adapter-pg`, compiles under SWC and type-checks under tsc 7; `tsx` runs a seed importing it. ✔
6. A workspace package exported with a custom condition `@smm/source → ./src/index.ts` (with `.ts` import specifiers)
   runs in Node 22.19 via `--conditions=@smm/source` (built-in type stripping), and `tsc` 7 with
   `rewriteRelativeImportExtensions` emits a `dist/` that runs without the condition. ✔
7. `tsc` 7 emits `.d.ts` for zod 4 schemas. ✔


> ## 0. Foundation notes (as built — authoritative where they differ from the sections below)
>
> The foundation (F) is implemented. These points correct or extend this document; the inline text below was
> updated where it was simply wrong (port, job id, raw SQL, tsconfig).
>
> **Commands** — typecheck `pnpm --filter @smm/api typecheck` · `pnpm --filter @smm/shared typecheck` ·
> `pnpm --filter @smm/web typecheck`; lint `pnpm --filter @smm/api lint` (oxlint src test), shared `pnpm --filter
> @smm/shared lint`, web `cd apps/web && npx oxlint <paths>`; unit `pnpm --filter @smm/api test`,
> `pnpm --filter @smm/shared test`; e2e `pnpm --filter @smm/api test:e2e` (all files) or
> `pnpm --filter @smm/api exec vitest run --project e2e test/e2e/<feature>.e2e.test.ts`; seed `pnpm db:seed`;
> dev `pnpm dev` (api :3100 + web :5173) or `PORT=31xx pnpm dev:api`.
>
> 1. **Ports.** API `PORT=3100` (3000 is taken on the dev machine). Vite proxies `/api` → `VITE_API_TARGET` or
>    `http://localhost:3100`.
> 2. **E2E isolation.** `test/global-setup.ts` creates `relay_test_<pid>_<random>` per run (via `TEST_DATABASE_URL`'s
>    server), runs `prisma migrate deploy`, and provides it with a per-run Redis namespace `relay-test-<pid>-<random>`
>    (BullMQ prefix **and** app-key prefix); teardown drops both. Use `bootE2E()` from `test/helpers/app.ts`
>    (`e2e.login(userId)`, `e2e.reset()`, `e2e.get(Service)`), `test/helpers/fixtures.ts` for hand-made `_fx_` rows,
>    `test/helpers/queues.ts` (`waitForTarget`, `fastUploads`). Tests run with `RESPONSE_VALIDATION=strict`: a
>    handler decorated `@ResponseSchema(schema)` that returns a non-matching body becomes a 500. Files whose
>    assertions must not race a worker set `vi.hoisted(() => { process.env.APP_ROLE = 'api' })`.
> 3. **Shared imports.** `@smm/shared` (barrel) exports only foundation modules: primitives, errors, clock, time,
>    format, media-rules, job-errors, target-settings, publishing, dev, session. **Feature contracts are imported by
>    subpath**: `import { … } from '@smm/shared/accounts'` (`exports["./*"]`), so names may repeat across feature
>    files (REVIEW F7). Shared sources import siblings with `.ts` extensions.
> 4. **Foundation-owned shared modules** (beyond §2): `time.ts` (`zonedInstant`, `wallClock`, `dateInZone`,
>    `TIME_ZONE_CATALOG` — every zone the server accepts — `CALENDAR_TIMEZONES`, `calendarTzLabel/Iana`),
>    `target-settings.ts` (`TargetSettings` schemas, `defaultSettings`, `STAGGER_OFFSET`),
>    `publishing.ts` (`CalendarPost/Target`, `JobPost/Target`, `JobsPage`, `JobDetail`, `Outcome`, `StatusCounts`,
>    `Occupancy`), `dev.ts` (`SandboxScenario`, `DevClockBody`). Feature files re-export what they need.
> 5. **Canonical seed rows are seeded by F** (`src/seed/canonical.ts`, REVIEW F9): the 9 social accounts exactly as
>    §9.2 (status, audience, sync/token times, encrypted sandbox tokens, sandbox flags, acc_tt_lena's pending OAuth
>    state) and the 5 account groups + members of §9.5. `seedAccounts` (W2) / `seedAnalytics` (W4) must not insert
>    them again. Order: identity → canonical → accounts → drive → posts → analytics → drafts.
> 6. **Publish job id** = `t-<targetId>-a<attempt>-v<scheduleVersion>-r<armSeq>` (BullMQ rejects `:`; every `arm()`
>    bumps `publish_targets.armSeq` because BullMQ silently ignores an add whose id still exists). Job data
>    `{ targetId, attempt, scheduleVersion, armSeq }`. **The worker claim (W5) must match `armSeq`** and require the
>    post not deleted (`post.deletedAt IS NULL`, REVIEW F15); older jobs are stale and no-op.
> 7. **Cancel flag** is per attempt: Redis `cancel:<targetId>:<attempt>` (`PublishScheduler.signalCancel/
>    isCancelRequested(targetId, attempt)`). Non-BullMQ Redis keys go through the `REDIS` client, which prefixes
>    `${QUEUE_PREFIX}:` automatically.
> 8. **Commit point** (REVIEW F4, W5-1). The worker never writes these columns itself; it calls
>    `TargetTransitionsService`:
>    - `commitPoint({ targetId, attempt, armSeq }, providerState?)` right before the irreversible provider call
>      → `'commit'` (go; `committedAt` set, event `committed`, provider ids merged into `providerState`),
>      `'resume'` (an earlier run of this attempt committed: poll the provider's status, never call again) or
>      `'lost'` (cancelled, deleted, superseded: do not publish). It row-locks the target, so it and `cancelTargets`
>      (which needs `committedAt IS NULL`) are serialised: exactly one wins.
>    - `markPublished({ targetId, attempt }, { externalPostId, externalUrl? })` the moment the platform returns its id.
>      It writes unconditionally, so `processing → published` (event `published`). A target that is cancelled (or that
>      a stale run left behind) also becomes `published`, with event `published_after_cancel`, because the post is
>      live.
>    - Cancel refuses targets with `committedAt` or `externalPostId`. Retry (`retryTargets`, `retryPost`) skips failed
>      targets with `externalPostId` and clears `committedAt`, so the worker may write `failed` only once it knows the
>      irreversible call did not take effect.
>    - Best-effort post-publish steps (thumbnail, playlist, IG comment toggle) write event `warning` and never fail the
>      target (W5-2).
> 9. **Access.** Every transition checks Team account access: bulk actions skip inaccessible targets (unchanged),
>    post actions (reschedule, delete, restore, retry, approve) need every target's account → 403
>    `ACCOUNT_ACCESS_DENIED`.
> 10. **Reschedule zone change** recomputes scheduled/draft targets from their wall clock; failed targets move only
>     when listed in `changes`. Accepted zones: any `TIME_ZONE_CATALOG` IANA id or its label.
> 11. **Dev clock.** `POST /api/dev/clock` arms every target that became due (`PublishScheduler.rearmDue()`), then
>     requests a sweep.
>     - Job schedulers are registered **only** through `PeriodicSchedulers.upsert(queue, id, repeat, job)` (global,
>       `infra/queue/periodic-schedulers.service.ts`, REVIEW F12). Never call `queue.upsertJobScheduler` directly.
>     - With `CLOCK_MODE=fixed` it registers only `sweep` and *removes* the others (drive-index, insights-sync,
>       account-health, oauth-gc), which then run on explicit triggers only.
> 12. **#34 `GET /api/calendar/occupancy` is served by publishing core** (`OccupancyController`, REVIEW W9-3): one
>     entry per post per day = the minute of its earliest non-cancelled target that day (workspace zone).
> 13. **OAuth browser binding** (REVIEW F6). `OAuthStateService.create(a, { req, res })` sets the HttpOnly
>     `relay_oauth` cookie and stores its hash in `payload.bindHash`; callbacks call
>     `consume(state, purpose, { req, sessionUserId })` (null when the cookie or the signed-in user doesn't match).
>     Sandbox flows completed by a queue job don't pass `http`.
> 14. **Sessions.** Cookie `relay_session` (`__Host-relay_session` on HTTPS); sliding refresh every 5 min also
>     re-issues the cookie. Helmet runs without COOP so popup callbacks keep `window.opener`.
> 15. **Schema.** §4 is a verbatim copy of `prisma/schema.prisma`, which has **one** migration, `20251121000000_init`
>     (the review additions are squashed into it; see `prisma/CHANGE_REQUESTS.md` for the list).
>     - Columns are camelCase (only tables are `@@map`-ped), so quote them in raw SQL (`"scheduledAt"`).
>     - Partial unique indexes (`invites_pending_email`, `social_accounts_active_external_key`) still generate compound
>       `findUnique` inputs. Use `findFirst` for them.
>     - `social_accounts` has `@@unique([workspaceId, position])`. Compute `max+1` and retry on P2002; a revived
>       account keeps its position.
>     - The init migration also creates the trigger `publish_targets_same_workspace`, which Prisma does not model:
>       `publish_targets.workspaceId` must equal the post's **and** the account's workspace (SQLSTATE 23514). Always
>       copy `workspaceId` from the post.
> 16. **mediaCompat rule** (`shared/media-rules.ts`): images → everywhere but YouTube; videos → TikTok ≤ 600 s, Reels
>     ≤ 900 s, and landscape videos over 300 s are long-form (YouTube & Facebook only). Warnings: "Too long for TikTok &
>     Reels" (> 600 s, both blocked), "YouTube & Facebook only", "Too long for TikTok". Live API image limits
>     (IG JPEG ≤ 8 MB, TikTok JPEG/WebP) are in `imagePublishIssue()` for publisher preflight only (UI unchanged).
> 17. **JobError remedy** gains `'retry'` (`ERR_PLATFORM_REJECTED`); the web only compares remedy values.
> 18. **Provider wiring.** Inject `@Inject(PUBLISHERS|DRIVE_PROVIDER|OAUTH_PROVIDERS|PROFILE_PROVIDERS|
>     INSIGHTS_PROVIDERS)`; implementations get `ProviderDeps` (`cfg, prisma, clock, redis, cipher, queues,
>     scenario`) from `provider-registry.ts`. Stubs throw `NotImplementedProviderError`. `providers/live/http.ts`
>     maps HTTP errors to `ProviderError`. `TokenService.getAccessToken(accountId)` / `getDriveAccessToken(connId)` /
>     `seal()` / `storeAccountTokens()`.
> 19. **Worker processors** are registered with `providers: [..., ...workerProviders(MyProcessor)]`
>     (`infra/queue/queue.module.ts`) so `APP_ROLE=api` runs producers only; inject queues with
>     `@InjectQueue(QUEUE.x)` or `@Inject(QUEUES)`.
> 20. **Change requests** go in `apps/api/prisma/CHANGE_REQUESTS.md` (one section per package; the task harness
>     mandates the single file rather than REVIEW F22's per-package files).
> 21. **Ports for parallel checkouts.** The API reads `PORT` (default 3100). Vite reads `WEB_PORT` (default 5173) and
>     `VITE_API_TARGET`. E2E never opens a port (supertest).
> 22. **`routeTree.gen.ts`** (REVIEW I-3). Web `typecheck` runs `tsr generate`, which rewrites it deterministically.
>     A package that adds no route must not ship changes to it; only F, I and the packages that own a new route
>     commit it.
> 23. **Review decisions**: see the end of this document.

---

## 1. Stack, exact versions, tooling, scripts

### 1.1 Versions (checked with `pnpm view <pkg> version`, 2026-11-23)

| Package | Version | Notes |
|---|---|---|
| node | 22.19 (engines `>=22.12`) | Prisma 7 needs `^22.12`; nestjs-pino 5.3 needs `>=22.12`; type stripping on by default since 22.18 |
| pnpm | 9.12.2 | unchanged |
| `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/testing` | **12.6.0** | `"type": "module"`, ESM-only exports (no `require` condition) → apps/api is ESM |
| `@nestjs/bullmq` | 12.0.2 | peers bullmq ^3–^6, Nest ^10–^12 |
| `bullmq` | **6.7.8** | `ioredis` is now an *optional* peer → install it explicitly |
| `ioredis` | 6.0.0 | workers need `maxRetriesPerRequest: null` |
| `prisma` (CLI) | **7.10.1 — pin exactly** | npm `latest` dist-tag currently points at `8.0.0-rc.34`; `pnpm add prisma` without a version would install an RC |
| `@prisma/client`, `@prisma/adapter-pg` | 7.10.1 | driver adapter is mandatory in Prisma 7 |
| `pg` / `@types/pg` | 8.23.1 / 8.23.1 | used by the adapter |
| `zod` | 4.6.7 | shared by web, api, shared |
| `nestjs-zod` | **not used** | 5.6.0 peers `@nestjs/common ^10 || ^11` (no Nest 12). Replaced by a 30-line `ZodValidationPipe` (§2.4) |
| `google-auth-library` | 11.3.4 | Google sign-in, Drive and YouTube OAuth, token refresh |
| `@googleapis/drive` | 27.1.0 | instead of the 190 MB `googleapis` 190.0.0 monolith |
| `@googleapis/youtube` | 40.1.0 | videos.insert, thumbnails.set, playlistItems.insert, channels.list |
| `@googleapis/youtubeanalytics` | 11.0.1 | daily views for insights sync |
| TikTok, Instagram Graph, Facebook Graph | — | native `fetch` (Node 22 undici); no SDK |
| `passport`, `passport-google-oauth20` | **not used** | direct `google-auth-library` `OAuth2Client` is simpler with an opaque DB session; no express-session |
| `cookie-parser` / `@types/cookie-parser` | 1.4.7 / 1.4.10 | |
| `helmet` | 8.3.0 | |
| `nestjs-pino` / `pino` / `pino-http` / `pino-pretty` | 5.3.2 / 10.4.0 / 11.0.0 / 13.2.0 | |
| `date-fns` / `@date-fns/tz` | 4.4.0 / 1.5.0 | same date-fns as web; `TZDate` for workspace-zone math |
| `reflect-metadata` / `rxjs` | 0.2.2 / 7.8.2 | |
| **dev** `typescript` | **7.0.2** | type-check only (`--noEmit`), same major as web |
| **dev** `@swc/core` / `@swc/cli` / `chokidar` | 1.16.22 / 0.8.2 / 5.0.0 | emit with decorator metadata; chokidar is a peer of `swc -w` |
| **dev** `tsx` | 4.23.15 | runs `src/seed/run.ts` and one-off scripts |
| **dev** `concurrently` | 10.0.7 | root `pnpm dev` |
| **dev** `vitest` / `unplugin-swc` | 5.1.1 / 2.0.0 | unit + e2e |
| **dev** `supertest` / `@types/supertest` | 7.3.2 / 7.2.1 | |
| **dev** `@types/express` / `@types/node` | 5.0.6 / 22.20.5 | api runs on Node 22 (web keeps `@types/node ^24`) |
| docker images | `postgres:17-alpine`, `redis:7.4-alpine` | BullMQ needs Redis ≥ 6.2 |

### 1.2 Why ESM + SWC + tsc 7 (compatibility analysis)

- Nest 12 packages are `"type":"module"` with `exports` that only expose `./index.js` → the API must be ESM
  (`"type": "module"`, `module: nodenext`). Relative imports in `apps/api/src` use `.js` specifiers.
- TypeScript 7 (`tsgo`) type-checks `experimentalDecorators` + `emitDecoratorMetadata` correctly, but emit with
  decorator metadata is done by **SWC** (`jsc.transform.legacyDecorator` + `decoratorMetadata`), the same thing the Nest
  CLI's SWC builder does. This keeps one TS major across the monorepo.
- `@nestjs/cli` cannot run against TS 7 (verified error above), and it would pull its own `typescript ~6.0.2`.
  We don't need it: build = `swc`, run = `node`, generators are not used. (If someone wants schematics later,
  `pnpm dlx @nestjs/cli@12 g ...` in a temp dir works.)
- **Decorator-metadata rule (lint-enforced in review):** a class used as an injected constructor parameter must be
  imported with a *value* import (`import { DriveService } from './drive.service.js'`), never `import type`, or SWC
  emits `Object` as the param type and DI fails. Avoid circular imports between providers (ESM TDZ); use
  `forwardRef` only where unavoidable.
- `isolatedModules: true` in the api tsconfig (SWC compiles file-by-file). `verbatimModuleSyntax` is **off** in
  apps/api (it would force type-only imports to be elided in ways that interact badly with metadata); it stays on in
  web and shared.
- Prisma 7's `prisma-client` generator emits TypeScript into `apps/api/src/generated/prisma/**` (gitignored) with
  `.js` import specifiers and `import.meta.url`; SWC compiles it with the rest of `src`. `postinstall` runs
  `prisma generate`.

### 1.3 Config files (apps/api)

`apps/api/.swcrc`
```json
{
  "$schema": "https://swc.rs/schema.json",
  "sourceMaps": true,
  "module": { "type": "es6", "resolveFully": true },
  "jsc": {
    "target": "es2023",
    "parser": { "syntax": "typescript", "decorators": true },
    "transform": { "legacyDecorator": true, "decoratorMetadata": true, "useDefineForClassFields": false },
    "keepClassNames": true
  },
  "exclude": ["\\.test\\.ts$"]
}
```

`apps/api/tsconfig.json`
```json
{
  "compilerOptions": {
    "target": "es2023", "lib": ["ES2023"], "types": ["node"],
    "module": "nodenext", "moduleResolution": "nodenext",
    "customConditions": ["@smm/source"], "allowImportingTsExtensions": true,
    "experimentalDecorators": true, "emitDecoratorMetadata": true,
    "strict": true, "strictPropertyInitialization": false,
    "noUnusedLocals": true, "noUnusedParameters": true, "noFallthroughCasesInSwitch": true,
    "isolatedModules": true, "skipLibCheck": true, "noEmit": true
  },
  "include": ["src", "test", "prisma.config.ts", "vitest.config.ts"]
}
```

`apps/api/vitest.config.ts`
```ts
import swc from 'unplugin-swc'
import { defineConfig } from 'vitest/config'
export default defineConfig({
  resolve: { conditions: ['@smm/source'] },
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['src/**/*.test.ts'] } },
      { extends: true, test: { name: 'e2e', include: ['test/e2e/**/*.e2e.test.ts'], globalSetup: ['test/global-setup.ts'],
        setupFiles: ['test/setup-env.ts'], fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 } },
    ],
  },
})
```

`apps/api/prisma.config.ts`
```ts
import 'dotenv/config'          // dotenv is a transitive dep of prisma; add `dotenv` explicitly if missing
import { defineConfig } from 'prisma/config'
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx --conditions=@smm/source src/seed/run.ts' },
  // `prisma generate` must work without a DB (postinstall in CI), so fall back to a placeholder URL.
  datasource: { url: process.env.DATABASE_URL ?? 'postgresql://relay:relay@localhost:5432/relay' },
})
```

### 1.4 Scripts

Root `package.json`:
```json
{
  "scripts": {
    "dev": "concurrently -k -n api,web -c blue,magenta \"pnpm --filter @smm/api dev\" \"pnpm --filter @smm/web dev\"",
    "dev:web": "pnpm --filter @smm/web dev",
    "dev:api": "pnpm --filter @smm/api dev",
    "infra:up": "docker compose up -d --wait",
    "infra:down": "docker compose down",
    "db:migrate": "pnpm --filter @smm/api db:migrate",
    "db:seed": "pnpm --filter @smm/api db:seed",
    "db:reset": "pnpm --filter @smm/api db:reset",
    "build": "pnpm -r --filter @smm/shared --filter @smm/api --filter @smm/web build",
    "typecheck": "pnpm -r typecheck",
    "test": "pnpm -r test",
    "test:e2e": "pnpm --filter @smm/api test:e2e",
    "lint": "pnpm -r lint",
    "preview": "pnpm --filter @smm/web preview"
  },
  "devDependencies": { "concurrently": "10.0.7" }
}
```
(`pnpm -r` runs in topological order: shared → api → web.)

`apps/api/package.json` scripts:
```json
{
  "name": "@smm/api", "private": true, "type": "module",
  "engines": { "node": ">=22.12" },
  "scripts": {
    "postinstall": "prisma generate",
    "build": "swc src -d dist --strip-leading-paths",
    "dev": "swc src -d dist --strip-leading-paths && concurrently -k -n swc,node \"swc src -d dist --strip-leading-paths -w\" \"node --watch-path=dist --env-file-if-exists=.env --conditions=@smm/source --enable-source-maps dist/main.js\"",
    "start": "node --env-file-if-exists=.env --enable-source-maps dist/main.js",
    "typecheck": "prisma generate && tsc -p tsconfig.json",
    "lint": "oxlint src test",
    "test": "vitest run --project unit",
    "test:e2e": "vitest run --project e2e",
    "db:migrate": "prisma migrate dev",
    "db:deploy": "prisma migrate deploy",
    "db:seed": "prisma db seed",
    "db:reset": "prisma migrate reset --force"
  }
}
```

`packages/shared/package.json`:
```json
{
  "name": "@smm/shared", "private": true, "version": "0.0.0", "type": "module",
  "exports": { ".": { "@smm/source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "scripts": { "build": "tsc -p tsconfig.json", "typecheck": "tsc -p tsconfig.json --noEmit", "test": "vitest run" },
  "dependencies": { "zod": "4.6.7", "@date-fns/tz": "1.5.0", "date-fns": "4.4.0" },
  "devDependencies": { "typescript": "~7.0.2", "vitest": "5.1.1" }
}
```
`packages/shared/tsconfig.json`: `module/moduleResolution nodenext`, `declaration`, `declarationMap`, `outDir dist`,
`rootDir src`, `strict`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `allowImportingTsExtensions`,
`rewriteRelativeImportExtensions`. Shared sources import siblings **with `.ts` extensions** (`./primitives.ts`) so
that Node's type stripping (dev, `--conditions=@smm/source`), Vite and tsc all resolve them; `tsc` rewrites them to
`.js` in `dist/` for production `node dist/main.js` (no condition).

Dev flow: `pnpm infra:up && pnpm db:migrate && pnpm db:seed && pnpm dev` → web on `http://localhost:5173`,
api on `http://localhost:3100`, web proxies `/api` to the api.

---

## 2. Repo layout

```
SMM/
  docker-compose.yml
  .env.example                       # documented; copied to apps/api/.env
  package.json  pnpm-workspace.yaml  README.md
  packages/shared/
    package.json tsconfig.json
    src/
      index.ts                       # barrel: FOUNDATION modules only; features are imported as '@smm/shared/<feature>' (§0 note 3)
      primitives.ts                  # Platform, PublishStatus, ConnectionStatus, MediaKind, ThumbnailTone, Role, labels, orders
      errors.ts                      # ApiErrorBody schema, error codes
      clock.ts                       # ClockInfo schema
      format.ts                      # compactCount, relative-time helpers shared by api+web
      media-rules.ts                 # mediaCompat(), canBeShort(), caption/title limits, platform limits
      job-errors.ts                  # JobError schema + catalog (ERR_DURATION_LIMIT, ERR_QUOTA_EXCEEDED, …)
      time.ts target-settings.ts publishing.ts dev.ts   # foundation (§0 note 4)
      session.ts  accounts.ts  drive.ts  library.ts  analytics.ts  overview.ts
      calendar.ts  create-post.ts  monitoring.ts  settings.ts   # one per feature package (owned by it)
  apps/web/ …                        # existing app; swaps described in §10
  apps/api/
    package.json tsconfig.json .swcrc vitest.config.ts prisma.config.ts .env (gitignored)
    prisma/
      schema.prisma
      migrations/20251121000000_init/migration.sql
    src/
      main.ts  app.module.ts
      config/          env.ts (zod env schema) config.module.ts (global AppConfig provider)
      common/          zod.pipe.ts  zod.decorators.ts  api-exception.filter.ts  app-errors.ts
                       request-context.ts (@Ctx())  roles.decorator.ts  roles.guard.ts  public.decorator.ts
                       origin.guard.ts  sandbox-latency.interceptor.ts  pagination.ts  csv.ts
      infra/
        prisma/        prisma.module.ts prisma.service.ts
        clock/         clock.module.ts clock.service.ts
        crypto/        crypto.module.ts token-cipher.service.ts
        queue/         queue.module.ts queue-names.ts redis.provider.ts
      generated/prisma/                # prisma generate output (gitignored)
      auth/            auth.module.ts auth.controller.ts auth.service.ts session.guard.ts google-signin.client.ts
      providers/
        provider.types.ts  provider-errors.ts  providers.module.ts  provider-registry.ts  token.service.ts
        sandbox/       scenario.ts  drive.sandbox.ts  oauth.sandbox.ts  profile.sandbox.ts  insights.sandbox.ts
                       publishers/{tiktok,instagram,facebook,youtube}.sandbox.ts
        live/          google/{oauth.live.ts,drive.live.ts}  youtube/{publisher.live.ts,insights.live.ts,profile.live.ts}
                       tiktok/{oauth.live.ts,publisher.live.ts,insights.live.ts,profile.live.ts}
                       meta/{oauth.live.ts,instagram.publisher.live.ts,facebook.publisher.live.ts,insights.live.ts,profile.live.ts}
      modules/
        session/       session.module.ts session.controller.ts session.service.ts
        settings/      settings.module.ts workspace.controller.ts team.controller.ts profile.controller.ts
                       notifications.controller.ts integrations.controller.ts *.service.ts
        accounts/      accounts.module.ts accounts.controller.ts accounts.service.ts oauth-callback.controller.ts
                       account-format.ts account-health.processor.ts
        drive/         drive.module.ts drive.controller.ts library.controller.ts drive.service.ts drive-index.service.ts
                       drive-index.processor.ts media-proxy.controller.ts
        analytics/     analytics.module.ts analytics.controller.ts analytics.engine.ts analytics.service.ts
                       insights-sync.processor.ts
        overview/      overview.module.ts overview.controller.ts overview.service.ts
        calendar/      calendar.module.ts calendar.controller.ts posts.controller.ts calendar.service.ts
        create-post/   create-post.module.ts drafts.controller.ts compose.controller.ts compose.service.ts
        monitoring/    monitoring.module.ts monitoring.controller.ts monitoring.service.ts monitoring.query.ts export.ts
        publishing/
          core/        publishing-core.module.ts target-transitions.service.ts publish-scheduler.service.ts
                       target-dto.ts (shared row→DTO mappers)
          pipeline/    publishing-pipeline.module.ts publish.processor.ts sweep.processor.ts recovery.service.ts
                       upload-progress.ts account-locks.ts
        dev/           dev.module.ts dev.controller.ts (sandbox only: clock, reseed, scenario)
      seed/            run.ts index.ts identity.ts accounts.ts drive.ts posts.ts analytics.ts drafts.ts
                       lib/{rng.ts,time.ts,ids.ts}
    test/
      global-setup.ts setup-env.ts helpers/{app.ts,db.ts,auth.ts,queues.ts}
      e2e/{auth,session,settings,accounts,drive,analytics,overview,calendar,create-post,monitoring,pipeline,tenancy}.e2e.test.ts
```

### 2.1 docker-compose.yml
```yaml
services:
  postgres:
    image: postgres:17-alpine
    environment: { POSTGRES_USER: relay, POSTGRES_PASSWORD: relay, POSTGRES_DB: relay }
    ports: ["5432:5432"]
    volumes: [pgdata:/var/lib/postgresql/data, ./infra/postgres/init.sql:/docker-entrypoint-initdb.d/init.sql:ro]
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U relay"], interval: 2s, timeout: 3s, retries: 30 }
  redis:
    image: redis:7.4-alpine
    command: ["redis-server", "--appendonly", "yes", "--maxmemory-policy", "noeviction"]
    ports: ["6379:6379"]
    volumes: [redisdata:/data]
    healthcheck: { test: ["CMD", "redis-cli", "ping"], interval: 2s, timeout: 3s, retries: 30 }
volumes: { pgdata: {}, redisdata: {} }
```
`infra/postgres/init.sql`: `CREATE DATABASE relay_test OWNER relay;` — the e2e *maintenance* database; each e2e run
creates and drops its own `relay_test_<pid>_<random>` through it (§0 note 2).
`noeviction` is required by BullMQ.

### 2.2 .env.example (root; copied to `apps/api/.env`)
```dotenv
NODE_ENV=development
PORT=3100
PUBLIC_URL=http://localhost:5173          # browser-facing origin (Vite proxies /api); used for OAuth redirect URIs
WEB_ORIGIN=http://localhost:5173          # allowed Origin for mutating requests
DATABASE_URL=postgresql://relay:relay@localhost:5432/relay
TEST_DATABASE_URL=postgresql://relay:relay@localhost:5432/relay_test
REDIS_URL=redis://localhost:6379
QUEUE_PREFIX=relay
APP_ROLE=all                              # all | api | worker

PROVIDER_MODE=sandbox                     # sandbox | live
CLOCK_MODE=fixed                          # system | fixed | offset   (fixed/offset only allowed with PROVIDER_MODE=sandbox)
CLOCK_NOW=2025-11-21T15:40:00.000Z        # = Fri Nov 21 2025 10:40 America/New_York (the Figma "now")
AUTH_SANDBOX_AUTOLOGIN=true               # sandbox only: requests without a session become the seeded owner (usr_maya)
SANDBOX_LATENCY=off                       # off | mock  (mock = replay the web mock latencies in sandbox providers)

SESSION_TTL_DAYS=30
TOKEN_ENCRYPTION_KEY=base64:REPLACE_WITH_32_RANDOM_BYTES_BASE64   # openssl rand -base64 32
MEDIA_PROXY_SECRET=REPLACE_ME                                     # HMAC for signed media pass-through URLs

GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
TIKTOK_CLIENT_KEY=
TIKTOK_CLIENT_SECRET=
META_APP_ID=
META_APP_SECRET=
META_GRAPH_VERSION=v24.0
SLACK_BOT_TOKEN=                          # optional (Slack channel list); sandbox returns the 4 seed channels
```
`env.ts` parses this with zod at boot and **refuses to start** if `NODE_ENV=production` and any of
`PROVIDER_MODE=sandbox`, `CLOCK_MODE!=system`, `AUTH_SANDBOX_AUTOLOGIN=true`; or if `PROVIDER_MODE=live` and a
provider's credentials are missing (only for providers that are enabled; Slack optional).

### 2.3 Vite proxy and shared consumption (apps/web)

`apps/web/vite.config.ts` additions:
```ts
import { defaultClientConditions, defineConfig } from 'vite'
export default defineConfig({
  // …existing plugins/alias…
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
             conditions: ['@smm/source', ...defaultClientConditions] },
  server: { proxy: { '/api': { target: 'http://localhost:3100', changeOrigin: false, xfwd: true } } },
  preview: { proxy: { '/api': { target: 'http://localhost:3100', changeOrigin: false } } },
})
```
`apps/web/tsconfig.app.json`: add `"customConditions": ["@smm/source"]` (moduleResolution is already `bundler`).
`apps/web/package.json`: `"@smm/shared": "workspace:*"`, `"zod": "4.6.7"` (only needed if web parses at runtime; web
mostly imports **types** from shared, plus small runtime constants such as `PLATFORM_LABEL`).
`apps/web/src/lib/types.ts` becomes `export * from '@smm/shared/…'`-style re-exports of the primitives, so existing
`@/lib/types` imports keep working.
Same-origin (via the proxy) means the session cookie is first-party, no CORS. In production the web build is served
from the same origin as `/api` (reverse proxy); if not, enable CORS with `credentials: true` for `WEB_ORIGIN` only.

### 2.4 Request validation (replaces nestjs-zod)
```ts
// common/zod.pipe.ts
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value)
    if (!r.success) throw new AppError(400, 'VALIDATION_FAILED', firstIssueMessage(r.error), { issues: r.error.issues })
    return r.data
  }
}
// common/zod.decorators.ts
export const ZBody = <T>(s: ZodType<T>) => Body(new ZodValidationPipe(s))
export const ZQuery = <T>(s: ZodType<T>) => Query(new ZodValidationPipe(s))
export const ZParam = <T>(name: string, s: ZodType<T>) => Param(name, new ZodValidationPipe(s))
```
Responses are typed with the shared `z.infer` types. In development, a `ResponseSchema(schema)` decorator + interceptor
parses every response with its shared schema and logs (not throws) mismatches, so contract drift shows up in logs/e2e.

---

## 3. Auth and tenancy

### 3.1 Sessions
- Opaque session token: 32 random bytes, base64url, in cookie `relay_session`: `HttpOnly; SameSite=Lax; Path=/;
  Secure` (Secure when `PUBLIC_URL` is https), `Max-Age = SESSION_TTL_DAYS`. DB stores `sha256(token)` only
  (`AuthSession.id`). Sliding expiry: `lastSeenAt` refreshed at most every 5 min; `User.lastActiveAt` updated at the
  same time (drives the Team table "Now"/"2h ago").
- `SessionGuard` (global `APP_GUARD`) resolves cookie → `AuthSession` → `User` + active `Membership` → attaches
  `RequestContext { userId, workspaceId, role, membershipId }`. `@Public()` opts out (health, auth start/callback,
  OAuth callbacks, media proxy which has its own HMAC).
- `@Ctx()` param decorator returns the `RequestContext`. **Every service method takes `ctx` first and every Prisma
  query filters by `ctx.workspaceId`** (or by a parent row already verified to be in it). Cross-workspace ids return
  404, never 403 (no existence leak). An e2e `tenancy` test seeds a second workspace (`ws_other`, `usr_other`) and
  asserts 404 on every id-taking endpoint.
- CSRF: SameSite=Lax + `OriginGuard` on non-GET/HEAD: `Origin` (or `Referer`) must equal `WEB_ORIGIN`/`PUBLIC_URL`.
  Supertest e2e helpers send the header.

### 3.2 Google sign-in (live)
- `GET /api/auth/google/start?redirect=/path` → creates `OAuthState{purpose:'signin', codeVerifier, payload:{redirect}}`
  → 302 to Google with scopes `openid email profile`, PKCE S256, `prompt=select_account`.
- `GET /api/auth/google/callback?code&state` → consume state (single-use, 10 min TTL) → exchange code → verify
  `id_token` (`OAuth2Client.verifyIdToken`, audience = client id) → upsert `User` by `googleSub` (fallback: match by
  verified email for users created by invite) → user must have an active membership **or** a pending invite for that
  email (accepted automatically on first sign-in, §5 settings) → else 302 to `/sign-in?error=no_workspace`.
  Create `AuthSession` for the user's most recent workspace → set cookie → 302 to `redirect` (validated to be a
  same-origin path).
- `POST /api/auth/logout` → delete session, clear cookie, 204.

### 3.3 Sandbox login
- `POST /api/auth/dev-login { userId?: string }` (sandbox only, 404 otherwise) → session for `userId ?? 'usr_maya'`.
- `GET /api/auth/dev-login?redirect=/` same, then 302 (used by the web sign-in page button "Continue as Maya Rahman").
- `AUTH_SANDBOX_AUTOLOGIN=true` (sandbox, non-production only): if a request has no valid session, the guard creates
  one for the seeded owner and sets the cookie on that response. This keeps first paint identical to Figma (no sign-in
  screen) in sandbox. Tests run with it **off** and log in explicitly.

### 3.4 Roles and permissions
Roles are the Settings ones: `owner > admin > editor > contributor > viewer`. `@Roles('editor')` = minimum role;
`RolesGuard` compares rank. Specific rules on top:

| Capability | Min role |
|---|---|
| All GET reads | viewer |
| Profile, own notification prefs, own draft | viewer (own data) — contributor+ for drafts |
| Create post (`POST /api/posts`) | contributor (if `workspace.requireApproval` and role = contributor → targets created as `draft`, `post.approvalStatus='pending'`) |
| Approve post (`POST /api/posts/:id/approve`) | editor |
| Schedule/reschedule/delete/restore/retry posts; retry/cancel/restore targets; analytics refresh/retry; drive sync | editor |
| Social accounts connect/reconnect/refresh/disconnect/remove/cancel | admin (refresh: editor) |
| Drive connect/disconnect/change folder | admin |
| Workspace settings, publishing defaults, Slack channel, team invite/role/remove/resend | admin |
| Change an owner's role, remove owner, assign `owner` | never via API (400/403) |

`TeamMember.access` (`'all' | number`) is enforced when publishing/scheduling: a member with restricted access may only
target accounts in `accessAccountIds` (403 `ACCOUNT_ACCESS_DENIED`). Owner/admin always have `all`.

---

## 4. Data model (Prisma schema, complete)

Conventions: string ids that match the web's ids (`usr_maya`, `acc_tt_studio`, `post_spring`, `job_8f21c4`,
`inv_alex`, `c1`); new ids are generated with the same prefixes (`acc_` + 10 base36, `post_` + 10 base36,
`job_` + 6 hex with a uniqueness retry, `inv_` + 10 base36). Times are `timestamptz` (UTC) except analytics days
(`date`). Table names are snake_case via `@@map`. Byte sizes are `BigInt` (decimal units: `sizeMb = bytes / 1e6`,
`GB = bytes/1e9`, `TB = bytes/1e12`, matching the UI's decimal math).

```prisma
generator client {
  provider            = "prisma-client"
  output              = "../src/generated/prisma"
  moduleFormat        = "esm"
  importFileExtension = "js"
  // Partial indexes are declared in the schema (not raw SQL) so later `migrate dev` runs never drop them.
  previewFeatures     = ["partialIndexes"]
}

datasource db {
  provider = "postgresql"
}

enum Platform {
  tiktok
  instagram
  facebook
  youtube
}
enum PublishStatus {
  draft
  scheduled
  processing
  published
  failed
  cancelled
}
enum ConnectionStatus {
  connected
  reauth
  disconnected
  connecting
}
enum MediaKind {
  video
  image
}
enum ThumbnailTone {
  sunset
  ocean
  forest
  studio
  night
  sand
  berry
  slate
}
enum Role {
  owner
  admin
  editor
  contributor
  viewer
}
enum OAuthPurpose {
  signin
  drive
  account_connect
  account_reconnect
}
enum SyncState {
  ok
  error
}
enum PauseReason {
  drive_disconnected
  account_disconnected
}
enum HealthState {
  operational
  degraded
}
enum ApprovalStatus {
  pending
  approved
}
enum TargetEventType {
  created
  scheduled
  queued
  fetched
  uploading
  published
  rejected
  retry_requested
  cancelled
  restored
  rescheduled
  paused
  resumed
  deleted
  undeleted
  committed                // worker reached the commit point (irreversible provider call next)
  published_after_cancel   // platform accepted the post although the target had been cancelled (§7.5)
  warning                  // best-effort post-publish step failed (thumbnail, playlist, comment toggle); target stays published
}

model Workspace {
  id                   String    @id
  name                 String
  slug                 String    @unique
  planLabel            String    @default("Pro plan")
  logo                 Json?                         // DriveImage snapshot { id, name, tone } | null
  timeZone             String    @default("America/New_York")   // IANA, settings TIME_ZONES values
  weekStart            String    @default("monday")             // monday | sunday | saturday
  autoRetry            Boolean   @default(true)
  stagger              Boolean   @default(true)
  requireApproval      Boolean   @default(true)
  slackChannel         String?
  slackWorkspaceName   String?
  analyticsRefreshedAt DateTime?
  sandbox              Json      @default("{}")      // sandbox scenario flags (§6.3); ignored in live mode
  createdAt            DateTime  @default(now())

  memberships   Membership[]
  invites       Invite[]
  sessions      AuthSession[]
  notificationPrefs NotificationPreference[]
  drive         DriveConnection?
  accounts      SocialAccount[]
  accountGroups AccountGroup[]
  posts         Post[]
  targets       PublishTarget[]
  drafts        PostDraft[]
  metrics       MetricDaily[]
  rates         WorkspaceRateDaily[]
  baselines     AccountBaseline[]
  calibration   AnalyticsCalibration?
  contents      ContentInsight[]
  syncStates    ProviderSyncState[]
  bestTimes     BestTimeSlot[]
  notifications Notification[]
  @@map("workspaces")
}

model User {
  id           String    @id
  email        String    @unique
  name         String
  googleSub    String?   @unique
  photo        Json?                               // DriveImage snapshot | null
  timeZone     String    @default("workspace")     // 'workspace' | IANA
  dateFormat   String    @default("mdy-12")        // mdy-12 | mdy-24 | dmy-24 | iso-24
  lastActiveAt DateTime?
  createdAt    DateTime  @default(now())

  memberships      Membership[]
  sessions         AuthSession[]
  invitesSent      Invite[]                 @relation("InviteInviter")
  notificationPrefs NotificationPreference[]
  postsCreated     Post[]                   @relation("PostCreator")
  drafts           PostDraft[]
  accountsDisconnected SocialAccount[]      @relation("AccountDisconnectedBy")
  targetEvents     TargetEvent[]
  @@map("users")
}

model Membership {
  id               String    @id @default(cuid())
  workspaceId      String
  userId           String
  role             Role
  accessAll        Boolean   @default(true)
  accessAccountIds String[]  @default([])          // used when accessAll = false
  createdAt        DateTime  @default(now())
  removedAt        DateTime?                       // removed members keep authorship (createdBy) history
  workspace        Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  user             User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@unique([workspaceId, userId])
  @@index([workspaceId, removedAt])
  @@map("memberships")
}

model Invite {
  id               String    @id                   // inv_*
  workspaceId      String
  email            String                          // lowercased
  role             Role
  accessAll        Boolean   @default(true)
  accessAccountIds String[]  @default([])
  invitedById      String
  invitedAt        DateTime  @default(now())
  lastSentAt       DateTime  @default(now())
  tokenHash        String    @unique               // sha256 of the join token (never the row id)
  acceptedAt       DateTime?
  revokedAt        DateTime?
  workspace        Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  invitedBy        User      @relation("InviteInviter", fields: [invitedById], references: [id], onDelete: NoAction)
  @@index([workspaceId])
  /// One pending invite per email per workspace. Partial: never use findUnique({ workspaceId_email }) — query with findFirst.
  @@unique([workspaceId, email], map: "invites_pending_email", where: raw("\"acceptedAt\" IS NULL AND \"revokedAt\" IS NULL"))
  @@map("invites")
}

model AuthSession {
  id          String    @id                        // sha256(token) hex
  userId      String
  workspaceId String
  createdAt   DateTime  @default(now())
  lastSeenAt  DateTime  @default(now())
  expiresAt   DateTime
  userAgent   String?
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@index([userId])
  @@index([expiresAt])
  @@map("auth_sessions")
}

model OAuthState {
  id           String       @id                    // the opaque `state` value
  purpose      OAuthPurpose
  platform     Platform?
  workspaceId  String?
  userId       String?
  codeVerifier String?
  payload      Json         @default("{}")         // { redirect } | { accountIds } | { pendingAccountId } | { popup: true }
  createdAt    DateTime     @default(now())
  expiresAt    DateTime
  consumedAt   DateTime?
  @@index([expiresAt])
  @@map("oauth_states")
}

model NotificationPreference {
  userId      String
  workspaceId String
  eventId     String                               // catalog id (shared/settings.ts NOTIFICATION_CATALOG)
  inApp       Boolean
  email       Boolean
  slack       Boolean
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@id([userId, workspaceId, eventId])
  @@map("notification_preferences")
}

model DriveConnection {
  id                  String    @id @default(cuid())
  workspaceId         String    @unique
  connected           Boolean
  googleEmail         String
  googleSub           String?
  scope               String    @default("https://www.googleapis.com/auth/drive.readonly")
  connectedSince      DateTime
  disconnectedAt      DateTime?
  lastSyncedAt        DateTime?
  syncIntervalMinutes Int       @default(15)
  contentFolderId     String                       // Drive folder id ('content-2025' in the seed)
  storageUsageBytes   BigInt    @default(0)
  storageLimitBytes   BigInt    @default(0)
  videosBytes         BigInt    @default(0)
  imagesBytes         BigInt    @default(0)
  otherBytes          BigInt    @default(0)
  brandFolderId       String?                      // folder listed by the logo/photo picker ('brand-assets')
  accessTokenEnc      String?
  refreshTokenEnc     String?
  tokenExpiresAt      DateTime?
  changesPageToken    String?
  workspace           Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  folders             DriveFolder[]
  files               DriveFile[]
  @@map("drive_connections")
}

model DriveFolder {
  pk            String          @id @default(cuid())
  connectionId  String
  driveId       String                             // exposed as DriveFolder.id
  name          String
  parentDriveId String?
  items         Int                                // direct children, as reported by the index
  videos        Int                                // subtree totals, as reported by the index
  images        Int
  subfolders    Int
  position      Int                                // index order among siblings
  connection    DriveConnection @relation(fields: [connectionId], references: [id], onDelete: Cascade)
  @@unique([connectionId, driveId])
  @@index([connectionId, parentDriveId])
  @@map("drive_folders")
}

model DriveFile {
  pk             String          @id @default(cuid())
  connectionId   String
  driveId        String                            // exposed as DriveFile.id; the post media reference
  name           String
  mimeType       String
  kind           MediaKind
  tone           ThumbnailTone                     // placeholder palette until thumbnails stream
  parentDriveId  String
  durationSec    Int?
  sizeBytes      BigInt
  modifiedAt     DateTime                          // UTC midnight of the Drive modified date in the seed
  modifiedByName String
  width          Int
  height         Int
  format         String                            // MP4 | MOV | JPG | PNG
  codecs         String?
  starred        Boolean         @default(false)
  sharedWithMe   Boolean         @default(false)   // Drive "Shared with me" view
  thumbnailLink  String?
  webViewLink    String?
  trashed        Boolean         @default(false)
  indexOrder     Int                               // stable tie-break = Drive listing order
  connection     DriveConnection @relation(fields: [connectionId], references: [id], onDelete: Cascade)
  @@unique([connectionId, driveId])
  @@index([connectionId, parentDriveId])
  @@index([connectionId, modifiedAt])
  @@map("drive_files")
}

model SocialAccount {
  id                String           @id           // acc_*
  workspaceId       String
  platform          Platform
  externalId        String?                        // TikTok open_id | IG user id | FB page id | YT channel id (null while pending)
  name              String
  handle            String                         // '@handle' or 'facebook.com/<page>'
  initials          String
  accountType       String                         // Business | Creator | Page | Channel | Brand channel
  status            ConnectionStatus
  reconnecting      Boolean          @default(false)
  syncing           Boolean          @default(false)
  audienceCount     Int?
  audienceTz        String           @default("America/New_York")
  profileUrl        String?
  accessTokenEnc    String?
  refreshTokenEnc   String?
  tokenExpiresAt    DateTime?
  scopes            String[]         @default([])
  providerMeta      Json             @default("{}")  // { igUserId, fbPageId, uploadsPlaylistId, sandbox: {...} }
  lastSyncedAt      DateTime?
  disconnectedAt    DateTime?
  disconnectedById  String?
  position          Int                            // insertion order (list order inside a platform group); unique per workspace — max+1 races fail with P2002 and retry
  createdAt         DateTime         @default(now())
  deletedAt         DateTime?                      // soft delete keeps target history labels
  workspace         Workspace        @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  disconnectedBy    User?            @relation("AccountDisconnectedBy", fields: [disconnectedById], references: [id], onDelete: SetNull)
  targets           PublishTarget[]
  groupMembers      AccountGroupMember[]
  metrics           MetricDaily[]
  baselines         AccountBaseline[]
  contentTargets    ContentInsightTarget[]
  /// Partial: a removed (soft-deleted) account can be connected again. Use findFirst with deletedAt: null, not findUnique.
  @@unique([workspaceId, platform, externalId], map: "social_accounts_active_external_key", where: raw("\"deletedAt\" IS NULL"))
  @@unique([workspaceId, position])
  @@index([workspaceId, status])
  @@map("social_accounts")
}

/// Analytics / Overview account filter keys ('northwind.studio' spans the TikTok and Instagram accounts).
model AccountGroup {
  id          String     @id @default(cuid())
  workspaceId String
  key         String                               // URL value, e.g. 'northwind.studio'
  label       String                               // '@northwind.studio'
  platforms   Platform[]                           // platforms the group publishes to (may have no data yet)
  position    Int
  workspace   Workspace  @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  members     AccountGroupMember[]
  @@unique([workspaceId, key])
  @@map("account_groups")
}

model AccountGroupMember {
  groupId   String
  accountId String
  group     AccountGroup  @relation(fields: [groupId], references: [id], onDelete: Cascade)
  account   SocialAccount @relation(fields: [accountId], references: [id], onDelete: Cascade)
  @@id([groupId, accountId])
  @@map("account_group_members")
}

model Post {
  id             String          @id               // post_*
  seq            Int             @unique @default(autoincrement())  // Monitoring list order = seq DESC
  workspaceId    String
  title          String
  tone           ThumbnailTone
  timezone       String                            // IANA zone of the wall-clock schedule
  sharedCaption  String          @default("")
  createdById    String
  createdAt      DateTime        @default(now())
  approvalStatus ApprovalStatus?
  idempotencyKey String?                           // client `Idempotency-Key` of POST /api/posts (double-submit guard)
  deletedAt      DateTime?
  workspace      Workspace       @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  createdBy      User            @relation("PostCreator", fields: [createdById], references: [id], onDelete: NoAction)
  media          PostMedia[]
  targets        PublishTarget[]
  contents       ContentInsight[]
  @@index([workspaceId, deletedAt])
  @@unique([workspaceId, idempotencyKey])
  @@map("posts")
}

/// Drive reference + metadata snapshot taken at schedule time (Monitoring shows the snapshot).
model PostMedia {
  postId        String
  position      Int
  driveFileId   String                             // Drive id; resolves via DriveFile(connectionId, driveId) when indexed
  name          String
  kind          MediaKind
  durationSec   Int?
  durationLabel String                             // as displayed ('11:02'); '' for images
  sizeMb        Float
  width         Int?
  height        Int?
  format        String
  post          Post   @relation(fields: [postId], references: [id], onDelete: Cascade)
  @@id([postId, position])
  @@map("post_media")
}

/// Tenancy invariant (enforced by the trigger `publish_targets_same_workspace` in the init migration, which Prisma does
/// not model): workspaceId = post.workspaceId = account.workspaceId. Always copy workspaceId from the post.
model PublishTarget {
  id               String         @id              // job_xxxxxx (= Monitoring job id = Calendar target id)
  postId           String
  workspaceId      String
  accountId        String
  platform         Platform
  position         Int
  status           PublishStatus
  scheduledAt      DateTime?                       // null = unscheduled draft
  scheduleVersion  Int            @default(0)      // bumped on every (re)schedule → stale delayed jobs no-op
  armSeq           Int            @default(0)      // bumped on every arm(); part of the BullMQ job id, so a re-arm is never a duplicate
  publishedAt      DateTime?
  progress         Int?                            // 0–100 while processing
  bytesTransferred BigInt?
  retried          Boolean        @default(false)
  attempt          Int            @default(0)
  cancelledFrom    PublishStatus?
  error            Json?                           // JobError snapshot (kept after retry/cancel)
  pausedReason     PauseReason?
  settings         Json           @default("{}")   // TargetSettings (platform-specific, from the draft)
  caption          String?                         // resolved caption/description at create time
  externalPostId   String?
  externalUrl      String?
  committedAt      DateTime?                       // set by the worker right before the irreversible provider call; no cancel after it
  providerState    Json           @default("{}")   // resumable upload URI, IG container id, TikTok publish_id…
  queueJobId       String?                         // BullMQ job id currently armed
  updatedAt        DateTime       @updatedAt
  post             Post           @relation(fields: [postId], references: [id], onDelete: Cascade)
  workspace        Workspace      @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  account          SocialAccount  @relation(fields: [accountId], references: [id], onDelete: NoAction)
  events           TargetEvent[]
  @@index([workspaceId, status])
  @@index([workspaceId, scheduledAt])
  @@index([postId, position])
  @@index([accountId, status])
  /// Due-target scan used by the sweep.
  @@index([scheduledAt], map: "publish_targets_due", where: raw("status = 'scheduled' AND \"pausedReason\" IS NULL"))
  @@map("publish_targets")
}

model TargetEvent {
  id       String          @id @default(cuid())
  targetId String
  type     TargetEventType
  at       DateTime
  actorId  String?
  meta     Json            @default("{}")          // { code, progress, from, to, … }
  target   PublishTarget   @relation(fields: [targetId], references: [id], onDelete: Cascade)
  actor    User?           @relation(fields: [actorId], references: [id], onDelete: SetNull)
  @@index([targetId, at])
  @@map("target_events")
}

model PostDraft {
  userId      String
  workspaceId String
  data        Json                                 // create-post Draft (minus showErrors/touched)
  updatedAt   DateTime  @updatedAt
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@id([userId, workspaceId])
  @@map("post_drafts")
}

/// Platform-reported daily metrics per account (synced by insights jobs). Floats: the sandbox splits platform series by audience share.
model MetricDaily {
  accountId   String
  date        DateTime      @db.Date
  workspaceId String
  platform    Platform
  views       Float
  engagements Float
  published   Float
  failed      Float
  likes       Float?                               // live insights (null in the sandbox seed, which uses baselines)
  comments    Float?
  shares      Float?
  saves       Float?
  reach       Float?
  account     SocialAccount @relation(fields: [accountId], references: [id], onDelete: Cascade)
  workspace   Workspace     @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@id([accountId, date])
  @@index([workspaceId, date])
  @@map("metric_daily")
}

model WorkspaceRateDaily {
  workspaceId String
  date        DateTime  @db.Date
  rate        Float                                // workspace engagement rate %, all platforms
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@id([workspaceId, date])
  @@map("workspace_rate_daily")
}

/// Platform-reported totals for the reference period (BASE in the mock), per account.
model AccountBaseline {
  accountId   String
  periodEnd   DateTime      @db.Date
  workspaceId String
  platform    Platform
  periodDays  Int
  views       Float
  reach       Float?
  likes       Float
  comments    Float
  shares      Float
  saves       Float?
  engRate     Float
  posts       Float
  account     SocialAccount @relation(fields: [accountId], references: [id], onDelete: Cascade)
  workspace   Workspace     @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@id([accountId, periodEnd])
  @@map("account_baselines")
}

/// Sandbox-only KPI calibration (DESIGN_KPI in the mock). Absent row = identity calibration.
model AnalyticsCalibration {
  workspaceId String    @id
  views       Float
  reach       Float
  likes       Float
  comments    Float
  shares      Float
  engagement  Float                                // Overview 'Total engagement' delta (+8.1)
  engRatePt   Float
  engRate     Float
  prevPosts   Float
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@map("analytics_calibration")
}

model ContentInsight {
  id             String     @id @default(cuid())   // c1…c17 in the seed; cuid otherwise
  workspaceId    String
  platform       Platform?                         // set for synced platform posts
  externalPostId String?                           // platform post id (unique per workspace + platform)
  postId         String?                           // link to a Relay post when published through Relay
  title       String
  tone        ThumbnailTone
  publishedOn DateTime   @db.Date
  views       Int
  engRate     Float
  likes       Int
  comments    Int
  shares      Int?
  workspace   Workspace  @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  post        Post?      @relation(fields: [postId], references: [id], onDelete: SetNull)
  targets     ContentInsightTarget[]
  @@index([workspaceId, publishedOn])
  @@unique([workspaceId, platform, externalPostId])
  @@map("content_insights")
}

model ContentInsightTarget {
  contentId String
  position  Int
  platform  Platform
  accountId String
  weight    Float
  content   ContentInsight @relation(fields: [contentId], references: [id], onDelete: Cascade)
  account   SocialAccount  @relation(fields: [accountId], references: [id], onDelete: Cascade)
  @@id([contentId, position])
  @@map("content_insight_targets")
}

model ProviderSyncState {
  workspaceId String
  platform    Platform
  status      SyncState
  lastSyncAt  DateTime                             // last SUCCESSFUL sync
  code        Int?
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@id([workspaceId, platform])
  @@map("provider_sync_states")
}

/// Global platform API health (Settings › Integrations), fed by a status poller (sandbox: seeded).
/// Notification outbox (publish_failed, account_reauth, drive_issue, …). Delivery (in-app/email/Slack) reads it.
model Notification {
  id          String    @id @default(cuid())
  workspaceId String
  userId      String?                              // null = every member subscribed to the event
  eventId     String                               // NOTIFICATION_CATALOG id
  payload     Json      @default("{}")
  createdAt   DateTime  @default(now())
  readAt      DateTime?
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@index([workspaceId, createdAt])
  @@map("notifications")
}

model PlatformStatus {
  platform  Platform    @id
  health    HealthState
  label     String
  updatedAt DateTime    @updatedAt
  @@map("platform_status")
}

model BestTimeSlot {
  workspaceId String
  position    Int
  date        DateTime  @db.Date
  minutes     Int
  label       String
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  @@id([workspaceId, position])
  @@map("best_time_slots")
}
```

Validated: `prisma validate` passes, the single migration `20251121000000_init` creates 28 tables, `migrate deploy` on
an empty database followed by `migrate diff --from-config-datasource --to-schema` is empty, and the generated client
type-checks under tsc 7. The migration ends with the tenancy trigger `publish_targets_same_workspace` (§0 note 15).

Partial indexes (declared in the schema with `previewFeatures = ["partialIndexes"]` so `migrate dev` never drops
them; columns are camelCase): `invites_pending_email` (`"acceptedAt" IS NULL AND "revokedAt" IS NULL`),
`social_accounts_active_external_key` (`"deletedAt" IS NULL`) and `publish_targets_due`
(`status = 'scheduled' AND "pausedReason" IS NULL`). See §0 note 15 for the other F schema additions.

### 4.1 Token encryption (`infra/crypto/token-cipher.service.ts`)
AES-256-GCM via `node:crypto`. Key = `TOKEN_ENCRYPTION_KEY` (32 bytes, base64; `base64:` prefix stripped), or
`TOKEN_ENCRYPTION_KEYS` for rotation (both in `env.ts` and `.env.example`).
Ciphertext format `v1:<keyId>:<iv b64url 12B>:<tag b64url 16B>:<ct b64url>`; AAD = `${table}:${rowId}:${column}`
so a ciphertext cannot be moved to another row. `keyId` allows rotation (`TOKEN_ENCRYPTION_KEYS=k1:…,k2:…`, newest
encrypts, all decrypt). Only `TokenService` decrypts; tokens never leave the process (never in DTOs or logs; pino
redaction paths `*.accessToken*`, `*.refreshToken*`, `req.headers.cookie`, `req.headers.authorization`). Sandbox seed
stores encrypted fake tokens (`sandbox-<accountId>`) so the same code path runs in both modes.

### 4.2 Canonical-model decisions (unifying the mocks)
| Concept | Canonical source | Replaces |
|---|---|---|
| Social account id | Accounts ids `acc_tt_studio`, `acc_tt_lena`, `acc_ig_studio`, `acc_ig_shop`, `acc_ig_lena`, `acc_fb_studio`, `acc_fb_outlet`, `acc_yt_studio`, `acc_yt_archive` | monitoring `tt-studio…`, calendar `tt-northwind-studio…`, create-post `tt_northwind…` |
| Account display label | `handle` for TikTok/Instagram, `name` for Facebook/YouTube (`accountDisplayLabel()` in shared) | per-feature handle strings |
| Analytics/Overview filter key | `AccountGroup.key` with member accounts | `ACCOUNTS[].share`, `ACCOUNT_OPTIONS` |
| Posts + targets | **Monitoring dataset** (64 posts / 182 targets), stored once in `posts`/`publish_targets`; Calendar, Overview, Create-post occupancy, Drive "scheduled posts" and session badge all read it | calendar `postsDb`, overview `upcoming/recent` literals, create-post `EXISTING_POSTS` |
| Job/target id | Monitoring `job_xxxxxx` | calendar `post_NNN_tJ`, create-post `job_<base36>_<i>` |
| Drive files | `features/drive/data.ts` (19 files + 11 folders) + 6 brand images for the logo/photo picker | create-post `DRIVE_FILES`, settings `DRIVE_IMAGES` |
| Platform analytics | Analytics mock (Figma series + seeded 180-day history + BASE + calibration + 17 content rows), stored per account | overview `VIEWS_K/SPARK/ENGAGEMENT_K`, overview KPI literals |
| People | Settings team (`Lena Ortiz`) + `usr_daniel` (Daniel Okafor) as a *removed* member so authorship resolves | monitoring `Lena Fischer` |
| Clock | One `ClockService` (§8) | `CALENDAR_NOW`, `MOCK_NOW`, `TODAY=21`, `INDEX_TODAY`, `Date.now()` in drive/analytics/accounts |

---

## 5. API surface

### 5.1 Conventions
- Base path `/api`. JSON in/out (`application/json`), except CSV export and OAuth redirects/popup pages.
- Responses use the **existing web TS shapes** (now defined as zod schemas in `@smm/shared`, the web imports the
  inferred types). Additive fields are allowed and listed as **+**. Aggregates (counts, KPIs, summaries, preformatted
  strings the UI already expects from the server) are computed server-side.
- Epoch-ms fields stay epoch ms (`lastSyncedAt`, `refreshedAt`, `lastSyncAt`) because the client does arithmetic on
  them against `appNow()` (§10.2).
- **Error format** (every non-2xx):
  ```json
  { "error": { "code": "NOT_FOUND", "message": "No publishing job with id “job_x”.", "details": {} } }
  ```
  `message` is always human readable (the web `PageError`/`JobDrawerError` render it). Codes:
  `VALIDATION_FAILED`(400) `UNAUTHENTICATED`(401) `FORBIDDEN`/`ACCOUNT_ACCESS_DENIED`(403) `NOT_FOUND`(404)
  `CONFLICT`/`INVALID_TRANSITION`/`SLUG_TAKEN`/`ALREADY_MEMBER`/`INVITE_PENDING`/`DRIVE_NOT_CONNECTED`(409)
  `UNPROCESSABLE`/`IN_THE_PAST`/`FILE_NOT_IN_DRIVE`(422) `DRIVE_REAUTH_REQUIRED`(424)
  `PROVIDER_UNAVAILABLE`(502/503, `details.platform`, `details.providerStatus`) `INTERNAL`(500).
  `ApiExceptionFilter` maps `AppError`, Nest `HttpException`, Prisma `P2002`→409, `P2025`→404.
- Pagination: only Monitoring is paginated (page-based, `page` clamped to `[1,pageCount]`, sizes 8 posts / 16 targets).
  Every other list is small and returned whole.
- Ids in paths are validated with `z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)`.

### 5.2 Endpoint table
Guard column: `P` = public, `V/C/E/A` = min role viewer/contributor/editor/admin, `S` = sandbox-only.

| # | Method & path | Request (zod, in `@smm/shared`) | Response | Guard | Replaces (web) |
|---|---|---|---|---|---|
| **auth/session** |||||
| 1 | `GET /api/health` | — | `{ ok, db, redis, providerMode, clock }` | P | — |
| 2 | `GET /api/auth/google/start?redirect=` | `AuthStartQuery` | 302 Google | P | new sign-in page |
| 3 | `GET /api/auth/google/callback?code&state` | — | 302 app / `/sign-in?error=` | P | — |
| 4 | `POST /api/auth/dev-login` / `GET …?redirect=` | `DevLoginBody {userId?}` | 204 / 302 | P,S | sign-in "Continue as Maya" |
| 5 | `POST /api/auth/logout` | — | 204 | V | — |
| 6 | `GET /api/session` | — | `Session` **+** `user.id`, `workspace.id`, `workspace.timeZone`, `workspace.weekStart`, `role`, `clock: ClockInfo`, `providerMode` | V | `sessionQueryOptions` |
| **overview** |||||
| 7 | `GET /api/overview?range=&account=` | `OverviewQuery {range: '7d'\|'30d'\|'90d' = '30d', account: string = 'all'}` | `OverviewData` | V | `overviewQueryOptions` |
| (8) | resolve attention | — | — | — | `useResolveAttention` dispatches to #44 (retry) or #24 (reconnect); no extra endpoint |
| **analytics** |||||
| 9 | `GET /api/analytics/meta` | — | `AnalyticsMeta { dataStart, dataEnd, maxRangeDays: 90, historyDays: 180, accounts: { value, label, platforms: Platform[], accountIds: string[] }[] }` | V | static `ACCOUNTS/DATA_START/DATA_END` |
| 10 | `GET /api/analytics?from&to&platform&account` | `AnalyticsQuery` (iso dates in [dataStart,dataEnd], from≤to, span≤90; platform enum\|'all'; account 'all'\|group key) | `AnalyticsData` | V | `analyticsQueryOptions` |
| 11 | `POST /api/analytics/refresh` | — | `RefreshResult { failed: Platform[] }` | E | `useRefreshAnalytics` |
| 12 | `POST /api/analytics/sync/:platform/retry` | `PlatformParam` | `{ platform }` (web unwraps) | E | `useRetryPlatformSync` |
| 13 | `GET /api/analytics/best-times?limit=3` | `{ limit ≤ 10 }` | `BestTime[]` | V | `BEST_TIMES` |
| **drive & library** |||||
| 14 | `GET /api/drive` | — | `DriveState` (+ `connectedSinceIso`) | V | `driveQueryOptions` |
| 15 | `GET /api/drive/folders` | — | `DriveFolder[]` (whole tree incl. root, depth-first by position) | V | `DRIVE_FOLDERS`, `folderChain`, `childFolders` |
| 16 | `GET /api/drive/listings/:id` | id = folder id \| `shared`\|`recent`\|`starred` | `DriveListing` | V | `driveListingQueryOptions` |
| 17 | `GET /api/drive/files?ids=a,b` | `{ ids: string[] ≤ 200 }` | `DriveFile[]` (unknown/trashed omitted, input order) | V | `FILE_BY_ID`, `driveFileById` |
| 18 | `GET /api/drive/images` | — | `{ path: string; images: DriveImage[] }` | V | `DRIVE_IMAGES` (settings picker) |
| 19 | `POST /api/drive/connect` | `{ popup?: boolean }` | `{ authorizeUrl: string \| null; state: DriveState \| null }` (sandbox: url null, state returned) | A | `useConnectDrive` |
| 20 | `GET /api/drive/oauth/callback` | — | popup HTML (`postMessage('relay:drive-connected')`) or 302 | P (state) | — |
| 21 | `POST /api/drive/disconnect` | — | `DriveState` | A | `useDisconnectDrive` |
| 22 | `POST /api/drive/sync` | — | `DriveState` **+** `changes: number` | E | `useSyncDrive` |
| 23 | `PUT /api/drive/folder` | `{ folderId }` (not a view id) | `DriveState` | A | `useChangeDriveFolder` |
| 23b | `GET /api/library/files?folderId=` | `{ folderId? }` (default content folder) | `DriveFile[]` (subtree, modified desc, indexOrder tie-break) | V | `libraryFilesQueryOptions`, create-post `driveFilesQueryOptions` |
| 23c | `GET /api/media/:token` | HMAC token | byte stream from Drive (Range supported) | P (HMAC) | — (platform pull URLs, §6.6) |
| **accounts** |||||
| 24 | `POST /api/accounts/reconnect` | `{ accountIds: string[] (1..50) }` | `{ accounts: SocialAccount[]; authorizeUrls: { accountId, url }[] }` | A | `useReconnectAccounts`, create-post `useReconnectAccount`, overview reconnect |
| 25 | `GET /api/accounts` | — | `SocialAccount[]` **+** `audienceTz`, `profileUrl`, `hasTargets` | V | `accountsQueryOptions` (accounts + create-post), `CALENDAR_ACCOUNTS`, monitoring `ACCOUNTS` |
| 26 | `GET /api/accounts/:id` | — | `SocialAccount` | V | polling during OAuth |
| 27 | `POST /api/accounts/connections` | `{ platform, id: /^acc_[a-z0-9]{4,20}$/ }` | 201 `{ account: SocialAccount; authorizeUrl: string \| null }` | A | `useConnectAccount` |
| 28 | `DELETE /api/accounts/connections/:id` | — | `SocialAccount` (removed pending row) | A | `useCancelConnection` |
| 29 | `GET /api/oauth/:platform/callback` | — | popup HTML that posts a message and closes | P (state) | — |
| 30 | `POST /api/accounts/refresh` | `{ accountIds }` | `SocialAccount[]` | E | `useRefreshAccounts` |
| 31 | `POST /api/accounts/:id/disconnect` | — | `SocialAccount` | A | `useDisconnectAccount` |
| 32 | `DELETE /api/accounts/:id` | — | `SocialAccount` | A | `useRemoveAccount` |
| **calendar / posts** |||||
| 33 | `GET /api/calendar/posts?month=YYYY-MM` | `{ month }` | `CalendarPost[]` | V | `calendarQueryOptions` |
| 34 | `GET /api/calendar/occupancy?from&to` | dates, span ≤ 62 days | `Record<'YYYY-MM-DD', number[]>` (minutes, workspace TZ, distinct per post) | V | `EXISTING_POSTS` |
| 35 | `PATCH /api/posts/:id/schedule` | `RescheduleBody { changes: {targetId, at}[]; timezone? }` | `CalendarPost` | E | `useReschedulePost` |
| 36 | `DELETE /api/posts/:id` | — | `CalendarPost` (full pre-delete record) | E | `useDeletePost` |
| 37 | `POST /api/posts/:id/restore` | — | `CalendarPost` | E | Undo in `useDeletePost` |
| 38 | `POST /api/posts/:id/retry?wait=true` | `{ wait?: boolean }` | `CalendarPost` (after settle when `wait`, ≤ 15 s) | E | `useRetryPost` |
| 39 | `POST /api/posts/:id/approve` | — | `CalendarPost` | E | (no UI yet) |
| **create post** |||||
| 40 | `GET /api/drafts/current` | — | `Draft \| null` | C | `draftStore` seed / `getSavedDraft` |
| 41 | `PUT /api/drafts/current` | `{ draft: DraftShape }` (shape-only validation) | `{ ok: true, savedAt }` | C | `useSaveDraft` |
| 42 | `POST /api/posts` | `{ draft: Draft; mode: 'now'\|'schedule' }` | 201 `ScheduleResult` (server-built title + job ids) | C | `useSchedulePosts` |
| **monitoring** |||||
| 43 | `GET /api/monitoring/jobs?status&platform&account&range&q&page&grouped` | `MonitoringQuery` | `JobsPage` | V | `jobsQueryOptions` |
| 44 | `POST /api/monitoring/jobs/retry` | `{ ids: string[] (1..500) }` | `Outcome` | E | `useRetryTargets`, overview Retry |
| 45 | `POST /api/monitoring/jobs/cancel` | `{ ids }` | `Outcome` | E | `useCancelTargets` |
| 46 | `POST /api/monitoring/jobs/restore` | `{ ids }` | `Outcome` | E | `useRestore` |
| 47 | `GET /api/monitoring/jobs/failed-count` | — | `{ count }` (web unwraps to number) | V | `failedJobsCountQueryOptions` |
| 48 | `GET /api/monitoring/jobs/export?…filters` | `MonitoringQuery` minus page/grouped | `text/csv` + `X-Total-Count`, `Content-Disposition: attachment; filename=relay-post-monitoring.csv` | V | `exportJobsCsv` |
| 49 | `GET /api/monitoring/jobs/:jobId` | — | `JobDetail` / 404 "No publishing job with id “<id>”." | V | `jobDetailQueryOptions` |
| **settings** |||||
| 50 | `GET /api/settings/workspace` / `PUT` | `WorkspaceSettings` | `WorkspaceSettings` (key order fixed) | V / A | `workspaceSettingsQueryOptions`, `useUpdateWorkspace` |
| 51 | `GET /api/settings/team` | — | `TeamMember[]` | V | `teamQueryOptions` |
| 52 | `POST /api/settings/team/invites` | `{ email, role: AssignableRole }` | 201 `TeamMember` | A | `useInviteMember` |
| 53 | `PATCH /api/settings/team/:id` | `{ role: AssignableRole }` | `TeamMember` | A | `useChangeRole` |
| 54 | `DELETE /api/settings/team/:id` | — (member or invite id) | 204 | A | `useRemoveMember` |
| 55 | `POST /api/settings/team/invites/:id/resend` | — | `TeamMember` (+ `inviteUrl`) | A | `useResendInvite` |
| 55b | `POST /api/settings/team/invites/:id/link` | — | `{ url }` (fresh token; POST because it rotates the token, so OriginGuard applies — REVIEW F21) | A | copy-invite-link |
| 55c | `POST /api/invites/accept` | `{ token }` | 204 (+ session if new user via Google) | P | (no UI yet) |
| 56 | `GET /api/me/profile` / `PUT` | `Profile` (email ignored) | `Profile` | V | `profileQueryOptions`, `useUpdateProfile` |
| 57 | `GET /api/me/notifications` | — | `NotificationSettings` | V | `notificationsQueryOptions` |
| 58 | `PATCH /api/me/notifications/events/:eventId` | `{ channel: 'inApp'\|'email'\|'slack', on: boolean }` | `NotificationEvent` | V | `useToggleNotification` |
| 59 | `PUT /api/settings/notifications/slack` | `{ channel }` | `{ channel, workspace }` | A | `useSetSlackChannel` |
| 60 | `GET /api/settings/notifications/slack/channels` | — | `{ value, description }[]` | V | `SLACK_CHANNELS` |
| 61 | `GET /api/settings/integrations` | — | `IntegrationsData` | V | `integrationsQueryOptions` |
| 62 | `PATCH /api/settings/publishing-defaults` | `{ key: 'autoRetry'\|'stagger'\|'requireApproval', on }` | `PublishingDefaults` | A | `useUpdatePublishingDefault` |
| **dev (sandbox only, 404 otherwise)** |||||
| 63 | `GET/POST /api/dev/clock` | `{ now?: ISO; advanceMinutes?: number; mode?: 'fixed'\|'offset' }` | `ClockInfo` | S,V | — |
| 64 | `POST /api/dev/reseed` | — | 204 (truncate + seed + reset queues) | S,A | — |
| 65 | `PATCH /api/dev/scenario` | partial `SandboxScenario` | scenario | S,A | — |

Mutating endpoints that change counts shown elsewhere document which web caches the client must invalidate (§10.3).

### 5.3 Per-feature server logic (the parts that are not obvious from §5.2)

**Session (#6).** `user` from `User` (firstName = first whitespace token; initials = first letters of the first two
words, uppercased — `initialsOf()` moved to shared). `workspace.initial` = first non-space char uppercased.
`members` = memberships with `removedAt IS NULL` (5). `connectedAccounts` = all non-deleted social accounts, every status
(9). `drive` from `DriveConnection` (`usedTb = round2(storageUsageBytes/1e12)`, `totalTb = storageLimitBytes/1e12`;
`connected=false` with empty email/0 when never connected). `failedJobs` = `count(publish_targets where status=failed
and post not deleted)` (3). `clock` = `ClockInfo { now: ISO, nowMs, today: 'YYYY-MM-DD' (workspace TZ), timeZone,
mode, frozen }`.

**Overview (#7)** — a projection, no own table:
- Window = last N days ending `dataEnd` (= analytics `dataEnd`), previous window = N days before.
- `published`, `views`, `engagementRate`, `platformSplit` = `AnalyticsEngine.compute({from,to,platform:'all',account})`
  (same function as #10 → always agree). `published.value = metrics.posts.value`, `delta = metrics.posts.delta`;
  `views.value = compact(metrics.views.value)`, `deltaPct = round1(metrics.views.delta)`; `engagementRate = round1
  (metrics.engRate.value)` / `deltaPt = round1(delta)`; `platformSplit` = `byPlatform` rows in order tiktok, instagram,
  youtube, facebook with `value = compact(views)`, `deltaPct = round(per-platform views delta)`.
- `engagement.value = compact(likes+comments+shares+saves)` over the window; `deltaPct` = the same calibrated pct-delta
  formula with calibration key `engagement` (seed 8.1).
- `trend` = N points from the engine's daily series: `views = Σ visible platforms`, `engagement = engagements`,
  `spark = round1(views / max(views in window) * 180)` (fits the fixed 0–200 domain).
- `scheduled.value` = count of targets with status `scheduled` (36). `nextAt/nextLabel` from the earliest **upcoming
  post** = a non-deleted post whose targets include ≥1 `scheduled` with `scheduledAt > now` and none `processing`,
  `published` or `failed` (posts already "going out" are not "next"); formatted in workspace TZ: `h:mm a`;
  label `today at …` / `tomorrow at …` / `EEE, MMM d at …`.
- `attention` = failed targets (post not deleted) ordered by `scheduledAt desc`, then accounts with status `reauth`
  ordered by `position`. Failed: `id = target.id`, `title = post.title`, `context = "${PLATFORM_LABEL} · ${displayLabel}"`,
  `reason = error.short`, `action = error.remedy === 'reconnect' ? 'details' : 'retry'`. Reauth: `id = account.id`,
  `title = accountLabel` (`@handle` if handle starts with `@`, else name), `context = "${platform==='facebook' ?
  'Facebook Page' : PLATFORM_LABEL} · token expires in N days" | "… · token expired"`, `reason = 'Token expires in N
  days' | 'Token expired'`, `action = 'reconnect'`. `metrics.attention.{failed,reauth}` = counts of this list.
- `upcoming` = upcoming posts ascending, limit 4: `when` = `Today · h:mm a` / `Tomorrow · h:mm a` / `EEE, MMM d · h:mm a`,
  `whenShort` = `Today · …` / `Tomorrow · …` / `EEE · h:mm a`; `platforms` = targets' platforms in target order.
- `recent` = posts with a target `published` in `(now−24h, now]`, by latest publishedAt desc, limit 4; `meta =
  "${relative} · ${compact(views)} views"`, relative = `Nh ago` (floor hours, min 1) / `Yesterday`; views = Σ linked
  `ContentInsight.views` (0 if none).
- Account filter scopes metrics/split/trend via the group; attention/upcoming/recent stay workspace-wide (unspecified
  in the UI; documented choice).
- Validation: invalid `range` → 400; unknown `account` → 400 `Unknown account filter`.

**Analytics (#9–#13).** `AnalyticsEngine` is a line-by-line port of `buildAnalytics()` (`apps/web/src/features/
analytics/api.ts` l.278–452) operating on rows loaded from `metric_daily`, `workspace_rate_daily`,
`account_baselines`, `analytics_calibration`, `content_insights(+targets)`:
- Day index `i` over 180 days ending `dataEnd` (`dataEnd = max(metric_daily.date)` capped at clock today; seed
  2025-11-21). `dataStart = dataEnd − 89`. `last30 = idx 150–179`.
- "Series for platform p in scope" = Σ over accounts in scope (`all` = every account; group = its members) of the
  account's daily rows. Because the seed splits each platform series by audience share, Σ(scope) equals
  `series × share` of the mock to within 1 ulp; every published figure is checked as a **formatted string** in e2e.
- `visiblePlatforms`, `hasData` (`all` or group has ≥1 member account with rows), `platformRow`, `totals`,
  `RATE_CAL = calibration.engRate / viewsWeightedEngRate(last30, all)`, `PREV_CAL` (computed per request from the
  workspace series at full scope, memoised per `(workspaceId, dataEnd)`), deltas, `reachExcludes`, `daily`, `content`
  exactly as in the mock. No calibration row → `RATE_CAL=1`, `PREV_CAL={…:1, engRate:0}`.
- `refreshedAt = workspace.analyticsRefreshedAt`; `sync` from `provider_sync_states` (all 4 platforms always).
- Refresh (#11): for p in tiktok, instagram, youtube, facebook: `InsightsProvider.sync(workspace, p)`; ok → state
  `{ok, lastSyncAt: now, code:null}`; failure → `{error, lastSyncAt: unchanged, code: providerStatus}` and push p;
  `analyticsRefreshedAt = now` always; 200 `{failed}`. All four failing → 503 `PROVIDER_UNAVAILABLE`.
- Retry (#12): sync one platform; ok → state ok (refreshedAt untouched); fail → 503 with the new code.
- Meta (#9): groups ordered by `position` → `{ value: key, label, platforms, accountIds }`.

**Drive (#14–#23c).** `DriveState` = connection + `folder` (content folder row; fallback to the first root child
subtree folder named by `DEFAULT_CONTENT_FOLDER` if missing) + `path` (names root→folder joined ` / `).
`connectedSince` = `MMM d, yyyy` (en-US, workspace TZ). `autoSync = "Every ${n} minutes"`, `scope =
'Read-only (drive.readonly)'` when the scope is drive.readonly. `storage = { usedTb: round2(usage/1e12), totalTb:
limit/1e12, videosGb: round(videos/1e9), imagesGb: round(images/1e9), otherGb: round(other/1e9) }`.
`scheduledPosts` = number of upcoming posts (definition above, ignoring `pausedReason`) whose media are Drive refs (12).
Listings: folder → `chain` root→folder, `folders` = direct children by position, `files` = direct media children by
`indexOrder`; `recent` = top 8 media of the whole connection by `modifiedAt desc, indexOrder asc`; `starred` = starred
by same order; `shared` = files the index marks `sharedWithMe` (none in seed → `[]`). Unknown folder id → 404. Not
connected → 409 `DRIVE_NOT_CONNECTED` for listings/files/folders/library (GET /api/drive itself always 200).
Disconnect: revoke token (live), clear tokens, `connected=false`, `disconnectedAt=now`, keep email/folder/storage,
then `TargetTransitions.pauseForDrive(ws)` (scheduled targets with Drive media get `pausedReason=drive_disconnected`;
status unchanged). Connect: on success `connected=true`, `lastSyncedAt=now`, keep `connectedSince` (set only on first
connect), keep `contentFolderId` if same Google account, then `resumeForDrive(ws)` and enqueue an index job.
Sync: re-index content subtree (sandbox: no changes), refresh storage, `lastSyncedAt=now`, return `changes`.
Change folder: folder must exist in the index and not be a view id (`shared|recent|starred` → 400), not root (400),
then `contentFolderId=…`, `lastSyncedAt=now`, enqueue index of the new subtree.
Images (#18): image files under `brandFolderId` (`brand-assets`) → `{ path: 'My Drive / Northwind / Brand assets',
images: [{ id, name, tone }] }`.
Library (#23b): media in `subtree(folderId)`, `ORDER BY modifiedAt DESC, indexOrder ASC` (reproduces f_studio before
f_fabric, f_founders before f_night, f_flatlay before f_lena).

**Accounts (#24–#32).** DTO formatting (`account-format.ts`, uses clock):
- `lastSync`: `connecting` & `!reconnecting` → `Waiting for ${Platform} approval…`; reconnecting → same text;
  `syncing` → `Syncing…`; `disconnected` → `Disconnected by ${disconnectedBy.firstName} · ${MMM d}`; `reauth` →
  `Token expires in N days` (N = ceil days, `in 1 day`) or `Token expired ${MMM d}`; connected → `Synced just now` if
  < 1 min else `Synced N min ago` (< 60), `Synced Nh ago` (< 24h), `Synced ${MMM d}`.
- `lastSyncWarning = status==='reauth'`; `audience` = `compactCount(audienceCount) + ' followers'|' subscribers'`
  (YouTube) or `—` while pending (`audienceCount null` & connecting); `hasTargets` = any non-deleted target.
- Status derivation (job `account-health`, daily + on read of reauth candidates): token expired, or expiring within
  3 days without a silent refresh path (Meta) → `reauth`.
- Connect (#27): insert pending row immediately (`status connecting`, placeholder identity: sandbox uses the next
  `OAUTH_POOL` identity exactly like the mock; live uses `name = '${Platform} account'`, `handle = ''`, `initials='··'`);
  create `OAuthState{purpose:'account_connect', payload:{pendingAccountId}}`; return authorize URL (live) or `null`
  (sandbox enqueues `oauth:complete` after 2400 ms). Callback/complete: exchange, fetch profile, upsert by
  `(workspace, platform, externalId)` — if the external account already exists, delete the pending row and return
  409 `ALREADY_CONNECTED` (popup message); else fill the row → `connected`, `lastSyncedAt=now`, audience. Denied →
  delete pending row, state payload `{error}`; polling client sees 404 + `details.reason='denied'` → error toast.
  Cancel (#28) deletes the pending row and marks the state consumed → late callbacks are ignored; poll sees 404
  `reason:'cancelled'` → `ConnectionCancelledError`.
- Reconnect (#24): allowed from connected/reauth/disconnected, else 409. Sets `connecting, reconnecting=true`; one
  authorize URL per platform (Meta can re-auth several IG/FB accounts in one consent). Completion must match the same
  `externalId` (409 otherwise and the row is restored). Success → `connected`, tokens, `lastSyncedAt=now`, clears
  disconnected fields, clears sandbox `permissionRevoked`, `resumeForAccount(id)`. Failure → restore previous state.
- Refresh (#30): connected only (others skipped); `syncing=true`, fetch profile/audience, `lastSyncedAt=now`; 401 from
  provider → `reauth`.
- Disconnect (#31): connected|reauth only; revoke tokens; `disconnected`, `disconnectedAt/By`; `pauseForAccount(id)`.
- Remove (#32): disconnected only; soft delete (`deletedAt`), drop from group members and member access arrays.

**Calendar (#33–#39).** `month` grid = Monday-first by `workspace.weekStart` (seed monday) in workspace TZ:
`[startOfWeek(startOfMonth), endOfWeek(endOfMonth)]`. Return non-deleted posts with ≥1 target where
`scheduledAt` (in post TZ, date part) ∈ grid and status ≠ cancelled; include all non-cancelled timed targets of those
posts (unscheduled drafts with `scheduledAt null` are not representable in the calendar and are omitted). Target DTO:
`{ id, accountId, platform, handle: displayLabel, status, at: 'YYYY-MM-DDTHH:mm' wall clock in post.timezone,
error?: error.short (failed only) }`; post DTO: `{ id, title, fileName: media[0].name, tone, kind: media[0].kind,
timezone: calendarTzLabel(post.timezone), targets }`. Timezone labels: shared `CALENDAR_TIMEZONES = [{ iana:
'America/New_York', label: 'America/New_York (EST)' }, …, { iana: 'UTC', label: 'UTC' }]`; requests accept the label.
Reschedule/delete/restore/retry → `TargetTransitions` (§7.4). Retry with `wait=true` polls the targets (DB) every
250 ms up to 15 s until none is `processing`, then returns the post.

**Create post (#40–#42).** Draft `data` is stored as sent minus `showErrors`/`touched`; `GET` returns
`{…data, showErrors:false, touched:true}` for the seed (the seed draft is "touched & saved"). `POST /api/posts`
re-validates with the **same shared functions the client uses** (`targetIssues`, `scheduleError`, `mediaCompat`,
`canBeShort`, `zonedInstant`, moved to `packages/shared/src/create-post.ts`): ≥1 media id, all resolvable in the Drive
index of the connected Drive (`FILE_NOT_IN_DRIVE` 422), one video or 1–10 images; ≥1 target, each a non-deleted
`connected` account of the workspace that the caller may access, platform not in any media's `unsupported`;
per-target errors → 422 with `details.targets`; schedule base instant > now (`IN_THE_PAST` 422, message 'Pick a time in
the future'). Creates `Post` (title = shared `postTitle(media names)`, tone = first media tone, timezone =
schedule.timezone or workspace TZ, `sharedCaption`), `PostMedia` snapshots, one `PublishTarget` per target in draft
order with `settings`, resolved caption, `scheduledAt = base + offset` (offset 0 if stagger off; `now` mode → null and
immediate processing), status `scheduled` | `processing` | `draft` (approval pending). Deletes the saved draft.
Response jobs: `{ id: target.id, accountId, platform, label: displayLabel, at: ISO|null, minutes }`.

**Monitoring (#43–#49).** SQL-backed port of `query()/listJobs()`:
- Range: `nov-2025`-style keys = month `[start, nextStart)` in workspace TZ **plus unscheduled drafts**; `last-7` =
  dates `[today−6, today]`; `next-7` = `[today, today+6]` (by workspace-TZ date of `scheduledAt`); drafts only in month
  ranges. Generic: `^(jan|feb|…|dec)-\d{4}$`. q = `ILIKE` on post title or `media[0].name`. Excludes deleted posts.
- Scoped targets (range+q+platform+account) → `counts` per status + `all`; `matching` = scoped ∩ status;
  posts ordered `seq DESC`, targets `position ASC`; grouped page = 8 posts with **all** their targets; flat = 16 rows
  `{post, targetId}`; `page` clamped.
- `JobPost` DTO keeps the legacy fields **and** adds ISO ones: `day` (date-of-month of `scheduledAt` in workspace TZ),
  `minutes`, `createdAt` (`MMM d, h:mm a`), `createdBy` (user name), `file/duration/sizeMb` from `PostMedia[0]`
  snapshot, **+** `scheduledAt`, `createdAtIso`; `JobTarget` keeps `account` (= account id), `publishedAfter`
  (`round((publishedAt − scheduledAt)/60000)`), `progress`, `error`, `retried`, `cancelledFrom`, **+** `publishedAt`,
  `accountHandle` (display label), `accountUrl` (profile URL), `pausedReason`.
- Export: same filters, no pagination, CSV built by `common/csv.ts` with exactly the mock's columns/escaping
  (quote when the value contains `,` `"` or newline; inner quotes doubled; lines joined with `\n`; no BOM, no trailing
  newline). `Scheduled` = `Nov 19, 9:00 AM` | `Today, 12:30 PM` | `Not scheduled`; `Published at` same style or `''`.
- Retry/cancel/restore → `TargetTransitions` (§7.4); response `Outcome { changed: {id, title, platform}[] }`
  (restore now also returns an Outcome; web ignores it).

**Settings (#50–#62).** Responses keep the exact key order of the web types (workspace: `name, slug, logo, timeZone,
weekStart`; profile: `fullName, email, photo, timeZone, dateFormat`) and never add volatile fields (the web dirty check
is `JSON.stringify` equality). Team list: active memberships ordered owner first then `createdAt`, then pending invites
by `invitedAt`; `access = accessAll ? 'all' : accessAccountIds.filter(existing).length`; `lastActive` = `Now`
(< 5 min) | `Nh ago` (same day) | `Yesterday` | `MMM d` (workspace TZ) | `Pending`; `invite = { by: inviter first
name, on: 'Today' | 'MMM d' }`; `you` = caller. Workspace PUT validates the client rules + slug unique (409
`SLUG_TAKEN`), `logo.id` must be an indexed image (422). Invites: email regex as web, 409 `ALREADY_MEMBER`
(`"<name> is already on the team."`) / `INVITE_PENDING`, token = 32 random bytes; email delivery = `MailerPort`
(sandbox: log + store in `dev` outbox; live: out of scope beyond an SMTP adapter stub). Notifications catalog lives in
shared (`NOTIFICATION_CATALOG`, 7 events, titles/descriptions verbatim, defaults); prefs upsert per cell. Slack
channels: sandbox returns the 4 seed channels; live `conversations.list` with `SLACK_BOT_TOKEN`. Integrations:
`drive.folder` = drive path, `drive.access` = 'read-only access'; platforms in order tiktok, instagram, facebook,
youtube with `summary = "${total} ${noun}" + issue suffixes` computed from accounts (noun accounts|Pages|channels;
suffix ` · ${n} connecting` / ` · ${n} needs reauth` / ` · ${n} disconnected`), `reauth = count(reauth)`,
`api`/`permissions` static copy (shared), `health/healthLabel` from `platform_status`.

---

## 6. Provider layer

### 6.1 Interfaces (`providers/provider.types.ts`)
```ts
export type TokenSet = { accessToken: string; refreshToken?: string; expiresAt?: Date; scopes: string[] }
export type ProviderProfile = { externalId: string; name: string; handle: string; initials: string; accountType: AccountType;
  audienceCount: number | null; profileUrl: string; meta?: Record<string, unknown> }

export interface OAuthProvider {                       // one per: google-signin, google-drive, tiktok, meta, youtube
  readonly id: 'google-signin' | 'google-drive' | 'tiktok' | 'meta' | 'youtube'
  authorizeUrl(a: { state: string; codeChallenge?: string; redirectUri: string; reauth?: boolean }): string | null // null = sandbox (no consent screen)
  exchange(a: { code: string; codeVerifier?: string; redirectUri: string }): Promise<TokenSet & { profiles: ProviderProfile[] }>
  refresh(refreshToken: string): Promise<TokenSet>       // throws ProviderError('ERR_REAUTH_REQUIRED') when impossible
  revoke(token: string): Promise<void>
}

export type DriveItem = { id: string; name: string; mimeType: string; parents: string[]; sizeBytes?: bigint; modifiedAt: Date;
  modifiedByName: string; starred: boolean; sharedWithMe: boolean; width?: number; height?: number; durationSec?: number;
  thumbnailLink?: string; webViewLink?: string; trashed: boolean }
export interface DriveProvider {
  about(c: DriveCreds): Promise<{ email: string; sub: string; usageBytes: bigint; limitBytes: bigint }>
  walk(c: DriveCreds, rootFolderId: string): AsyncIterable<DriveItem>          // full subtree (folders + media)
  changes(c: DriveCreds, pageToken: string): Promise<{ items: DriveItem[]; removed: string[]; nextPageToken: string }>
  startPageToken(c: DriveCreds): Promise<string>
  get(c: DriveCreds, fileId: string): Promise<DriveItem | null>
  open(c: DriveCreds, fileId: string, range?: { start: number; end?: number }): Promise<{ stream: Readable; sizeBytes: number; mimeType: string }>
}

export type PublishMedia = { driveFileId: string; name: string; kind: MediaKind; sizeBytes: number; durationSec?: number;
  width?: number; height?: number; mimeType: string }
export type PublishContext = {
  target: { id: string; platform: Platform; settings: TargetSettings; caption: string; attempt: number }
  account: { id: string; externalId: string; accessToken: () => Promise<string>; meta: Record<string, unknown>; sandbox: SandboxAccountFlags }
  media: PublishMedia[]
  openMedia(i: number, range?: { start: number; end?: number }): Promise<Readable>   // Drive stream, never buffered to disk
  pullUrl(i: number): string                                                        // signed /api/media/:token URL (§6.6)
  state: Record<string, unknown>; saveState(patch: Record<string, unknown>): Promise<void>  // resumability
  onProgress(bytesSent: number, totalBytes: number): Promise<void>                  // throttled DB writes; throws CancelledError if cancelled
  signal: AbortSignal
}
export type PublishResult = { externalPostId: string; externalUrl?: string }
export interface PublisherProvider {
  readonly platform: Platform
  preflight(ctx: PublishContext): Promise<void>       // throws ProviderError for hard limits before streaming when knowable
  publish(ctx: PublishContext): Promise<PublishResult>
}

export interface ProfileProvider { fetch(account: AccountCreds): Promise<ProviderProfile> }
export type InsightsBatch = { daily: { accountId: string; date: string; views: number; engagements: number; published: number; failed: number }[];
  posts: { externalPostId: string; accountId: string; publishedOn: string; views: number; likes: number; comments: number; shares: number | null; saves: number | null; reach: number | null }[] }
export interface InsightsProvider { sync(account: AccountCreds, since: string): Promise<InsightsBatch> }

export class ProviderError extends Error {
  constructor(readonly code: JobErrorCode | 'ERR_REAUTH_REQUIRED' | 'ERR_PROVIDER_UNAVAILABLE' | 'ERR_RATE_LIMITED' | 'ERR_UNKNOWN',
              readonly retryable: boolean, readonly params: Record<string, string | number> = {},
              readonly providerStatus?: number, message?: string) { super(message ?? code) }
}
```
`ProviderRegistry` (`providers.module.ts`) binds DI tokens `DRIVE_PROVIDER`, `OAUTH_PROVIDERS`, `PUBLISHERS`
(`Record<Platform, PublisherProvider>`), `PROFILE_PROVIDERS`, `INSIGHTS_PROVIDERS` to sandbox or live classes by
`PROVIDER_MODE`. Nothing outside `providers/` knows the mode, except `dev/` and the sandbox OAuth completion job.

`JobError` catalog (`shared/job-errors.ts`) turns `(code, platform, params)` into the full `JobError` object; strings
for the three seeded errors are byte-identical to the mock `ERRORS` (e.g. `ERR_DURATION_LIMIT` with
`{duration:'11:02'}` → title `Rejected by TikTok`, message `Video exceeds TikTok’s 10 min limit`, short `Video
exceeds 10 min limit`, detail `The video is 11:02 long. TikTok accepts videos up to 10:00 through the API.`, remedy
`replace-media`). New codes: `ERR_TOKEN_EXPIRED` (remedy reconnect), `ERR_FILE_MISSING` (replace-media),
`ERR_UNSUPPORTED_MEDIA` (replace-media), `ERR_PLATFORM_REJECTED` (retry), `ERR_PROVIDER_UNAVAILABLE` (wait).

### 6.2 Token refresh (`providers/token.service.ts`)
`getAccessToken(account)`: decrypt; if `expiresAt − now < 5 min` → `OAuthProvider.refresh` under a Redis lock
`lock:token:<accountId>` (10 s) → re-encrypt and save → return. `ERR_REAUTH_REQUIRED` / `invalid_grant` → account
`status='reauth'` (+ notification event `account_reauth`) and rethrow (publish fails with `ERR_TOKEN_EXPIRED`,
remedy reconnect). Per provider: Google (Drive/YouTube) refresh_token, access 1 h. TikTok: access 24 h, refresh 365 d
(`POST https://open.tiktokapis.com/v2/oauth/token/ grant_type=refresh_token`). Meta: long-lived user token 60 d
(exchange `fb_exchange_token` at connect), Page tokens derived from it don't expire but are invalidated by password /
permission changes; no silent refresh after expiry → reauth window 3 days before `tokenExpiresAt`.

### 6.3 Sandbox implementations (deterministic, no credentials)
`Workspace.sandbox` + `SocialAccount.providerMeta.sandbox` hold scenario flags (seeded; editable via #65):
```ts
type SandboxScenario = { youtubeInsightsOutage: boolean /* first refresh → YouTube 503, then cleared */,
  youtubeQuotaExhaustedUntil: string | null /* ISO; seed '2025-11-22T08:00:00Z' = next 12:00 AM PT */,
  uploadMbps: number /* simulated streaming speed, default 80 */, oauthDelayMs: number /* 2400 */, reconnectDelayMs: number /* 1500 */ }
type SandboxAccountFlags = { permissionRevoked?: boolean /* acc_fb_studio: true */, tokenRefreshFails?: boolean /* Meta reauth accounts */ }
```
- **SandboxDriveProvider**: serves the seeded index; `open()` returns a synthetic `Readable` producing
  `sizeBytes` zero bytes lazily (never allocated), honouring `range`; unknown ids → `ERR_FILE_MISSING`, except ids
  starting `gen_` (generated seed posts whose files are outside the content folder) which stream
  `PostMedia.sizeMb` bytes. Disconnected connection → `DRIVE_NOT_CONNECTED`. `about()` returns the seeded storage.
- **SandboxOAuthProvider** (per platform): `authorizeUrl → null`; completion is a BullMQ delayed job
  `oauth:complete` (2400 ms connect / 1500 ms reconnect) that takes the next unused `OAUTH_POOL` identity (pool ported
  verbatim from `features/accounts/api.ts` L70–96, incl. the exhausted-pool suffix rule) and sets fake tokens
  (`expiresAt = now + 60 d`). Reconnect clears `permissionRevoked`/`tokenRefreshFails`.
- **Sandbox publishers** (all stream the Drive bytes through a counting sink at `uploadMbps`, reporting progress, so
  `Uploading · 64%` and `Streaming from Google Drive · 159 of 248 MB` occur naturally):
  - TikTok: `durationSec > 600` → after streaming 100% fails `ERR_DURATION_LIMIT` (non-retryable, params
    `{duration: m:ss}`) — i.e. retrying `job_8f21c4` fails again. Images → photo post ok. Expired token → `ERR_TOKEN_EXPIRED`.
  - YouTube: if `now < youtubeQuotaExhaustedUntil` → `ERR_QUOTA_EXCEEDED` (non-retryable, remedy wait) — retrying
    `job_7d1049` fails again until the clock passes 12:00 AM PT. Images → `ERR_UNSUPPORTED_MEDIA`.
  - Facebook: account flag `permissionRevoked` → `ERR_PERMISSION_REVOKED` (remedy reconnect, params `{page: name}`)
    before streaming; reconnecting the account clears the flag, after which retry succeeds.
  - Instagram: `durationSec > 900` → `ERR_DURATION_LIMIT` (Reel 15 min); `tokenExpiresAt < now` →
    `ERR_TOKEN_EXPIRED`. `acc_ig_shop` (expires in 2 days) publishes fine.
  - Success → `externalPostId = 'sbx_' + target.id`, `externalUrl = account profileUrl`.
- **SandboxProfileProvider**: returns the stored identity, audience unchanged (refresh only touches `lastSyncedAt`).
- **SandboxInsightsProvider**: no new data (metrics stay byte-identical); YouTube throws
  `ProviderError(ERR_PROVIDER_UNAVAILABLE, providerStatus 503)` while `youtubeInsightsOutage`, then clears the flag.
- `SANDBOX_LATENCY=mock` makes sandbox providers and a `@SandboxLatency(ms)` interceptor replay the mock latencies
  (library files 900 ms, analytics 450 ms, refresh 1400 ms, …) so pending UIs can be reviewed; default `off`.

### 6.4 Live implementations
Google sign-in: §3.2. All HTTP calls go through `providers/live/http.ts` (fetch + timeout + retry-after parsing +
ProviderError mapping: 401→`ERR_REAUTH_REQUIRED`, 429→`ERR_RATE_LIMITED` retryable, 5xx→`ERR_PROVIDER_UNAVAILABLE`
retryable).

**Google Drive** (`@googleapis/drive` v3, OAuth scope `https://www.googleapis.com/auth/drive.readonly`, plus `openid
email`; `access_type=offline`, `prompt=consent`, PKCE):
- `about.get(fields='user(emailAddress,permissionId),storageQuota(limit,usage)')`.
- Index walk: `files.list({ q: "'<folderId>' in parents and trashed=false", fields: 'nextPageToken, files(id,name,
  mimeType,size,modifiedTime,lastModifyingUser(displayName),starred,shared,parents,thumbnailLink,webViewLink,
  videoMediaMetadata(width,height,durationMillis),imageMediaMetadata(width,height))', pageSize: 1000,
  supportsAllDrives: true, includeItemsFromAllDrives: true })`, recursing into
  `mimeType='application/vnd.google-apps.folder'`; keep only `video/*` and `image/*`. Folder `items` = direct children
  count; `videos/images/subfolders` = subtree aggregates computed by the indexer. Per-category bytes for the storage
  card are aggregated by mimeType over the whole Drive walk (`other = usage − videos − images`).
- Incremental: `changes.getStartPageToken` at connect; `changes.list({pageToken, fields:'newStartPageToken,
  nextPageToken,changes(fileId,removed,file(...same fields...))'})` every 15 min (`drive-index` job scheduler).
- Shared view: `files.list({ q: 'sharedWithMe=true and trashed=false' })`; starred: `starred=true`; recent:
  `orderBy='modifiedTime desc', pageSize=8` — or from the index.
- Streaming: `files.get({ fileId, alt: 'media', acknowledgeAbuse: false }, { responseType: 'stream', headers: { Range:
  'bytes=start-end' } })`. Codecs are not provided by Drive → `codecs` null for live files (UI then shows just the
  container).
- Revoke: `POST https://oauth2.googleapis.com/revoke?token=<refresh_token>`.

**TikTok** (Login Kit v2 + Content Posting API):
- Authorize `https://www.tiktok.com/v2/auth/authorize/` (`client_key`, `scope=user.info.basic,user.info.profile,
  user.info.stats,video.publish,video.upload,video.list`, PKCE S256); token/refresh `POST https://open.tiktokapis.com/
  v2/oauth/token/`; revoke `POST /v2/oauth/revoke/`.
- Profile `GET /v2/user/info/?fields=open_id,union_id,display_name,username,avatar_url,follower_count`.
- Preflight `POST /v2/post/publish/creator_info/query/` → `max_video_post_duration_sec`, privacy options, comment/
  duet/stitch disabled flags (violations → ProviderError `ERR_DURATION_LIMIT` / `ERR_PLATFORM_REJECTED`).
- Video: `POST /v2/post/publish/video/init/` `{ post_info: { title: caption, privacy_level, disable_comment,
  disable_duet, disable_stitch, brand_content_toggle, video_cover_timestamp_ms }, source_info: { source: 'FILE_UPLOAD',
  video_size, chunk_size, total_chunk_count } }` → `publish_id`, `upload_url` (saved to `providerState`); `PUT
  upload_url` chunks (5–64 MB, last ≤ 128 MB) with `Content-Range: bytes a-b/size`, streaming each chunk from Drive by
  Range; then poll `POST /v2/post/publish/status/fetch/ {publish_id}` until `PUBLISH_COMPLETE` (→ `publicaly_available_
  post_id`) or `FAILED` (`fail_reason` → error code).
- Photo carousel: `POST /v2/post/publish/content/init/` with `media_type: 'PHOTO'`, `source_info.source:
  'PULL_FROM_URL'`, `photo_images: [pullUrl(i)…]` (requires the media-proxy domain to be verified in the TikTok app).
- Rate: 6 init requests/min per user token → per-account limiter (§7.5).

**Instagram** (Instagram Graph API via Facebook Login for Business; base `https://graph.facebook.com/${META_GRAPH_
VERSION}`):
- Scopes: `instagram_basic, instagram_content_publish, instagram_manage_insights, pages_show_list,
  pages_read_engagement, business_management`. Accounts = `GET /me/accounts?fields=id,name,access_token,
  instagram_business_account{id,username,name,followers_count}`.
- Reel: `POST /{ig-user-id}/media { media_type: 'REELS', upload_type: 'resumable', caption, share_to_feed, thumb_offset }`
  → container `id` + `uri`; `POST https://rupload.facebook.com/ig-api-upload/${ver}/{container-id}` with headers
  `Authorization: OAuth <token>`, `offset`, `file_size`, body = Drive stream (resume from `offset` on retry);
  poll `GET /{container-id}?fields=status_code,status` until `FINISHED` (`ERROR` → `ERR_PLATFORM_REJECTED`);
  check `GET /{ig-user-id}/content_publishing_limit` before publishing; `POST /{ig-user-id}/media_publish
  { creation_id }` → media id; permalink `GET /{media-id}?fields=permalink`. Comment toggle:
  `POST /{media-id}?comment_enabled=false` when `allowComments=false`. `hideLikes` has no public API → recorded
  in settings, not applied (documented limitation).
- Carousel: child containers `POST /{ig-user-id}/media { image_url: pullUrl(i), is_carousel_item: true }`, then
  `{ media_type: 'CAROUSEL', children: [...], caption }`, then `media_publish`.

**Facebook Pages** (same Graph base; scopes `pages_show_list, pages_manage_posts, pages_read_engagement, read_insights`;
Page token from `/me/accounts`):
- Reel (≤ 90 s vertical): `POST /{page-id}/video_reels { upload_phase: 'start' }` → `video_id`, `upload_url`;
  `POST upload_url` (`rupload.facebook.com/video-upload/${ver}/{video_id}`) headers `Authorization: OAuth`,
  `offset`, `file_size`, body = stream; `POST /{page-id}/video_reels { upload_phase: 'finish', video_id,
  video_state: 'PUBLISHED', description }`; poll `GET /{video_id}?fields=status`.
- Regular video: `POST /{page-id}/videos` resumable (`upload_phase=start|transfer|finish`, `video_file_chunk`
  multipart per chunk streamed from Drive, `start_offset/end_offset` from responses). `allowEmbedding` → `embeddable`.
- Photos: `POST /{page-id}/photos` multipart `source` (streamed) `published=false` per image, then
  `POST /{page-id}/feed { message, attached_media: [{media_fbid}…] }`.
- Permission errors (code 200/10/190) → `ERR_PERMISSION_REVOKED` (remedy reconnect).

**YouTube** (`@googleapis/youtube` v3 + `@googleapis/youtubeanalytics` v2; scopes `https://www.googleapis.com/auth/
youtube.upload`, `youtube.force-ssl`, `youtube.readonly`, `yt-analytics.readonly`; Brand channels via the channel picker):
- Profile `channels.list({ mine: true, part: 'snippet,statistics,contentDetails' })` (title, customUrl,
  subscriberCount, uploads playlist).
- Upload (resumable protocol, implemented with fetch for byte-level resume): `POST https://www.googleapis.com/upload/
  youtube/v3/videos?uploadType=resumable&part=snippet,status` with `X-Upload-Content-Length`, `X-Upload-Content-Type`,
  JSON `{ snippet: { title, description, tags, categoryId }, status: { privacyStatus, selfDeclaredMadeForKids } }` →
  `Location` session URI (saved in `providerState`); `PUT` chunks (multiples of 256 KiB, 16 MiB default) with
  `Content-Range`; on resume `PUT` with `Content-Range: bytes */size` → `Range` header gives the next offset.
  `quotaExceeded`/`uploadLimitExceeded` → `ERR_QUOTA_EXCEEDED` (non-retryable). Live copy directs users to check both
  project quota and channel upload limits; project quota is shared by all workspaces using that Google Cloud project.
  Shorts: vertical ≤ 180 s (shared `canBeShort`), description gets `#Shorts` only if the user's text lacks it.
- Then `thumbnails.set({ videoId, media: { body: driveStream(thumbnailId) } })` for `publishAs:'video'` with a
  thumbnail; `playlistItems.insert` when `playlist !== 'none'` and the value is a real YouTube playlist ID. Current
  picker values are sandbox labels, so the API clears them on live posts until it can resolve IDs from `playlists.list`.
- Category ids map: Howto & Style 26, People & Blogs 22, Entertainment 24, Education 27, Film & Animation 1.

**Insights (live)**: TikTok `POST /v2/video/list/` + `/v2/video/query/` (view/like/comment/share counts);
Instagram `GET /{media-id}/insights?metric=views,reach,likes,comments,shares,saved`; Facebook
`GET /{page-id}/insights` + `/{video-id}/video_insights`; YouTube Analytics `reports.query(ids=channel==MINE,
metrics=views,likes,comments,shares, dimensions=day)`. Results upsert `metric_daily` per account/day and
`content_insights` per external post (linked to the Relay post via `externalPostId`).

### 6.5 OAuth flow wiring
`GET /api/oauth/:platform/callback` (and `/api/drive/oauth/callback`) consume the `OAuthState`, run the exchange, and
respond with a tiny HTML page: `window.opener?.postMessage({ type: 'relay:oauth', state, ok }, PUBLIC_URL);
window.close()` (fallback: 302 to `/accounts`). The web opens `authorizeUrl` in a popup and **polls**
`GET /api/accounts/:id` (or `GET /api/drive`) every 750 ms; the message just short-circuits the wait. Redirect URIs
are `${PUBLIC_URL}/api/oauth/<platform>/callback` and must be registered with each provider.

### 6.6 Media pass-through proxy (`GET /api/media/:token`)
For TikTok photo `PULL_FROM_URL`, Instagram `image_url`, and Facebook if ever needed. Token = base64url(`{ws, fileId,
targetId, exp}`) + HMAC-SHA256(`MEDIA_PROXY_SECRET`), 15 min TTL, single target. Streams Drive bytes with Range,
`Cache-Control: no-store`. Nothing is persisted. Requires `PUBLIC_URL` reachable by the platform (documented; local dev
uses sandbox).

---

## 7. Publishing pipeline

### 7.1 Queues (BullMQ, prefix `QUEUE_PREFIX`)
| Queue | Jobs | Worker settings |
|---|---|---|
| `publish-tiktok`, `publish-instagram`, `publish-facebook`, `publish-youtube` | `publish` `{targetId, attempt, scheduleVersion, armSeq}` | concurrency 4; limiter per queue (tiktok 30/min, instagram 60/min, facebook 60/min, youtube 20/min) + per-account Redis semaphore (1 in-flight upload per account) |
| `scheduler` | job schedulers (registered via `PeriodicSchedulers`; with `CLOCK_MODE=fixed` only `sweep`): `sweep` every 60 s; `account-health` daily 06:00 workspace TZ; `insights-sync` every 6 h; `oauth-gc` hourly | concurrency 1 |
| `drive-index` | `index {workspaceId, folderId?}`; scheduler per connection every `syncIntervalMinutes` | concurrency 2 |
| `oauth` | `complete {stateId}` (sandbox only, delayed 2400/1500 ms) | concurrency 4 |

Connection: one ioredis per role with `maxRetriesPerRequest: null`, `enableReadyCheck: true`. `@nestjs/bullmq`
`BullModule.forRootAsync` + `registerQueue`. `APP_ROLE=api` registers queues (producers) only; `worker` registers
processors only; `all` (dev default) both.

### 7.2 Lifecycle (per target)
```
draft ──(approve / schedule)──▶ scheduled ──(due, picked by worker)──▶ processing ──▶ published
  │                                │   ▲                                  │    │
  │                                │   └──(reschedule failed→scheduled)   │    └─▶ failed ──(retry)──▶ processing
  │                                └──(cancel)─▶ cancelled ◀──(cancel)────┘          │
  │                                                 │ └──(cancel failed)────────────┘
  │                                                 └──(restore: back to cancelledFrom)
  pausedReason (drive_disconnected | account_disconnected) is an orthogonal flag on scheduled targets:
  the sweep and the worker skip paused targets; resume clears it and re-arms.
```

### 7.3 Scheduling and idempotency
- The DB is the source of truth; Redis holds at most one live armed job per target: BullMQ `jobId =
  t-${targetId}-a${attempt}-v${scheduleVersion}-r${armSeq}` (`PublishScheduler.arm(target)` bumps `armSeq`), stored
  in `queueJobId`. The claim matches `armSeq` (§0 note 6).
- `arm(target)`: if `CLOCK_MODE=fixed` and `scheduledAt > now` → do nothing (time never advances; the dev clock
  endpoint triggers a sweep after moving the clock). Else enqueue with `delay = max(0, scheduledAt − clock.now())`
  when within the 24 h horizon; farther targets are armed by the sweep later.
- `sweep` (every 60 s and on boot): arms `scheduled`, not paused, not deleted, `scheduledAt ≤ now + 24 h` whose
  `queueJobId` is null or whose BullMQ job is missing; also re-arms `processing` targets whose `queueJobId` is set
  but the job is missing/failed (crash recovery). Seeded `processing` targets have `queueJobId=null` and are left alone
  (they are a frozen snapshot), unless `CLOCK_MODE!=fixed` — then recovery treats them as interrupted and re-runs them.
- Worker start (atomic claim, REVIEW F15): `UPDATE publish_targets t SET status='processing', progress=0 FROM posts p
  WHERE p.id = t."postId" AND p."deletedAt" IS NULL AND t.id=$id AND t."armSeq"=$armSeq AND
  ((t.status='scheduled' AND t."scheduleVersion"=$v AND t."pausedReason" IS NULL) OR (t.status='processing' AND
  t.attempt=$a)) RETURNING t.*`. 0 rows → stale job (older `armSeq`, rescheduled, cancelled, deleted) → ack and exit.
  A deleted post's statuses are never touched, so restore stays exact.
- Resumable uploads persist provider session state in `providerState` before streaming; a retry of the same attempt
  resumes from the provider-reported offset. Before the irreversible call the worker calls `commitPoint`
  (§0 note 8): `'resume'` ⇒ poll the provider's status instead of calling again; `externalPostId` set ⇒ the platform
  already has the post → only finalize (no double publish).

### 7.4 Transitions (`TargetTransitionsService`, foundation)
All run in one Prisma transaction with conditional `updateMany` (status in WHERE) so concurrent requests are safe,
write `TargetEvent`s with `actorId = ctx.userId`, then (after commit) call `PublishScheduler`.
Access (REVIEW F5): bulk actions skip targets on accounts the caller cannot access, and report them as unchanged.
Post actions need access to every target's account, else 403 `ACCOUNT_ACCESS_DENIED`.
- `retryTargets(ctx, ids)` — `failed` → `processing`, `progress 0`, `bytesTransferred 0`, `retried true`, `attempt+1`,
  error kept, `committedAt` cleared; arm immediately. Unknown, ineligible or already live (`externalPostId`) ids are
  skipped. Returns `Outcome`.
- `cancelTargets(ctx, ids)` — `scheduled|processing|failed` → `cancelled`, `cancelledFrom = prev`, `progress null`;
  remove armed job; for processing set `cancel:<targetId>:<attempt>` (Redis key, 1 h TTL, per attempt so a restored
  attempt+1 is unaffected — REVIEW F3). The worker's `onProgress` and the pre-publish check throw `CancelledError`;
  the abort is best-effort (YouTube: stop PUTs; IG/FB containers expire; TikTok has no cancel). Past the commit point
  (`committedAt` or `externalPostId` set) the cancel `updateMany` excludes the target → returned as not changed.
- `restoreTargets(ctx, ids)` — `cancelled` with `cancelledFrom` → back; `progress null`; scheduled → arm (immediately if
  overdue), processing → `attempt+1` and arm now, failed → nothing.
- `reschedulePost(ctx, postId, changes, tz?)` — 404 if missing/deleted; every targetId belongs to the post (400);
  movable = `scheduled|draft|failed` (409 `INVALID_TRANSITION` 'Every target has already gone out' when none movable);
  `at` regex; `zonedInstant(at, tz ?? post.timezone) ≥ now` (422 'Can’t move into the past'); tz is any
  `TIME_ZONE_CATALOG` IANA id or label (REVIEW F13); `changes=[]` allowed when tz given. Wall-clock is not converted on
  a tz change (scheduled/draft instants are recomputed from their wall-clock in the new zone; failed targets move only
  when listed in `changes`). failed → scheduled (error cleared), `scheduleVersion+1`, re-arm; drafts stay drafts.
- `deletePost(ctx, postId)` — soft delete (`deletedAt`), remove armed jobs, signal cancel for processing; statuses are
  **not** changed so restore is exact. Published items stay live; Drive untouched. Returns full pre-delete DTO.
- `restorePost(ctx, postId)` — 404 if never deleted/unknown, 409 if active; clear `deletedAt`; re-arm scheduled
  (overdue → immediately), processing → `attempt+1` arm now.
- `retryPost(ctx, postId)` — failed targets without `externalPostId`: `scheduledAt ≤ now` → `retryTargets`; future →
  `scheduled`, error cleared, re-arm. 409 when there are none.
- Worker-facing: `commitPoint(run, providerState?)` and `markPublished(run, ids)` (§0 note 8).
- `pauseForDrive(ws) / resumeForDrive(ws)`, `pauseForAccount(id) / resumeForAccount(id)` — set/clear `pausedReason`
  on `scheduled` targets (Drive media / that account) and remove/arm jobs.
- Approval: `approvePost` → `draft` targets with `scheduledAt` → `scheduled` + arm.

### 7.5 Worker (`publish.processor.ts`)
1. Claim (7.3). Load post, media, account, drive connection. Event `queued`.
2. Preflight: account `disconnected` → set `pausedReason=account_disconnected`, status back to `scheduled`, exit;
   token via `TokenService` (`ERR_TOKEN_EXPIRED` on reauth); Drive disconnected → pause (drive) and exit; media
   resolvable (`DriveProvider.get`, else `ERR_FILE_MISSING`); shared `mediaCompat` + `PublisherProvider.preflight`.
   Event `fetched` ("streamed, not stored").
3. Acquire per-account semaphore (`sem:acct:<id>`, 1 slot, 30 min lease, renewed on progress). Event `uploading`.
4. `publish(ctx)` with `onProgress` throttled to ≥ 1 s or ≥ 5 % change → `progress`, `bytesTransferred`.
5. Before the irreversible call → `commitPoint` (`'lost'` → exit, `'resume'` → poll status). As soon as the platform
   returns its id → `markPublished` (unconditional; a target cancelled meanwhile becomes `published` with event
   `published_after_cancel`, REVIEW F4). Post-publish extras are best-effort (event `warning`, never fail).
6. Failure → `ProviderError` → `JobError` (catalog). If `retryable` and `workspace.autoRetry` and BullMQ
   `attemptsMade < 2` → rethrow (BullMQ `attempts: 3`, `backoff: { type: 'exponential', delay: 30_000 }`; target stays
   `processing` with `progress 0`, the drawer shows "Queued for retry"); else throw `UnrecoverableError` after writing
   `status=failed`, `error`, event `rejected` (meta `{code}`), a `notifications` row `publish_failed`. Write `failed`
   only when the irreversible call is known not to have taken effect.
7. `removeOnComplete: { age: 86400, count: 5000 }`, `removeOnFail: { age: 7*86400 }`.

### 7.6 Progress strings
`Uploading · 64%` = `progress`. `Streaming from Google Drive · 159 of 248 MB` is computed by the web from `progress ×
sizeMb` (unchanged). `bytesTransferred` is returned for future precision.

### 7.7 Recovery on restart
`RecoveryService.onApplicationBootstrap` (worker role): upsert job schedulers through `PeriodicSchedulers` (fixed
clock → `sweep` only); run one `sweep`; for each `processing`
target with `queueJobId` whose job is not `active|waiting|delayed` → re-arm same attempt (resume). Stale semaphores
expire by lease. Graceful shutdown: `worker.close()` waits for in-flight uploads up to 25 s, then they are resumed after
restart via the same logic.

### 7.8 Insights polling
`insights-sync` (6 h): for each workspace with connected accounts → for each account `InsightsProvider.sync(since =
last metric date − 3 d)` → upsert rows, update `provider_sync_states`, invalidate the `PREV_CAL` memo. The manual
refresh endpoints call the same service synchronously.

---

## 8. Clock

```ts
@Injectable() export class ClockService {
  constructor(cfg: AppConfig, @Inject(REDIS) redis: Redis) {}
  now(): Date                       // system: new Date(); fixed: pinned; offset: pinned + (Date.now() − bootReal)
  nowMs(): number
  today(tz: string): string         // 'YYYY-MM-DD' in tz (TZDate from @date-fns/tz)
  info(tz: string): ClockInfo       // { now, nowMs, today, timeZone, mode, frozen }
  set(a: { now?: Date; mode?: 'fixed'|'offset' }): Promise<void>   // sandbox only; persisted in Redis key `clock:override`
}
```
- `CLOCK_MODE=system` in live/production (enforced). Sandbox default `fixed` at `CLOCK_NOW=2025-11-21T15:40:00Z`
  (Fri Nov 21 2025, **10:40 AM America/New_York**, the Figma "now").
- `offset` = starts at `CLOCK_NOW` and ticks (useful to watch scheduled posts go out); `POST /api/dev/clock
  {advanceMinutes: 360}` moves the clock, re-arms every target that became due (`rearmDue`, new `armSeq`, so delayed
  jobs timed against the old clock are replaced — REVIEW F20) and triggers a sweep.
- The override lives in Redis so API and worker processes agree; `ClockService` caches it for 1 s.
- Everything time-dependent on the server uses it: "Today" labels, relative strings, `isPast`, next scheduled,
  token expiry, `lastActive`, analytics `dataEnd` cap, schedule validation, BullMQ delays, seeds.
- The web gets it via `session.clock` (§10.2). Only the Overview greeting keeps the browser clock (by design).

---

## 9. Seed plan

`src/seed/index.ts` exports `seedAll(prisma, { now })` — truncates every table (`TRUNCATE … RESTART IDENTITY CASCADE`
in dependency order), then runs, in order: `identity` → canonical accounts + groups (F, `seed/canonical.ts`) →
`accounts` → `drive` → `posts` → `analytics` → `drafts`.
`src/seed/run.ts` (CLI, used by `prisma db seed`) and `POST /api/dev/reseed` and e2e helpers call it. Seed time
anchor `now = 2025-11-21T15:40:00Z`, workspace TZ `America/New_York` (EST, UTC−5). All "N min ago" fields are stored
as `now − N`. Generators use `mulberry32` ported verbatim (`seed/lib/rng.ts`).

### 9.1 identity.ts (foundation)
- Workspace `ws_northwind`: name `Northwind Studio`, slug `northwind`, plan `Pro plan`, logo null, tz
  `America/New_York`, weekStart `monday`, autoRetry true, **stagger true** (see 9.8 #9), requireApproval true,
  slack `#social-ops` / `Northwind HQ`, `analyticsRefreshedAt = now − 14 min`, sandbox scenario
  `{ youtubeInsightsOutage: true, youtubeQuotaExhaustedUntil: '2025-11-22T08:00:00Z', uploadMbps: 80, oauthDelayMs:
  2400, reconnectDelayMs: 1500 }`.
- Users + memberships (ordered by createdAt): `usr_maya` Maya Rahman maya@northwind.studio owner lastActive now;
  `usr_lena` Lena Ortiz lena@northwind.studio editor access [acc_tt_lena, acc_ig_lena, acc_ig_studio, acc_tt_studio]
  lastActive now−2h; `usr_sam` Sam Chen sam@northwind.studio admin all, lastActive 2025-11-20T15:00Z; `usr_priya` Priya
  Nair priya@freelance.co contributor [acc_ig_studio, acc_ig_shop] lastActive 2025-11-17T17:00Z; `usr_jonas` Jonas
  Weber jonas@northwind.studio viewer all lastActive 2025-11-12T17:00Z; `usr_daniel` Daniel Okafor
  daniel@northwind.studio editor, `removedAt 2025-11-16` (authorship only; not listed; members stays 5).
- Invite `inv_alex` alex@agency.io editor access [acc_tt_studio, acc_ig_studio, acc_fb_studio], by usr_maya,
  invitedAt 2025-11-20T15:00Z, random token.
- Profile fields on usr_maya: photo null, timeZone `workspace`, dateFormat `mdy-12`.
- Notification prefs for usr_maya (in-app/email/slack): publish_failed 111, post_published 100, post_upcoming 000,
  account_reauth 111, drive_issue 110, weekly_summary 010, team_activity 100.
- `platform_status`: tiktok/instagram/facebook operational `Operational`; youtube degraded
  `Degraded — uploads slower than usual`.
- Tenancy fixture: `ws_other` / `usr_other` (owner) with one account `acc_other_tt` — invisible to Maya.

### 9.2 accounts.ts (accounts package)
The 9 accounts exactly as `features/accounts/api.ts` SEED, `position` 0–8 in that order, plus: audienceCount
182000 / null / 96400 / 24100 / 38700 / 41200 / 8900 / 58900 / 3200; audienceTz NY, NY, NY, NY, America/Chicago,
NY, NY, America/Los_Angeles, America/Los_Angeles (create-post seed); `lastSyncedAt`: tt_studio now−4m, ig_studio
now−4m, ig_lena now−11m, fb_studio now−6m, yt_studio now−9m; `tokenExpiresAt`: ig_shop now+2d (→ "Token expires in
2 days"), fb_outlet 2025-11-18T17:00Z (→ "Token expired Nov 18"), others now+50d; yt_archive `disconnectedAt
2025-11-02T15:00Z` by usr_maya (→ "Disconnected by Maya · Nov 2"); tt_lena `connecting` with an `OAuthState`
(purpose account_connect, payload pendingAccountId, `expiresAt` far future, sandbox auto-completion **not** enqueued —
the seeded pending card stays pending until cancelled); externalIds `sbx_<id>`; encrypted fake tokens; profileUrls as
monitoring `ACCOUNTS` urls for studio/shop accounts (`https://www.tiktok.com/@northwind.studio`, …); sandbox flags:
acc_fb_studio `{permissionRevoked: true}`, acc_fb_outlet & acc_ig_shop `{tokenRefreshFails: true}`.

### 9.3 drive.ts (drive package)
- Connection: connected, googleEmail maya@northwind.studio, connectedSince 2025-09-12T16:00Z, lastSyncedAt now−2m,
  syncInterval 15, contentFolderId `content-2025`, brandFolderId `brand-assets`, storage usage 1 244 000 000 000,
  limit 2 000 000 000 000, videos 864e9, images 118e9, other 262e9.
- 11 folders from `DRIVE_FOLDERS` with items/counts verbatim (root `My Drive` … `brand-assets`), positions in array order.
- 19 files from `DRIVE_FILES` (`sizeBytes = round(sizeMb × 1e6)`, `modifiedAt = date T00:00Z`, `indexOrder` = array
  index, mimeType from format), plus the 6 picker images in `brand-assets` (ids `drv_logo_night`, `drv_logo_sand`,
  `drv_logo_ocean`, `drv_portrait_studio`, `drv_team_forest`, `drv_lookbook_berry`; names/tones as settings
  `DRIVE_IMAGES`; PNG/JPG 2400×2400, 0.4–3 MB, modified 2025-09-15…20, by Maya, not starred) — chosen dates keep the
  Recent view unchanged.

### 9.4 posts.ts (monitoring package) — canonical publishing data
Port `FEATURED`, `SCHEDULED_TITLES`, `PAST_TITLES`, `TONES`, `COMBOS`, `TIMES`, `PEOPLE`, `slug`, `jobId`,
`generated()`, `seed()` from `features/monitoring/api.ts` (reference port with verified figures:
`…/scratchpad/mon/mon.ts` + `run.ts`; copy into `src/seed/lib/monitoring-fixture.ts` because the scratchpad is not
durable) and map:
- account ids `tt-studio→acc_tt_studio`, `ig-studio→acc_ig_studio`, `fb-studio→acc_fb_studio`, `yt-studio→acc_yt_studio`,
  `ig-shop→acc_ig_shop`; people `Maya Rahman→usr_maya`, `Daniel Okafor→usr_daniel`, `Lena Fischer→usr_lena`.
- `scheduledAt = zonedInstant('2025-11-<day>', minutes, 'America/New_York')`; `publishedAt = scheduledAt +
  publishedAfter·60 s` (default 1); `createdAt` = parse of the display string in NY 2025 (e.g. `Nov 18, 4:12 PM` →
  2025-11-18T21:12Z); post `timezone = 'America/New_York'`.
- Insert posts in **reverse** display order so `seq DESC` reproduces DB order (FEATURED…, generated scheduled asc,
  generated past desc); target `position` = array index; ids preserved (`post_spring`, `job_8f21c4`, generated
  `job_` ids, `post_<slug>`).
- `PostMedia` snapshot = monitoring `file/duration/sizeMb` (keeps `1.8 GB`, `248 MB`, `18:40`, …); `driveFileId` =
  the Drive id when the name matches the index (`autumn_lookbook_reel_v3.mp4→f_autumn`,
  `spring_drop_teaser_cut2.mp4→f_spring`, `studio_tour_60s.mov→f_studio`, `store_opening_recap.mp4→f_store`,
  `behind_the_seams_ep4.mp4→f_seams`, `lena_morning_routine.mp4→f_lena`, `holiday_gift_guide_9x16.mp4→f_holiday`),
  else `gen_<slug>`; kind video; width/height null.
- `error` = full JobError objects from the catalog (byte-identical to `ERRORS`); `progress` 64 (job_2e4a71) and 22
  (job_256942); `queueJobId` null everywhere; post_bf cancelled targets with `cancelledFrom null`.
- `settings` per target = create-post `defaultSettings(platform)`; `caption` = title.
- `TargetEvent`s: `created` per target at post createdAt; others are derived by the client timeline.
- Expected results (e2e-asserted): 64 posts / 182 targets; counts All 182 · Scheduled 36 · Processing 2 · Published 138
  · Failed 3 · Cancelled 2 · Draft 1; every list/tab/range/platform/account/search figure in the monitoring contract.

### 9.5 analytics.ts (analytics package)
- Port `VIEWS_K`, `ENGAGEMENTS_K`, `RATE`, `PUBLISHED`, `FAILED`, `BASE`, `DESIGN_KPI`, `mulberry32`, `buildHistory()`
  (same RNG call order), `POSTS` from `features/analytics/api.ts` (reference port `…/scratchpad/an.ts` + `run.ts`;
  copy into `src/seed/lib/analytics-fixture.ts`).
- Account groups (position order): `northwind.studio` '@northwind.studio' platforms [tiktok, instagram] members
  [acc_tt_studio, acc_ig_studio]; `northwind.shop` [instagram] [acc_ig_shop]; `northwind-yt` 'Northwind Studio
  (YouTube)' [youtube] [acc_yt_studio]; `northwind-fb` 'Northwind Studio (Facebook)' [facebook] [acc_fb_studio];
  `northwind.kids` '@northwind.kids' [tiktok] **no members** (→ `no-data`).
- Per-account split shares: tiktok → acc_tt_studio 1; instagram → acc_ig_studio 0.62, acc_ig_shop 0.38; youtube →
  acc_yt_studio 1; facebook → acc_fb_studio 1. For each of the 180 days write `metric_daily(account, date, views·s,
  engagements·s, published·s, failed·s)`; `account_baselines(periodEnd 2025-11-21, 30 d)` = BASE×s (engRate unchanged,
  reach/saves null preserved); `workspace_rate_daily` = HISTORY.rate; `analytics_calibration` = DESIGN_KPI +
  `engagement: 8.1`.
- `content_insights` c1–c17 verbatim; targets map `{platform, account key}` → account id (studio/tiktok →
  acc_tt_studio, studio/instagram → acc_ig_studio, shop → acc_ig_shop, yt → acc_yt_studio, fb → acc_fb_studio);
  `c1.postId = 'post_morning'`.
- `provider_sync_states`: all 4 `ok`, `lastSyncAt = now − 14 min`.
- `best_time_slots`: (2025-11-27, 1080, 'Thu 6:00 PM'), (2025-11-28, 750, 'Fri 12:30 PM'), (2025-11-29, 600,
  'Sat 10:00 AM').

### 9.6 drafts.ts (create-post package)
Maya's draft = `seedDraft()` from `features/create-post/draft-store.ts` with ids remapped `tt_northwind→acc_tt_studio`,
`ig_northwind→acc_ig_studio`, `yt_northwind→acc_yt_studio`, `fb_northwind→acc_fb_studio` (targetIds order ig, tt, yt,
fb; settings keys; visited [acc_tt_studio, acc_ig_studio]); schedule null.

### 9.7 Figures that stay identical (asserted by e2e as formatted strings)
Session/sidebar/topbar/billing (N, Northwind Studio, Pro plan · 5 members, MR, 62 %, 1.24 TB of 2 TB, badge 3,
9 accounts); Accounts page (all 9 cards, tabs 9/2/3/2/2, banner, footers); Analytics (every figure in the analytics
contract incl. 7d/90d/custom/platform/account/empty/refresh-outage); Library + Browse + Change-folder + Drive page
(every figure; Drive "12 scheduled posts"); Settings (all, except item 9.8 #9 and #10); Monitoring (all tab/page/range/
platform/account/search/CSV/drawer figures, except 9.8 #6–#7); Overview metrics Published 148 +18, Scheduled 36 /
"today at 4:30 PM", Needs attention 5 (3 failed, 2 reauth) and its 5 rows/actions, Total views 1.28M +12.4 %, Eng. rate
6.8 % +0.4 pt, upcoming row 1 'Autumn lookbook reel · Today · 4:30 PM'; Create post (seed draft, accounts step,
customize, schedule defaults, stagger table, review, success dialog, toasts).

### 9.8 Conflicts, resolutions, and displayed figures that change
| # | Conflict | Resolution | Displayed changes |
|---|---|---|---|
| 1 | Calendar (50 posts / 57 targets) vs Monitoring (64 / 182) | Monitoring dataset is canonical (it agrees with Overview "Scheduled 36", sidebar/session failed 3, Overview attention ids) | **Calendar** now shows the monitoring data. Nov grid: 179 timed non-cancelled chips (published 138, scheduled 36, processing 2, failed 3); chips/day 1:5 2:6 3:6 4:9 5:6 6:6 7:6 8:9 9:6 10:6 11:6 12:11 13:6 14:6 15:6 16:9 17:6 18:7 19:9 20:6 21:10 22:6 23:3 24:3 25:3 26:6 27:3 28:3 29:3 30:2; most cells show "+N more"; Oct 27–31 now empty. **Day view Fri Nov 21**: 9:00 AM Morning routine with Lena (TT + IG @northwind.studio, published), 12:15 PM Black Friday teaser — final (TT published, IG processing 22 %, FB published → "Processing · uploading to Instagram"), 12:30 PM Studio tour — 60s cut (unchanged), 4:30 PM Autumn lookbook reel (unchanged; still the default Edit-schedule entry). The 6:30 PM Packaging unboxing row disappears. **Week Nov 17–23**: Mon 8:15 AM Meet the makers: Ana, 9:00 AM Denim fit guide; Tue 10:00 AM Fabric care tips #2, 12:30 PM Behind the seams ep. 4 (failed), 4:30 PM Studio playlist vol. 3; Wed 9:00 AM Spring drop teaser (failed), 12:30 PM Q&A with the founders, 6:00 PM Linen vs. cotton explained; Thu 8:15 AM Packaging unboxing, 9:00 AM New collection — night shoot; Fri as day view; Sat 9:00 AM Fabric care tips #3, 12:30 PM Studio tour — full cut; Sun 6:00 PM Holiday window reveal. Failed filter → 3 chips (Nov 12, 18, 19); the 4th calendar failure (Night shoot BTS FB Nov 14) is gone; draft `Q&A` Nov 28 gone (monitoring's draft has no time). Mobile agenda groups change accordingly. Tones/fileNames come from the monitoring posts. |
| 2 | Calendar/Monitoring account filters list different accounts | One rule: accounts with `status ∈ {connected, reauth}` and (`connected` or `hasTargets`) → acc_tt_studio, acc_ig_studio, acc_ig_shop, acc_ig_lena, acc_fb_studio, acc_yt_studio | Calendar: same 6 accounts, but Facebook now listed before YouTube (account order). Monitoring: gains "@lena.makes · Instagram" (6 options; counts 0) |
| 3 | Overview upcoming/recent literals contradict the store | Derived from the store (§5.3) | Upcoming rows 2–4: 'Fabric care tips #3 · Tomorrow · 9:00 AM' sunset [TikTok, Instagram, Facebook]; 'Studio tour — full cut · Tomorrow · 12:30 PM' ocean [Instagram, YouTube, Facebook]; 'Holiday window reveal · Sun, Nov 23 · 6:00 PM' forest [TikTok, Instagram, YouTube]; mobile whenShort 'Tomorrow · 9:00 AM', 'Tomorrow · 12:30 PM'. Recent: a single row 'Morning routine with Lena · 1h ago · 218K views' forest [TikTok, Instagram] (nothing else published in the last 24 h before 10:40 AM) |
| 4 | Overview trend/spark arrays ≠ analytics daily series | Trend = analytics daily (Σ platforms) for the window; spark = normalised views | Desktop chart line shapes (e.g. Oct 23 views 40.4K instead of 32.0K), tablet/mobile sparkline shape |
| 5 | Overview per-platform deltas (+21/+9/+4/−6 %) vs analytics per-platform views delta (+12.4 % each) | Analytics wins | Platform split footer: TikTok '+12%', Instagram '+12%', YouTube '+12%', Facebook '+12%' (green) |
| 6 | Overview engagement 86.4K not derivable | `likes+comments+shares+saves` (delta via calibration 8.1) | 'Total engagement' '86.3K' (was 86.4K); chip '+8.1%' unchanged |
| 7 | Monitoring createdBy 'Lena Fischer' vs team 'Lena Ortiz' | Authors are users | 'by Lena Ortiz' on Morning routine and generated posts whose creator was Lena Fischer (drawer header, any author text) |
| 8 | Create-post has its own Drive file copy (16 files, conflicting metadata) | Drive index is canonical; create-post derives aspect/resolution/duration/unsupported/warning with shared rules | Media step: Videos 11 cards (adds `spring_drop_teaser_cut2.mp4` 'Too long for TikTok'), `studio_tour_60s.mov` 'MOV · 1:00' 16:9 (YouTube then 'Video', not 'Short', if picked), sizes per Drive data; Images 4 cards (`night_shoot_bts_01.jpg`, `flatlay_knitwear.jpg`, `color_story_rust.png`, `linen_collection_still.jpg`) instead of the 6 `i_*` files; YouTube thumbnail picker lists those 4. Warnings for founders ('Too long for TikTok & Reels') and seams ('YouTube & Facebook only') unchanged |
| 9 | Settings "Stagger" OFF vs create-post default stagger ON | Wire create-post default to the workspace setting; seed it ON | Settings › Integrations "Stagger multi-platform posts" shows **ON** (was OFF); create-post figures unchanged |
| 10 | Picker header 'My Drive / Northwind / Brand' — folder doesn't exist | Images live in `brand-assets` | Picker header 'maya@northwind.studio · My Drive / Northwind / Brand assets' |
| 11 | Create-post `EXISTING_POSTS` vs store | Occupancy from store | Spacing note: 'Thu, Nov 27 already has 1 post (12:30 PM). This one keeps at least 5 hours between posts.' |
| 12 | Overview account select (3 options) vs analytics groups (5) | Both read `/api/analytics/meta` | Overview account select gains 'Northwind Studio (Facebook)' and '@northwind.kids' (the latter yields zero metrics) |
| 13 | Calendar retry toast claimed success from timestamps | Retry waits for the real result | Retrying a seeded failure in Calendar shows an error toast "Retry failed" (TikTok 10-min limit / YouTube quota / FB permission) instead of 'Retry succeeded' |
| 14 | Clock: calendar 10:40 vs monitoring/overview "after 12:30" | Clock pinned to 10:40 (task decision); Overview "next" excludes posts already in flight | No change beyond #3 (Overview next stays 4:30 PM; the seeded 12:15/12:30 processing jobs remain a frozen snapshot) |
| 15 | FB permission revoked on a "connected" Page | Keep acc_fb_studio connected; sandbox flag makes its publishes fail until reconnect | none |
| 16 | `@northwind.kids` not in accounts | Group with no members | none (9 accounts stays) |
| 17 | Drive "scheduled posts 12" vs 13 posts with scheduled targets | "Upcoming posts" definition (post not yet started) | none (12) |

---

## 10. Web wiring plan

### 10.1 `lib/api.ts` (replaces `mockRequest`)
```ts
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message) }
}
type Query = Record<string, string | number | boolean | readonly string[] | undefined>
export async function apiRequest<T>(path: string, init: Omit<RequestInit, 'body'> & { json?: unknown; query?: Query } = {}): Promise<T> {
  const url = new URL(path, window.location.origin)
  for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined) url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v))
  const res = await fetch(url, { ...init, credentials: 'include',
    headers: { Accept: 'application/json', ...(init.json !== undefined && { 'Content-Type': 'application/json' }), ...init.headers },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined })
  if (res.status === 204) return undefined as T
  const body = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()
  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? 'HTTP_ERROR', body?.error?.message ?? res.statusText, body?.error?.details)
  return body as T
}
export async function apiDownload(path: string, query?: Query): Promise<{ blob: Blob; total: number; filename: string }>
export const isApiError = (e: unknown, status?: number): e is ApiError => e instanceof ApiError && (status === undefined || e.status === status)
```
`mockRequest` is deleted by the integration package once no feature imports it.

### 10.2 Clock and session bootstrap
- `lib/clock.ts`: `setServerClock(info: ClockInfo)` (called from the session `queryFn`), `appNow(): number`
  (`frozen ? info.nowMs : info.nowMs + (Date.now() − receivedAt)`), `appToday(): string`, `workspaceTimeZone()`.
  Fallback before the session loads: `Date.now()`.
- Replace real-clock reads: drive `syncedAgo`, analytics `relativeTime`/`useNow` and `refreshedAt` math, accounts
  `today()`, library `INDEX_TODAY`, calendar `CALENDAR_TODAY/CALENDAR_NOW`, create-post `MOCK_NOW/mockToday`,
  monitoring `TODAY`, analytics `DATA_END` (from meta). Overview `greeting()` keeps the browser clock.
- `routes/_app.tsx`: `beforeLoad` → `ensureQueryData(sessionQueryOptions)`; on `ApiError 401` `throw redirect({ to:
  '/sign-in', search: { redirect: location.href } })`. Same in `routes/create.tsx` (outside `_app`; it now also loads the
  session for the clock). New `routes/sign-in.tsx`: "Continue with Google" → `/api/auth/google/start?redirect=…`;
  in sandbox (`/api/health`.providerMode) also "Continue as Maya Rahman" → `/api/auth/dev-login?redirect=…`.

### 10.3 Per-feature swaps (owner package in brackets)
- **session** [F]: `sessionQueryOptions` → `apiRequest<Session>('/api/session')`, sets clock. Delete `SESSION`.
- **overview** [Overview]: `overviewQueryOptions` → `GET /api/overview`; `ACCOUNT_OPTIONS` → analytics meta query
  (labels, `'all'` sentinel kept); `useResolveAttention.mutationFn`: retry → `POST /api/monitoring/jobs/retry {ids:[id]}`,
  reconnect → `runReconnect([id])` exported by accounts api (popup + poll); keep onMutate/onError/onSuccess; onSettled
  also invalidates `['monitoring']`, `['accounts']`, `['create-post','accounts']`, `['calendar']`, `['session']`. Delete
  VIEWS_K/SPARK/ENGAGEMENT_K/TREND/attentionDb/buildOverview.
- **analytics** [Analytics]: query → `GET /api/analytics`; refresh/retry → POSTs; `ACCOUNTS/DATA_START/DATA_END` →
  `analyticsMetaQueryOptions` prefetched in the analytics route loader; `validateSearch` keeps shape checks, semantic
  checks (known account, selectable days) move to the loader which `throw redirect`s to the canonical search;
  `accountPlatforms` reads `platforms`; delete the mock section.
- **drive** [Drive]: all 6 functions → endpoints #14–#23; new `driveFoldersQueryOptions` (`['drive','folders']`),
  `driveFilesByIdsQueryOptions` (`['drive','files',ids]`), `driveImagesQueryOptions` (`['drive','images']`);
  `useChangeDriveFolder.onMutate` patches from the folders cache; `useDriveCache.refresh` also invalidates `['session']`,
  `['settings','integrations']`, `['create-post','drive-files']`, and on disconnect/connect `['calendar']`,
  `['monitoring']`, `['overview']`. `useConnectDrive` handles `authorizeUrl` popup + poll. `drive/data.ts` arrays
  deleted (types move to shared). `format.ts fileLocation(file, folders, contentFolderId)` takes the folder list.
  Library `libraryFilesQueryOptions` → `GET /api/library/files`; browse-dialog/change-folder-dialog use the folders and
  by-ids queries; `features/settings/components/drive-image-picker.tsx` uses `driveImagesQueryOptions` (owned by Drive).
- **calendar** [Calendar]: query/reschedule/delete/restore/retry → #33–#38; `CALENDAR_ACCOUNTS` → `GET /api/accounts`
  filtered by rule 9.8 #2 (route `validateSearch` accepts any `acc_` id; unknown → ignored); `TIMEZONES` from shared
  `CALENDAR_TIMEZONES`; `weekStartsOn` from `session.workspace.weekStart`; `CALENDAR_NOW/TODAY` → clock; settle also
  invalidates `['monitoring']`, `['overview']`, `['session']`; retry uses `?wait=true` and toasts from the response.
- **create-post** [Create post]: files → `GET /api/library/files?folderId=<drive.folderId>` mapped with shared
  `toMediaFile()`; accounts → `GET /api/accounts` adapted (`kind = accountType`, Facebook `handle → 'Page'`); reconnect
  → accounts `runReconnect`; save → `PUT /api/drafts/current`; schedule → `POST /api/posts {draft, mode}`;
  `draftStore` hydrates in `routes/create.tsx` `beforeLoad` (awaited) from `GET /api/drafts/current` (fallback
  `blankDraft()`); `startDraftFromFiles` resolves ids through the library cache / by-ids query (still returns
  `{added, skipped}` synchronously from cache, the library selection always comes from loaded files);
  `BEST_TIMES` → `GET /api/analytics/best-times`; `EXISTING_POSTS` → `GET /api/calendar/occupancy`; `WORKSPACE_TZ` →
  session; `defaultSchedule` stagger → workspace stagger; pure model functions move to shared and are re-exported.
  onSuccess also invalidates `['session']`.
- **accounts** [Accounts]: 7 functions → #24–#32 with popup/poll (`ConnectionCancelledError` on 404 reason
  `cancelled`); toasts read old status from `variables`; remove `patchDb` rollback, `OAUTH_POOL`, `applyEmptyDemo`
  (route `demo` param removed); `newConnectionId` kept (server accepts client ids); settle also invalidates
  `['session']`, `['overview']`, `['settings','integrations']`, `['create-post','accounts']`, `['calendar']`,
  `['monitoring']`. Exports `runReconnect(ids)` for overview/create-post.
- **monitoring** [Monitoring]: #43–#49; `failedJobsCountQueryOptions` unwraps `{count}`; `ACCOUNTS/ACCOUNT_IDS` →
  accounts query + `accountHandle/accountUrl` embedded in targets; helpers `scheduledLabel/scheduledShort/
  publishedLabel/buildTimeline` switched to ISO `scheduledAt/publishedAt` + workspace TZ + `appToday()` (same output
  strings for Nov 2025); `exportJobsCsv` → `apiDownload`; settle also invalidates `['overview']`, `['calendar']`,
  `['session']`.
- **settings** [Settings]: 5 queries + 9 mutations → #50–#62; `request` becomes async; invalidate `['session']` on
  settle of workspace/profile/remove; copy-link via #55b; `SLACK_CHANNELS` → #60; keep `DRIVE_IMAGES` export until the
  integration package removes it.

Stays client-only: create-post draft store + all draft editing actions + step guards; library selection store;
all URL search state, filters and sorting (library, calendar, analytics sort); optimistic update helpers
(`useOptimisticCalendar`, `applyOptimistic`, `useOptimisticAccounts`, `useOptimisticMutation`, drive `useDriveCache`);
toasts and copy; formatters (`format.ts` files, `formatSize`, chart ticks); `nav.ts`; `platformFit`; timeline
rendering; greeting.

---

## 11. Testing

- **Unit (vitest, `src/**/*.test.ts`)**: `AnalyticsEngine` (every analytics seedFigure string from fixtures, no DB),
  overview projection (pure function over loaded rows), monitoring query builder (range/scope/count logic against the
  fixture), CSV escaping, account `lastSync`/`audience`/team `lastActive` formatters against a fixed clock,
  `ClockService` modes, `TokenCipher` round-trip/tamper/AAD, `JobError` catalog strings, shared `mediaCompat`,
  `targetIssues`, `zonedInstant` (DST), sandbox publishers' failure rules, transition state machine (table-driven).
  Shared package has its own `vitest run`.
- **E2E (vitest + supertest, `test/e2e/*.e2e.test.ts`)** against a per-run database `relay_test_<pid>_<random>`
  (created on `TEST_DATABASE_URL`'s server, dropped afterwards) and Redis with `QUEUE_PREFIX=relay-test-<pid>-<random>`:
  `global-setup.ts` creates it and runs `prisma migrate deploy`; each file
  `beforeAll` builds the Nest app (`APP_ROLE=all`, `PROVIDER_MODE=sandbox`, `CLOCK_MODE=fixed`,
  `AUTH_SANDBOX_AUTOLOGIN=false`, `SANDBOX_LATENCY=off`), calls `seedAll`, obliterates the test queues, and logs in via
  `POST /api/auth/dev-login`. `helpers/queues.ts` `waitForTarget(id, status, timeoutMs)` polls the DB for pipeline
  tests; sandbox `uploadMbps` is raised to 10 000 in tests. Files of one run execute serially (they share that run's
  DB); separate runs (parallel agents) never share anything.
- Each feature package ships `test/e2e/<feature>.e2e.test.ts` asserting its seedFigures (as formatted strings where the
  server formats, raw numbers otherwise), validation errors, role guards (viewer gets 403 on mutations), tenancy 404s,
  and the transitions it triggers.
- Run: `pnpm infra:up && pnpm --filter @smm/api test && pnpm --filter @smm/api test:e2e`; full repo `pnpm typecheck &&
  pnpm test && pnpm test:e2e`.

---

## 12. Work packages

Rules for all packages: TypeScript 7 typecheck clean (`pnpm -r typecheck`), `oxlint` clean, no edits outside owned
paths. The Prisma schema and migration are **frozen after F**; a package needing a schema change records it in
`apps/api/prisma/CHANGE_REQUESTS.md` (append-only section per package) and the integration package applies it.
Shared barrel, Nest module list, seed order and web routes are created by F so no later package edits shared wiring
files. Each package owns: its Nest module dir, its seed file, its `packages/shared/src/<feature>.ts`, its web
`features/<feature>/**` (+ listed routes), and its e2e file.

### (a) F — Foundation (one agent, first)
Owned paths: root `package.json`, `pnpm-workspace.yaml` (unchanged content check), `docker-compose.yml`,
`infra/postgres/init.sql`, `.env.example`, `README.md` (dev section); `packages/shared/**` **except** the per-feature
files, which F creates as stubs (`export {}` + TODO) for: `session.ts`(F fills it), `accounts.ts`, `drive.ts`,
`library.ts`, `analytics.ts`, `overview.ts`, `calendar.ts`, `create-post.ts`, `monitoring.ts`, `settings.ts`; F fills
`primitives.ts`, `errors.ts`, `clock.ts`, `format.ts`, `media-rules.ts`, `job-errors.ts`, `index.ts`;
`apps/api/**` except the per-feature module dirs / seed files / e2e files listed under each package — F creates each
module as an empty `@Module({})` at its final path and wires all of them in `app.module.ts`, creates each seed file as
`export async function seedX(prisma, ctx) {}` and calls them from `seed/index.ts` in order, and creates each provider
file under `providers/sandbox|live` as a class throwing `NotImplemented` registered in `provider-registry.ts`.
F implements: config/env, common (pipe, decorators, filter, errors, guards, ctx, csv, pagination, latency
interceptor), infra (prisma, clock, crypto, queue + redis), auth (Google sign-in, dev-login, autologin, sessions,
origin guard, roles), `modules/session` (full), `modules/dev` (clock, reseed, scenario), `modules/publishing/core`
(full `TargetTransitionsService`, `PublishScheduler`, target/post DTO mappers incl. calendar + monitoring DTO shapes
used by several packages), `providers/provider.types.ts`, `provider-errors.ts`, `token.service.ts`,
`providers.module.ts`, `provider-registry.ts`, `sandbox/scenario.ts`; full `prisma/schema.prisma` + the single init
migration (partial indexes declared in the schema, tenancy trigger appended); `seed/identity.ts`, `seed/lib/*`; test harness (`test/global-setup.ts`, `setup-env.ts`,
`helpers/*`, `test/e2e/auth.e2e.test.ts`, `session.e2e.test.ts`, `tenancy.e2e.test.ts`); all dependency installs
(api, shared, web `@smm/shared`). Web: `apps/web/package.json`, `vite.config.ts`, `tsconfig.app.json`, `src/lib/api.ts`
(adds `apiRequest/apiDownload/ApiError`, keeps `mockRequest` for now), `src/lib/clock.ts`, `src/lib/types.ts`
(re-exports), `src/features/session/api.ts`, `src/routes/_app.tsx`, `src/routes/sign-in.tsx`, `src/routeTree.gen.ts`.
Endpoints: #1–#6, #63–#65.
Acceptance: `pnpm install` clean; `pnpm infra:up && pnpm db:migrate && pnpm db:seed` works; `pnpm dev` serves web and
api; `GET /api/session` returns the seed session (members 5, connectedAccounts 9 — requires accounts seed, so F's e2e
asserts members 5 and the shape; counts asserted again by the integration package), the web loads behind the proxy
with autologin, 401 → `/sign-in`; unit tests for clock/crypto/csv/format/media-rules pass; transitions unit tests pass;
`tsc` 7 typecheck of api/shared/web clean; a sandbox publish of a hand-inserted target is **not** expected yet
(pipeline package).

### (b) Feature packages — wave 1 (parallel after F)

**W1 · Settings & team** — owns `apps/api/src/modules/settings/**`, `packages/shared/src/settings.ts`,
`apps/web/src/features/settings/**` except `components/drive-image-picker.tsx`, `apps/web/src/routes/_app/settings/
index.tsx|profile.tsx|billing.tsx|integrations/index.tsx`, `test/e2e/settings.e2e.test.ts`. Endpoints #50–#62, #55b,
#55c (+ `MailerPort` sandbox outbox in `modules/settings/mailer.ts`). Acceptance: every settings seedFigure (with
"Stagger ON"), key-order dirty check survives a PUT round-trip, invite duplicate 409s, owner protections, roles.

**W2 · Social accounts** — owns `modules/accounts/**`, `providers/sandbox/{oauth,profile}.sandbox.ts`,
`providers/live/{tiktok,meta,youtube}/{oauth,profile}.live.ts`, `providers/live/google/oauth.live.ts` (shared Google
OAuth client used also by Drive/YouTube), `seed/accounts.ts`, `shared/src/accounts.ts`, `apps/web/src/features/
accounts/**`, `apps/web/src/routes/_app/accounts.tsx`, `routes/_app/accounts/connect.tsx`,
`test/e2e/accounts.e2e.test.ts`. Endpoints #24–#32, account-health job. Acceptance: 9 cards' strings, connect
(sandbox completes in ~2.4 s → `Northwind Lookbook` for Instagram), cancel (TikTok 2→1), reconnect all (2), refresh
all (5), disconnect pauses that account's scheduled targets (`pausedReason`), remove only when disconnected.

**W3 · Drive & Library** — owns `modules/drive/**`, `providers/sandbox/drive.sandbox.ts`,
`providers/live/google/drive.live.ts`, `seed/drive.ts`, `shared/src/drive.ts`, `shared/src/library.ts`,
`apps/web/src/features/drive/**`, `features/library/**`, `features/settings/components/drive-image-picker.tsx`,
`routes/_app/library.tsx`, `routes/_app/library/browse.tsx`, `routes/_app/settings/integrations/drive.tsx`,
`test/e2e/drive.e2e.test.ts`. Endpoints #14–#23c. Acceptance: library 15 files in order, folder/listing/recent/
starred/shared figures, toasts' figures ('1,284 files'), 12 scheduled posts, disconnect pauses + 409s, change-folder
validation, media proxy HMAC rejects tampering.

**W4 · Analytics** — owns `modules/analytics/**`, `providers/sandbox/insights.sandbox.ts`,
`providers/live/*/insights.live.ts`, `seed/analytics.ts`, `seed/lib/analytics-fixture.ts`, `shared/src/analytics.ts`,
`apps/web/src/features/analytics/**`, `routes/_app/analytics.tsx`, `test/e2e/analytics.e2e.test.ts`. Endpoints #9–#13.
Exposes `AnalyticsEngine.compute()` (exported from `analytics.module.ts`) for Overview. Acceptance: every analytics
seedFigure (default, 7d, 90d, custom Nov 1–21, each platform, each account, no-data, no-match), refresh outage then
retry.

**W5 · Publishing pipeline** — owns `modules/publishing/pipeline/**`, `providers/sandbox/publishers/**`,
`providers/live/*/*publisher*.live.ts`, `test/e2e/pipeline.e2e.test.ts`. Implements §7.1–§7.8 processors, sweep,
recovery, semaphores, progress, auto-retry. Acceptance: with the clock advanced past a scheduled target it publishes
(status → processing with progress → published); retry of `job_8f21c4` fails again with `ERR_DURATION_LIMIT`; retry of
`job_7d1049` fails with quota until the clock passes 2025-11-22T08:00Z; `job_6a9e21` succeeds after reconnecting
acc_fb_studio; cancel during processing ends `cancelled`; restart recovery re-arms; stale `scheduleVersion` jobs no-op.

**W6 · Monitoring (+ canonical posts seed)** — owns `modules/monitoring/**`, `seed/posts.ts`,
`seed/lib/monitoring-fixture.ts`, `shared/src/monitoring.ts`, `apps/web/src/features/monitoring/**`,
`routes/_app/monitoring.tsx`, `routes/_app/monitoring/$jobId.tsx`, `test/e2e/monitoring.e2e.test.ts`. Endpoints
#43–#49. Acceptance: all monitoring seedFigures (tabs, pagination, flat page 1 ids, ranges, platform/account/search
counts, CSV 182 rows + exact header/escaping, drawer strings), 404 message, retry/cancel/undo outcomes and counts.

### (c) Feature packages — wave 2 (parallel, after W1–W6 merge)

**W7 · Calendar** — owns `modules/calendar/**`, `shared/src/calendar.ts`, `apps/web/src/features/calendar/**`,
`routes/_app/calendar.tsx`, `test/e2e/calendar.e2e.test.ts`. Endpoints #33–#39. Acceptance: figures in 9.8 #1–#2,
reschedule validation (past, processing-only post, tz-only change), delete/undo round trip identical, retry `wait`.

**W8 · Overview** — owns `modules/overview/**`, `shared/src/overview.ts`, `apps/web/src/features/overview/**`,
`routes/_app/index.tsx`, `test/e2e/overview.e2e.test.ts`. Endpoint #7 + attention dispatch. Acceptance: §9.7 overview
figures + 9.8 #3–#6, #12; Retry from Overview drops failed 3→2 in overview, monitoring count and session.

**W9 · Create post** — owns `modules/create-post/**`, `seed/drafts.ts`, `shared/src/create-post.ts`,
`apps/web/src/features/create-post/**`, `routes/create.tsx`, `routes/create/**`, `test/e2e/create-post.e2e.test.ts`.
Endpoints #40–#42 (+ uses #13, #23b, #25, #34). Acceptance: seed draft resumes at Schedule; schedule result
(4 jobs at 23:00Z, 23:00Z, 23:15Z, 00:00Z; title 'Autumn lookbook reel'); publish-now creates processing targets that
the pipeline publishes; server rejections mirror client messages; library hand-off toast unchanged; 9.8 #8, #11.

### (d) I — Integration (one agent, last)
Owns: `apps/api/prisma/**` changes from `CHANGE_REQUESTS.md`, removal of `mockRequest` and leftover mock exports
(`DRIVE_IMAGES`, etc.), `apps/web/src/lib/api.ts` cleanup, root `README.md`, `test/e2e/full-stack.e2e.test.ts`,
`scripts/verify-figures.ts` (hits every endpoint with the seed and prints a pass/fail table of all §9.7 figures and the
9.8 deltas), optional Playwright smoke (`apps/web/e2e/` loads each screen with sandbox autologin). Acceptance: `pnpm
typecheck && pnpm test && pnpm test:e2e` green; `verify-figures` all pass; cross-cache invalidations exercised (retry in
Overview updates sidebar badge; disconnect Drive updates Billing media source); no `mockRequest` import remains;
`PROVIDER_MODE=live` boots with credentials present and refuses without them.

---

## Review decisions (REVIEW.md, applied by F before the freeze)

Each finding tagged F, plus the non-F findings that needed the schema, the shared wiring, the test harness or tooling
before feature packages start, was verified against the code and the installed packages. Findings not listed are
owned by their package (W1–W9, I), which applies them as part of its own work.

| Finding | Decision | Where |
|---|---|---|
| F1 job id with `:` throws | **Accepted.** `t-<id>-a<attempt>-v<version>-r<armSeq>` | `queue-names.ts` `publishJobId`, §7.3 |
| F2 re-arm with an existing id is ignored | **Accepted.** `PublishTarget.armSeq`, bumped by every `arm()` (old job removed first); claim matches `armSeq` | `publish-scheduler.service.ts`, §0 note 6 |
| F3 cancel flag kills the restored run | **Accepted.** Per-attempt key `cancel:<targetId>:<attempt>` | `REDIS_KEY.cancel`, §7.4 |
| F4 cancel/completion race → double publish | **Accepted.** `committedAt`. `commitPoint()` row-locks and serialises with cancel; `markPublished()` writes the id unconditionally (cancelled → published + `published_after_cancel`). Cancel refuses committed or live targets; retry skips live targets and clears `committedAt` | `target-transitions.service.ts`, §0 note 8, §7.5 |
| F5 restricted members act on other accounts | **Accepted, one variation.** Every transition checks access. Post actions → 403 `ACCOUNT_ACCESS_DENIED`. A single-id *bulk* call reports the id as unchanged instead of 403: the `Outcome` contract already carries per-id results, and the Figma UI has no error state for a row action | §7.4, §0 note 9 |
| F6 OAuth state not bound to the browser | **Accepted.** `relay_oauth` HttpOnly Lax cookie, `sha256` in state; connect/drive callbacks also require the session user; sign-in matches invites only with `email_verified` | `oauth-state.service.ts`, `auth.controller.ts`, §0 note 13 |
| F7 `export *` barrel collisions | **Accepted.** Barrel = foundation modules; features via `@smm/shared/<feature>` (`exports["./*"]`), `sideEffects: false` | `packages/shared`, §0 note 3, §2 |
| F8 api tsconfig rejects `.ts` specifiers | **Accepted.** `allowImportingTsExtensions` | `apps/api/tsconfig.json` |
| F9 wave-1 seeds depend on each other | **Accepted.** F seeds the 9 canonical accounts + 5 groups | `seed/canonical.ts`, §0 note 5, §9 |
| F10 shared test DB / fixed ports | **Accepted, one variation.** Per-*run* (`<pid>_<random>`) database and Redis prefix, not per worktree: two runs in one worktree are isolated as well. `PORT`, `WEB_PORT`, `VITE_API_TARGET` from env | `test/global-setup.ts`, `vite.config.ts`, §0 notes 2, 21 |
| F11 raw-SQL partial indexes get dropped | **Accepted.** `previewFeatures = ["partialIndexes"]`; all three declared in the schema | `schema.prisma`, §4 |
| F12 periodic schedulers rewrite seeded figures | **Accepted.** `PeriodicSchedulers.upsert()` registers only `sweep` under a fixed clock and removes the rest | `infra/queue/periodic-schedulers.service.ts`, §0 note 11, §7.1, §7.7 |
| F13 three time-zone lists | **Accepted.** One `TIME_ZONE_CATALOG` (in `time.ts` rather than `primitives.ts`, beside the zone helpers); the server accepts any catalog IANA id or label | `shared/time.ts`, §7.4 |
| F14 `mediaCompat` cannot keep the warnings | **Accepted.** Rule: TikTok ≤ 600 s, Reels ≤ 900 s, landscape > 300 s is long-form (YouTube & Facebook only), so founders and seams keep their warnings (unit-tested). Live image limits (IG JPEG ≤ 8 MB, TikTok JPEG/WebP) are in `imagePublishIssue()` for publisher preflight only, so no displayed figure changes. W9-4's aspect changes are W9's to list in §9.8 | `shared/media-rules.ts`, §0 note 16 |
| F15 claim can touch a deleted post | **Accepted.** Claim joins `posts` with `deletedAt IS NULL` (W5 implements); `commitPoint` checks it too | §7.3 |
| F16 `dotenv` dependency | **Accepted.** In `dependencies`, not devDependencies: `prisma.config.ts` also runs for `migrate deploy` in production | `apps/api/package.json` |
| F17 Vitest condition unverified | **Accepted.** `@smm/source` + default conditions in `resolve` and `ssr.resolve`; a unit test imports the barrel and every feature subpath | `vitest.config.ts`, `src/common/shared-imports.test.ts` |
| F18 schema gaps | **Accepted.** `DriveFile.sharedWithMe`; `Notification` outbox table; `AuthSession @@index([expiresAt])`; `SocialAccount @@unique([workspaceId, position])` (P2002 → retry). For `PublishTarget.workspaceId` a DB trigger checks it against the post **and** the account instead of a composite FK, because overlapping relation fields complicate Prisma nested writes for every package | `schema.prisma`, init migration, §0 note 15 |
| F19 RESTRICT blocks workspace deletes | **Accepted.** `NoAction` for account/creator/inviter, `SetNull` for event actor and `disconnectedBy` | `schema.prisma` |
| F20 dev clock does not wake delayed jobs | **Accepted, other mechanism.** `rearmDue()` re-arms due targets (new `armSeq`, old delayed job removed) rather than `promote()`, which would keep jobs timed against the old clock | `publish-scheduler.service.ts`, §8 |
| F21 security polish | **Accepted.** #55b is `POST`; sliding refresh extends `expiresAt` and re-issues the cookie; `__Host-relay_session` on HTTPS; COOP disabled API-wide (the API serves JSON plus the popup callback pages only) | §5.2, `session.guard.ts`, `auth.service.ts`, `bootstrap.ts` |
| F22 ownership/config wording | **Accepted:** publishing DTOs in F-owned `shared/publishing.ts`; `TOKEN_ENCRYPTION_KEYS` in `env.ts` and `.env.example`. **Rejected:** per-package `prisma/change-requests/<pkg>.md`, because the task harness mandates the single `CHANGE_REQUESTS.md` with one section per package | §0 notes 4, 20, §4.1 |
| W2-1 removed account cannot reconnect | **Schema applied:** partial unique on active rows (`social_accounts_active_external_key`). Reviving vs. new row stays W2's choice | `schema.prisma` |
| W4-1 live analytics columns | **Schema applied:** nullable `likes/comments/shares/saves/reach` on `MetricDaily`. Engine rules are W4's | `schema.prisma` |
| W4-2 `ContentInsight` collisions | **Schema applied:** cuid id, `platform`, `externalPostId`, unique per workspace. Multi-target mapping is W4's | `schema.prisma` |
| W5-1 retries after the commit point | **Core applied:** `committedAt` + `commitPoint()` `'resume'`. Provider status polling is W5's | §0 note 8 |
| W5-2 post-publish steps fail live targets | **Schema applied:** event type `warning`. Scopes and playlist UI are W5's | `schema.prisma` |
| W9-2 `POST /api/posts` idempotency | **Schema applied:** `Post.idempotencyKey` + `@@unique([workspaceId, idempotencyKey])`. Header handling is W9's | `schema.prisma` |
| W9-3 #34 owned by W7 | **Accepted.** Occupancy is served by publishing core | `occupancy.controller.ts`, §0 note 12 |
| I-1 change requests drop partial indexes | **Resolved by F11.** I still reviews generated SQL for `DROP INDEX` and for the trigger | `CHANGE_REQUESTS.md` |
| I-3 `routeTree.gen.ts` churn | **Accepted as a rule** (§0 note 22); no `git checkout` in packages (the harness forbids it) | §0 note 22 |

Migration: the foundation's two migrations were squashed into one `20251121000000_init` (nothing had been deployed
beyond dev). The dev database `relay` was brought in line with additive DDL and its migration history row updated to
the new checksum. Prisma blocks `migrate reset` without the user's explicit consent, so a full rebuild
(`pnpm --filter @smm/api db:reset && pnpm db:seed`) is left for the user to run if wanted.
