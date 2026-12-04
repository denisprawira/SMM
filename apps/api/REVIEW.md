# Review of `api/DESIGN.md` (pre-build)

I checked every finding against the web code in `apps/web/src/features/*/api.ts` (and the components that call it),
the reference fixtures in `scratchpad/mon`, the installed packages in `scratchpad/proto/node_modules`
(bullmq 6.7.8, prisma 7.10.1, tsc 7.0.2), `pnpm view` and the providers' live docs. Items marked "verified" were
reproduced locally.

The contract coverage is good. Every `mockRequest` call site and every exported query and mutation maps to an endpoint
in §5.2, and the §9.7 and §9.8 figures I recomputed from the fixture all match: Calendar 179 chips and the per-day
counts, Week Nov 17–23, Overview upcoming and recent, Nov 27 occupancy, attention rows, the Integrations summaries and
team access counts. Most problems are in the publishing pipeline, the OAuth wiring, the shared-package mechanics and
the plan for running packages in parallel.

Severity: **blocker** = breaks at first run, **major** = wrong behaviour, a security hole or a blocked work package,
**minor** = a gap or polish.

---

## F — Foundation

### F1 · blocker · The BullMQ job id format throws
§7.3 uses `jobId = t:${targetId}:a${attempt}:v${scheduleVersion}`. bullmq 6.7.8 `classes/job.js:913-915` throws
`Custom Id cannot contain :` whenever the id contains `:` and does not split into exactly 3 parts. This id splits into 4.
Every `arm()` would throw. **Fix:** use a separator other than `:`, for example `t-job_8f21c4-a1-v0-r3` (see F2 for `r`).

### F2 · major · Re-arming with the same job id is silently ignored, so targets get stuck
bullmq `addStandardJob`/`addDelayedJob` check `EXISTS jobIdKey`. If the key exists, `handleDuplicatedJob` emits
`duplicated` and adds nothing (verified in `commands/includes/handleDuplicatedJob.lua`). Completed jobs are kept for
24 h and failed jobs for 7 days (§7.5 step 7), so these re-arms all do nothing:
- the sweep's "job missing/failed → re-arm",
- recovery's "re-arm same attempt",
- `retryPost` for a future failed target (same attempt and version as the original run),
- restore after a delete or cancel when the old job is still stored.

The target then stays `processing` or `scheduled` and never runs. **Fix:** add `armSeq Int @default(0)` to
`PublishTarget`. This must happen now, because the schema is frozen after F. Increment it on every `arm()` and include
it in the job id. Alternatively, `job.remove()` (or `job.retry()` for failed jobs) before adding. The claim then
matches on `armSeq` instead of `(attempt, scheduleVersion)`.

### F3 · major · A cancel flag survives restore and kills the restored run
§7.4 sets the Redis key `cancel:<targetId>` (1 h TTL) on cancel and on `deletePost`. `restoreTargets` and `restorePost`
move processing targets to `attempt+1` and arm them, but never clear the key. The worker's `onProgress` and pre-publish
check then throw `CancelledError` straight away. Undo after a cancel (the Monitoring toast) and Undo after a delete
(Calendar) both stop working for an hour. **Fix:** key the flag per attempt (`cancel:<targetId>:<attempt>`), or `DEL`
it inside restore before arming.

### F4 · major · Cancel and completion can race into a double publish
§7.4 says "If the platform finished first (`externalPostId` written), the cancel `updateMany` excludes it". But §7.5
writes `externalPostId` only in step 5, and only under `status='processing'`. So if the cancel commits after the
platform accepted the post but before step 5, the target ends `cancelled`, the external id is thrown away
(`published_after_cancel` is only logged), and Restore re-publishes it as `attempt+1`. TikTok has no cancel at all, so
any cancel during the status poll does this. **Fix:**
- The worker persists `externalPostId`/`externalUrl` (and a `committedAt` in `providerState`) with an unconditional
  update the moment the provider returns them.
- If the target is `cancelled` at that point, it becomes `published` with a `published_after_cancel` event.
- Cancel, restore and retry refuse (409) or no-op for targets that have `externalPostId` or `committedAt`.

