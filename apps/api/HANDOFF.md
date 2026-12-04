# SMM implementation handoff

Calendar and Create Post use the API and shared contracts. API integration adds a cross-module publish/delete e2e case
and `pnpm verify:figures`, and documents local sandbox setup in the root README.

## Verification

- `pnpm typecheck` — pass across shared, API and web.
- `pnpm test` — 273 pass (40 shared + 233 API unit tests).
- `pnpm test:e2e` — 310 pass across 14 files using an isolated database and Redis queue namespace.
- `pnpm lint` — pass; five existing React fast-refresh warnings remain in shared UI files.
- Seeded figure verification — 48/48 pass against a disposable database.

The integration fixed the seed-sensitive transition tests, Create Post nested write and test state reuse; and connected
account reauth notifications. YouTube live setup now includes its playlist-write OAuth
scope, safe playlist behavior, and live-specific quota guidance. Meta Graph API defaults to `v27.0` and remains
configurable with `META_GRAPH_VERSION`.

## Remaining external work

Live OAuth and publishing still need developer credentials, platform audits and real-account verification. Live adapter
unit tests use scripted HTTP responses and do not verify real platform access. `CHANGE_REQUESTS.md` has no pending
package schema changes. Nothing has been committed.