### F5 · major · Restricted team members can act on accounts they cannot access
§3.4 enforces `accessAccountIds` only "when publishing/scheduling". `TargetTransitionsService` (retry, cancel, restore,
reschedule, delete, retryPost, approve) never checks it. Lena (editor, 4 accounts in the seed) could cancel or retry
the Facebook and YouTube jobs, or delete a post whose targets include Facebook. **Fix:** every transition filters ids by
`ctx` access. Single-id calls return 403 `ACCOUNT_ACCESS_DENIED`. Bulk calls report denied ids as unchanged. Post-level
calls (delete, reschedule) need access to every target of the post.

### F6 · major · OAuth state is not bound to the browser (login CSRF and account-connect hijack)
`OAuthState` holds `workspaceId`/`userId`, but the callbacks (`/api/auth/google/callback`,
`/api/oauth/:platform/callback`, `/api/drive/oauth/callback`) are `@Public()` and check only the state row.
- An attacker can start `account_connect` in their own workspace and send the authorize URL to a victim. The victim's
  consent then attaches the victim's TikTok, Instagram, YouTube or Drive to the attacker's workspace.
- For sign-in, an attacker's code and state can log a victim into the attacker's account.

**Fix:**
- On start, set an HttpOnly, `SameSite=Lax`, 10-minute cookie `relay_oauth=<nonce>` and store `sha256(nonce)` in
  `OAuthState`. The callback requires a matching cookie.
- For connect and drive flows, also require the session user to equal `state.userId` (Lax cookies are sent on the
  provider's top-level redirect).
- For sign-in, require the `email_verified` claim before matching invites by email (§3.2).

### F7 · major · The `export *` barrel in `@smm/shared` will not type-check
§2 says `index.ts` does `export *` from every feature module, and each feature package writes its own module in
parallel. Many names are already duplicated across the web features being moved:
- `PLATFORMS` (accounts, analytics, monitoring)
- `accountLabel` (accounts, analytics, monitoring)
- `STATUS_LABEL` (calendar, monitoring)
- `TIMEZONES` (calendar, create-post)
- `formatClock` (monitoring, create-post)
- `hasFilters` (library, calendar)
- `matchesTarget` (calendar, monitoring)
- `SortKey` (analytics, library)
- the `DriveFile` and `SocialAccount` types (drive and create-post; accounts and create-post)

I verified with tsc 7.0.2 that `export *` of two modules exporting the same name fails with `TS2308 Module './b.ts' has
already exported a member named 'PLATFORMS'`. Because F owns `index.ts`, no feature package can fix this, and it breaks
every package's typecheck. Separately, §2.3 mentions `@smm/shared/…` subpath imports, but `exports` only declares `"."`.
**Fix:** add subpath exports
`"./*": { "@smm/source": "./src/*.ts", "types": "./dist/*.d.ts", "default": "./dist/*.js" }`. Features import from
`@smm/shared/<feature>`, and the barrel re-exports only the F-owned modules. Also add `"sideEffects": false`.

### F8 · major · The `apps/api` tsconfig cannot type-check the shared sources
Shared source files import siblings with `.ts` specifiers (§1.4). With `customConditions: ["@smm/source"]`, tsc
type-checks those files as part of the api program. I verified with tsc 7.0.2 that this reports
`TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled`, and that
adding the flag fixes it. Web already sets the flag; the §1.3 api tsconfig does not. **Fix:** add
`"allowImportingTsExtensions": true` to `apps/api/tsconfig.json` (allowed because it is `noEmit`).

### F9 · major · Wave-1 packages cannot reach acceptance without each other's seeds
- `PublishTarget.account` is a required foreign key, so W6's posts seed cannot insert until W2's accounts seed exists.
- W4 needs accounts (`metric_daily`, group members, `content_insight_targets`) and `post_morning` (W6) for
  `ContentInsight.postId`.
- W1's "Lena access 4" uses `accessAccountIds.filter(existing)`, which needs W2's accounts.
- W3's "12 scheduled posts" needs W6's posts.

All of these run in parallel. **Fix:** F seeds the canonical rows the others reference: the 9 accounts (identity
fields, tokens, positions) and the account groups. Each package's seed then only adds its own data. Or F ships a
`seed/lib/fixtures.ts` with a minimal posts and targets skeleton that W6 later replaces.

### F10 · major · Parallel agents will share one test database and clobber each other
§11 uses one `TEST_DATABASE_URL` (`relay_test`, created by `infra/postgres/init.sql`), and each e2e file truncates and
reseeds it. Parallel agents in separate worktrees share the same docker Postgres, so their e2e runs wipe each other's
data. Ports 3000 and 5173 are also fixed. **Fix:**
- `global-setup.ts` derives the database name from a worktree hash (`relay_test_<hash>`) and does `CREATE DATABASE` plus
  `migrate deploy`.
- `QUEUE_PREFIX` uses the same hash.
- `PORT` and the Vite port come from env.

### F11 · major · The raw-SQL partial indexes will be dropped by the next `prisma migrate dev`
§4 appends `invites_pending_email` (a partial UNIQUE index) and `publish_targets_due` as raw SQL. Prisma diffs the
schema against the migrations, so when package I applies `CHANGE_REQUESTS.md` with `migrate dev`, the next migration
will generate `DROP INDEX` for both. Prisma 7.10.1 ships a `partialIndexes` preview: I found the string in
`schema_engine_bg.wasm`, and a schema with `previewFeatures = ["partialIndexes"]` and
`@@index([scheduledAt], where: raw("status = 'scheduled'"))` passes `prisma validate`. **Fix:** declare both indexes in
the schema with the preview (`@@unique([workspaceId, email], where: raw(...))` for invites) instead of raw SQL. W2-1
needs the same mechanism.

### F12 · major · Periodic schedulers change seeded figures in sandbox and in e2e
A BullMQ job scheduler with `every` runs once immediately when it is upserted. bullmq
`classes/job-scheduler.js:84` says so: "Using option immediately with every … Job will run immediately anyway".
§7.7 upserts the schedulers on boot, so on every boot:
- `drive-index` sets `lastSyncedAt=now` ("Synced just now" instead of "2 min ago"),
- `insights-sync` updates `provider_sync_states`, consumes `youtubeInsightsOutage` (so the refresh-outage demo and its
  e2e fail) and bumps `lastSyncAt`,
- `account-health` and `oauth-gc` also run.

With `CLOCK_MODE=fixed` the clock never moves, so these runs only damage the seed. **Fix:** with `CLOCK_MODE=fixed`,
register only `sweep`. The other schedulers are triggered only by `POST /api/dev/clock` or by explicit endpoints. This
rule is owned by F in `queue.module`/`RecoveryService` and must be respected by W3, W4 and W5.

### F13 · major · Three time zone lists disagree, and posts in other zones break the Calendar
- settings `TIME_ZONES` has 9 zones (Berlin, Singapore, Sydney…),
- create-post `TIMEZONES` has America/Denver and no Jakarta,
- calendar `TIMEZONES` has Asia/Jakarta and no Denver.

§5.3 maps `post.timezone` with `calendarTzLabel()` and makes reschedule accept only `CALENDAR_TIMEZONES`. A post
created in Denver, or in any workspace zone such as Europe/Berlin (create-post defaults to the workspace zone), has no
calendar label and cannot be rescheduled with a `tz`. **Fix:** one shared `TIME_ZONE_CATALOG`
(`{ iana, label, short }`, a superset of all three) in `primitives.ts`. Every picker filters it, and the server accepts
any catalog IANA value.

### F14 · major · `media-rules.ts` cannot reproduce the "unchanged" create-post warnings, and misses live limits
§9.8 #8 promises that founders keeps 'Too long for TikTok & Reels' and seams keeps 'YouTube & Facebook only'. But the
limits in the design are TikTok 600 s (§6.3, compatNote 'under 10 min') and Instagram Reels 900 s (§6.3; Meta docs say
3 s–15 min).
- Seams (516 s, 16:9) would become TikTok- and IG-compatible.
- Founders (768 s) would become IG-compatible.

So `unsupported` and `warning` change, contrary to §9.8. The live format limits are also missing:
- Instagram images must be JPEG and ≤ 8 MB (Meta IG User Media reference). `f_color` is PNG and `f_night` is 8.4 MB.
- TikTok photo posts accept JPEG/WebP only (TikTok media-transfer guide), so `f_color` PNG is out.

**Fix:** write down the exact `mediaCompat` rule set, for example whether landscape video over N s is excluded from
TikTok and IG. Include the per-platform image format and size rules so the live publishers never receive a selection
the UI allowed. List every resulting figure change in §9.8.

### F15 · minor · The claim can move a deleted post's target to `processing`
The §7.3 claim `UPDATE` does not check `posts.deleted_at`, and the "Post deleted → exit" check comes after the status
has already changed. That breaks "statuses are not changed so restore is exact". **Fix:**
`UPDATE … FROM posts p WHERE p.id = t.post_id AND p.deleted_at IS NULL AND …`.

### F16 · minor · `dotenv` must be an explicit dependency
`prisma.config.ts` imports `dotenv/config`. prisma 7.10.1 does not depend on dotenv: its deps are mysql2, postgres,
@prisma/dev, @prisma/config (c12, effect, …) and the engines. With pnpm's isolated `node_modules`, a transitive
dependency would not resolve anyway. The prototype in `scratchpad/proto` installed `dotenv` explicitly.
**Fix:** add `dotenv` to the api devDependencies.

### F17 · minor · The Vitest `@smm/source` condition setup is unverified
`resolve: { conditions: ['@smm/source'] }` replaces the default conditions and may not apply to the SSR/node
environment Vitest uses. The prototype's Vitest config never imported a workspace package. **Fix:** use
`conditions: ['@smm/source', ...defaultServerConditions]` in both `resolve` and `ssr.resolve`, and add one unit test
that imports `@smm/shared`.

### F18 · minor · Schema gaps to close before the freeze
- `DriveFile` has no `sharedWithMe` column, but §5.3 builds the "Shared with me" view from it.
- No notification table exists, yet §6.2 and §7.5 emit `account_reauth`/`publish_failed`. State "log only" or add an
  outbox table.
- `PublishTarget.workspaceId` is denormalized and unchecked against `post.workspaceId`.
- `SocialAccount.position` is computed as max+1, which races.
- `AuthSession` has no `expiresAt` index for garbage collection.

### F19 · minor · Default `Restrict` relations can block deletes
`PublishTarget.account`, `Post.createdBy`, `TargetEvent.actor` and `Invite.invitedBy` default to `ON DELETE RESTRICT`.
Postgres checks RESTRICT immediately, so deleting a Workspace whose cascades reach `social_accounts` before
`publish_targets` fails. **Fix:** use explicit `onDelete: NoAction` (deferred to end of statement) or `SetNull` for the
actor and inviter.

### F20 · minor · The dev clock does not wake delayed jobs in `offset` mode
`POST /api/dev/clock {advanceMinutes}` "triggers a sweep", but the sweep skips targets whose delayed job exists. In
`offset` mode, targets already armed with a real-time delay do not fire when the clock jumps. **Fix:** after a clock
change, `promote()` delayed publish jobs whose `scheduledAt ≤ now`, or re-arm them using F2.

### F21 · minor · Security polish in the shared middleware
- `GET /api/settings/team/invites/:id/link` rotates the invite token on a GET, which skips the OriginGuard. Make it
  POST.
- Sliding expiry refreshes `lastSeenAt` but never extends `expiresAt` or re-issues the cookie.
- Prefer `__Host-relay_session` in production.
- helmet's default `Cross-Origin-Opener-Policy: same-origin` on the callback HTML cuts `window.opener`, so
  `postMessage` and `window.close()` fail. Set `unsafe-none` (or `same-origin-allow-popups`) on the callback routes.

### F22 · minor · Ownership and configuration wording
- F builds the calendar and monitoring DTO mappers, but their schemas live in `calendar.ts`/`monitoring.ts`, which W7
  and W6 own as stubs. Put the publishing DTO schemas in an F-owned module (for example `shared/src/publishing.ts`).
- Replace the single append-only `CHANGE_REQUESTS.md` with `prisma/change-requests/<pkg>.md` to avoid merge conflicts.
- §4.1 mentions `TOKEN_ENCRYPTION_KEYS` (rotation), but `.env.example` and `env.ts` only define
  `TOKEN_ENCRYPTION_KEY`.

---

## W1 — Settings & team

### W1-1 · minor · Team member ids and invite initials are undefined
`TeamMember.id` is the **user id** for members (`usr_lena`) and the invite id for invites. #53 and #54 must look up the
`Membership` by `(ctx.workspaceId, userId)`, not by `Membership.id` (a cuid). Invite initials in the mock are
`email.slice(0,2).toUpperCase()` (`AL`), which §5.3 does not specify. **Fix:** state both.

### W1-2 · minor · Profile photo is not validated
Workspace `logo.id` must be an indexed image (422), but `PUT /api/me/profile` `photo.id` has no such rule.
**Fix:** apply the same rule.

---

## W2 — Social accounts

### W2-1 · major · A removed account can never be connected again
Remove (#32) soft-deletes and keeps `externalId`. Connect then upserts by `@@unique([workspaceId, platform,
externalId])`, finds the deleted row and returns 409 `ALREADY_CONNECTED`. **Fix:** either a partial unique
`WHERE deleted_at IS NULL` (preview, see F11), or revive the soft-deleted row on connect (clear `deletedAt`, keep the id
so target history stays linked).

### W2-2 · major · OAuth popups will be blocked
`runReconnect` (also used by Overview and create-post) and connect open `authorizeUrl` after `await`ing the POST. Safari
blocks `window.open` outside the click task, and Chrome only allows it within transient activation. "Reconnect all"
across TikTok, Meta and YouTube needs several popups from one click, and only the first would open. **Fix:**
- Open `about:blank` synchronously in the click handler, then set `popup.location` when the URL arrives.
- For several platforms, run one popup per platform behind a "Continue with <Platform>" step, or use a full-page
  redirect flow.
- Applies to W3's Drive connect too.

### W2-3 · minor · Client-chosen account ids leak existence and race
- Client-chosen ids (`newConnectionId()`) are global primary keys. An id that exists in another workspace returns 409,
  which leaks its existence. Scope the check, or let the server pick ids and return them.
- Cancel (#28) and completion can race: cancel must be conditional on `status='connecting'`, and completion must
  consume the state and fill the row in one transaction.

---

## W3 — Drive & Library

### W3-1 · minor · Brand-assets figure changes are missing from §9.8
The 6 picker images are seeded into `brand-assets`. §9.8 #10 lists only the header change.
- **Picker:** #18 returns "image files under `brandFolderId`", which includes the existing `f_brand_logo`
  (`northwind-logo-lockup.png`). The picker shows **7** images, not 6.
- **Browse dialog:** the Brand assets folder lists **8** files instead of 2.

**Fix:** list both in §9.8, or filter the picker to the 6 ids (for example a `pickerImage` flag).

### W3-2 · minor · The media proxy is out of step with TikTok's pull rules
TikTok `PULL_FROM_URL` must stay downloadable for up to 1 h after the task starts, must be HTTPS with no 3xx, and must
sit under a verified domain or URL prefix (TikTok media-transfer guide). A 15-minute TTL can expire mid-pull.
**Fix:** TTL ≥ 60 min, or bind validity to "target still processing". Never redirect. Document the verified prefix
`PUBLIC_URL/api/media/`.

### W3-3 · minor · The sandbox Drive provider only accepts `gen_` ids in `open()`
§6.3 lets `open()` serve `gen_` ids, but the worker preflight calls `DriveProvider.get()` first (§7.5 step 2), which
would return `ERR_FILE_MISSING` for every generated seed post. **Fix:** `get()` must accept them too.

### W3-4 · minor · Live Drive operations notes are missing
`drive.readonly` is a Google *restricted* scope, which needs verification plus a CASA assessment. Apps in "Testing" get
7-day refresh tokens. **Fix:** document both, or consider `drive.file` with the Picker.

---

## W4 — Analytics

### W4-1 · major · Live mode cannot feed the analytics engine
The engine ports `buildAnalytics`, which scales `BASE` (likes, comments, shares, saves, reach, engRate, posts) by window
ratios of the daily series. In the design:
- those come only from `AccountBaseline`, which is seeded once (`periodEnd 2025-11-21`) and never written by insights
  sync (§6.4, §7.8 write `metric_daily` and `content_insights` only);
- `MetricDaily` has no likes, comments, shares, saves or reach columns.

In live mode the KPI row and platform table stay frozen at the seed values, or are empty. **Fix (schema, via F before
the freeze):**
- Add nullable `likes, comments, shares, saves, reach` columns to `MetricDaily`.
- With no calibration row, the engine sums the real columns.
- Baselines and calibration remain sandbox-only.
- `published`/`failed` should come from `publish_targets`, not platform insights.

### W4-2 · major · `ContentInsight` collides across workspaces
`ContentInsight.id` is a global primary key set to "platform post ids otherwise". The same external account may be
connected in two workspaces (the unique key includes `workspaceId`), so their syncs collide (P2002, or one overwrites
the other's row). There is also no `platform` or `externalPostId` column, although §6.4 links content "via
`externalPostId`". **Fix:** a cuid id, plus `platform`, `externalPostId` and `@@unique([workspaceId, platform,
externalPostId])`. Also define how a multi-target Relay post becomes one row with weighted targets.

### W4-3 · major · Refresh and sync semantics are ambiguous
§6.1 `InsightsProvider.sync(account, since)` is per account, but #11 calls `sync(workspace, p)` and stores state per
platform. It is unclear whether `acc_fb_outlet` (reauth) and `acc_yt_archive` (disconnected) are synced. If they are,
live refresh marks Facebook and YouTube as `error`. **Fix:** sync only `connected` accounts. A platform is `error` only
when a connected account fails with a provider error. A reauth failure flips that account to `reauth` without failing
the platform.

### W4-4 · minor · Smaller analytics gaps
- **Stale memo:** the `PREV_CAL` memo lives in the API process, but the insights job runs in the worker, so the memo
  goes stale. Key it by `analyticsRefreshedAt` or a data version.
- **Best times:** `best_time_slots` holds fixed dates. In live or system-clock mode, `BEST_TIMES[0]` (2025-11-27) is in
  the past, so create-post's default schedule fails "Pick a time in the future". Compute rolling slots, or skip past
  ones.
- **Overview engagement:** W8 needs `engagement` (likes + comments + shares + saves) with the `engagement` calibration
  key. Expose it from `AnalyticsEngine.compute()` now, because W8 is wave 2.

---

## W5 — Publishing pipeline

### W5-1 · major · Retries after the commit point duplicate the post
"A retry of the same attempt resumes" covers only the byte upload. These irreversible steps are not guarded:
- TikTok re-`init` after the last chunk,
- IG `media_publish`,
- FB `upload_phase=finish`,
- YouTube's final 200 when the response is lost.

A BullMQ auto-retry or recovery re-run then creates a second post. **Fix:** per provider, write
`providerState.committedAt` and the provider id (`publish_id`, `creation_id`, `video_id`) *before* the irreversible
call. On resume with `committedAt` set, poll status (`/v2/post/publish/status/fetch/`, `GET /{container}?fields=
status_code`, `GET /{video_id}?fields=status`) instead of calling again. Pairs with F4.

### W5-2 · major · Post-publish steps can fail a target that is already live
`thumbnails.set`, `playlistItems.insert` and the IG `comment_enabled` toggle run after the platform post exists. If they
throw, the target fails, a retry re-uploads, and the post is duplicated. Also:
- `playlistItems.insert` requires the `youtube`, `youtube.force-ssl` or `youtubepartner` scope (YouTube Data API
  reference, checked). The §6.4 scope list (`youtube.upload`, `youtube.readonly`, `yt-analytics.readonly`) lacks it.
- The seed draft's `playlist: 'fall-2025'` is not a playlist id.

**Fix:** post-publish steps are best-effort: record warnings in `TargetEvent`, never fail the target. Either add
`youtube.force-ssl` or hide the playlist option until real ids come from `playlists.list`.

### W5-3 · major · The per-account semaphore and limiter are undefined
§7.5 step 3 "acquire" does not say what happens when the semaphore is busy. Blocking holds one of the 4 worker slots;
throwing burns a BullMQ attempt and, after 3, a target fails with no provider error. §6.4 promises a per-account
TikTok limit (6 `init`/min per token), but the BullMQ OSS limiter is per queue (group limits are BullMQ Pro). **Fix:**
when the semaphore is busy, `job.moveToDelayed(now+N, token)` and throw `DelayedError`, which does not count as an
attempt. Implement the per-token window in Redis the same way. Use `worker.rateLimit(retryAfterMs)` plus
`RateLimitError` for `ERR_RATE_LIMITED`.

### W5-4 · major · Sandbox failure timing breaks §9.8 #13 and the Calendar `wait=true` path
The sandbox TikTok publisher fails `ERR_DURATION_LIMIT` "after streaming 100%". `f_spring` is 1.8 GB, which at the
seeded `uploadMbps: 80` takes about 180 s. If the YouTube quota check also runs after streaming, `f_seams` (1.4 GB) takes
about 140 s. Calendar retry `?wait=true` gives up at 15 s and returns `processing`, so the promised "Retry failed" toast
never appears, and the response shape for a timeout is undefined. Live mode fails both before streaming (TikTok
`creator_info` `max_video_post_duration_sec`; YouTube returns `quotaExceeded` at session init). **Fix:**
- Sandbox TikTok duration and YouTube quota checks fail in `preflight()`.
- Define the timeout response as `CalendarPost` with targets still `processing` plus a `pending: true` flag, and have
  W7 toast "Retry in progress" in that case.

### W5-5 · major · Live platform constraints are not documented
- **YouTube visibility:** API projects that have not passed audit upload videos locked to *private*.
- **YouTube quota:** project-level quota is shared across workspaces using that Google Cloud project, and YouTube can
  also enforce channel upload limits. The quota model and allocations can change; do not use the old 1,600/10,000-unit
  estimate here. Integration changed live copy to direct operators to check both limits while preserving sandbox
  fixture copy. See [current YouTube quota guidance](https://developers.google.com/youtube/data/determine_quota_cost).
- **TikTok audit:** unaudited Content Posting clients can only post `SELF_ONLY`. `privacy_level` must be one of
  `creator_info.privacy_level_options`, and TikTok requires specific consent UX.

**Fix:** add a "live readiness" section (audits, quota extension, global quota budgeting and alerting), and map
`whoCanView` onto the allowed options.

### W5-6 · minor · Smaller provider and recovery fixes
- Meta error 190 is an invalid or expired token: map it to `ERR_TOKEN_EXPIRED` / reauth, not `ERR_PERMISSION_REVOKED`.
- Non-Reel Facebook resumable video uses the `graph-video.facebook.com` host.
- `META_GRAPH_VERSION=v24.0`, while the Meta docs are on v27.0. Pin the current version and track deprecation.
- Recovery's "not active|waiting|delayed" set misses `prioritized` and `waiting-children`.
- Resuming paused targets whose time already passed publishes them immediately and late. Decide the product rule,
  for example fail with a "missed window" error after N hours.

---

## W6 — Monitoring

### W6-1 · minor · Search input reaches `ILIKE` unescaped
`q` goes into `ILIKE`, so `%`, `_` and `\` in user input act as wildcards (`q=%` matches everything, unlike the mock's
`includes`). **Fix:** escape them and use `ESCAPE '\'`.

### W6-2 · minor · CSV export allows formula injection
Titles starting with `= + - @` reach the CSV unchanged (the mock does the same). **Fix:** keep byte parity for the seed,
and document the decision or prefix `'` for cells starting with those characters.

---

## W7 — Calendar

### W7-1 · minor · Past-time checks compare wall clocks across zones
`isPast(at)` compares the post's wall-clock string (in `post.timezone`) with "now". §10.3 only swaps `CALENDAR_NOW` for
the clock. For a Los Angeles post viewed in a New York workspace, the comparison is off by 3 h (drag-drop and reschedule
validation disagree with the server's `zonedInstant` check). **Fix:** compare instants:
`zonedInstant(at, post.timezone) <= appNow()`.

(The retry `wait` timeout is in W5-4, and the time zone list mismatch is in F13.)

---

## W8 — Overview

### W8-1 · minor · An unknown account filter turns into a page error
`routes/_app/index.tsx` `validateSearch` passes any string as `account`, and the loader awaits
`ensureQueryData(overviewQueryOptions)`. The new 400 `Unknown account filter` then becomes a route error page, where the
mock rendered data. **Fix:** canonicalize in the loader against `/api/analytics/meta` and `throw redirect` (as §10.3
does for analytics).

---

## W9 — Create post

### W9-1 · major · "Publish now" targets are stored without a time
§5.3 sets `scheduledAt = null` for `mode: 'now'`. Monitoring then treats them as unscheduled drafts:
- they show only in month ranges, under any month,
- they show 'Not scheduled',
- `publishedAfter = round((publishedAt − null)/60000)`.

The Calendar omits them, and Overview "recent" ordering is undefined. **Fix:** `scheduledAt = now` for `now` mode.

### W9-2 · major · `POST /api/posts` is not idempotent
A double submit or network retry creates two posts that both publish. **Fix:** the client sends `Idempotency-Key`
(a draft revision uuid). The server keeps a unique `(workspaceId, key)` for 24 h and returns the first result. This
needs a column or table, so request it from F before the freeze.

### W9-3 · major · W9 depends on an endpoint W7 builds in the same wave
`EXISTING_POSTS` moves to #34 `GET /api/calendar/occupancy`, which W7 owns. W9 runs in parallel with W7, so the spacing
note and its acceptance (9.8 #11) cannot be built or tested. **Fix:** move #34 to F (publishing core) or to W9.

### W9-4 · minor · §9.8 #8 misses media-card changes
Drive is canonical, so beyond studio and spring:
- `packaging_unboxing.mp4` is 1080×1350 → **4:5** (was 9:16), so YouTube shows 'Video' instead of 'Short'.
- `store_opening_recap.mp4` is 1920×1080 → **16:9** (was 9:16), with the same YouTube change and its compat note.
- `holiday_gift_guide_9×16.mp4` becomes `…9x16.mp4`.

**Fix:** list these in §9.8 #8.

### W9-5 · minor · YouTube thumbnail id is not validated
`settings.youtube.thumbnailId` is not checked against the Drive index (only media ids are). **Fix:** validate it like
media.

### W9-6 · minor · Viewers get a route error on /create
`GET /api/drafts/current` requires contributor, so a viewer's `routes/create.tsx` `beforeLoad` gets a 403 route error.
**Fix:** redirect viewers, or hide "Create post".

---

## I — Integration

### I-1 · major · Change requests must not drop the partial indexes
If F11 is not adopted, applying `CHANGE_REQUESTS` with `prisma migrate dev` generates `DROP INDEX invites_pending_email`
and `publish_targets_due`. **Fix:** inspect every generated migration for DROP INDEX, or use the `partialIndexes`
preview.

### I-2 · minor · `verify-figures` must cover the figures this review adds
Add the 9.8 additions from W3-1 and W9-4, and a scheduler-drift check that boots, waits 2 s and re-verifies
"Synced 2 min ago" and the YouTube outage demo (F12).

### I-3 · minor · `routeTree.gen.ts` gets rewritten by every package
Every web `typecheck` runs `tsr generate`, which rewrites `routeTree.gen.ts` (owned by F). **Fix:** only commit it from
F and I, and have packages run `git checkout -- apps/web/src/routeTree.gen.ts` if it changes without a route change.

---

## Counts

| Package | blocker | major | minor | total |
|---|---|---|---|---|
| F | 1 | 13 | 8 | 22 |
| W1 | 0 | 0 | 2 | 2 |
| W2 | 0 | 2 | 1 | 3 |
| W3 | 0 | 0 | 4 | 4 |
| W4 | 0 | 3 | 1 | 4 |
| W5 | 0 | 5 | 1 | 6 |
| W6 | 0 | 0 | 2 | 2 |
| W7 | 0 | 0 | 1 | 1 |
| W8 | 0 | 0 | 1 | 1 |
| W9 | 0 | 3 | 3 | 6 |
| I | 0 | 1 | 2 | 3 |
| **Total** | **1** | **27** | **26** | **54** |
