# Prisma change requests

The schema and migrations are **frozen after the foundation (F)**. A package that needs a schema change appends a
section below — never edits `schema.prisma` or `migrations/` — and works around it until the integration package (I)
applies every request in one new migration (`prisma migrate dev --create-only`, then review the SQL: it must not drop
the partial indexes `invites_pending_email`, `social_accounts_active_external_key`, `publish_targets_due`, nor the
trigger `publish_targets_same_workspace`).

Format:

```
## <package> — <short title>
- Model / field / index:
- Why:
- Workaround until applied:
```

## F — already in the single migration `20251121000000_init` (for reference; review findings squashed in)
- `PublishTarget.armSeq` (unique BullMQ job ids), `PublishTarget.committedAt` (no cancel past the commit point).
- `Post.idempotencyKey` + `@@unique([workspaceId, idempotencyKey])` (POST /api/posts double-submit guard, W9-2).
- `MetricDaily.likes/comments/shares/saves/reach` (nullable; live insights, W4-1).
- `ContentInsight.id @default(cuid())`, `platform`, `externalPostId`, `@@unique([workspaceId, platform, externalPostId])` (W4-2).
- `DriveFile.sharedWithMe` (Drive "Shared with me" view).
- `Notification` outbox table (`publish_failed`, `account_reauth`, … events).
- `AuthSession @@index([expiresAt])`.
- Partial indexes declared in the schema (`previewFeatures = ["partialIndexes"]`): invites pending email, social
  accounts active external id (a removed account can be connected again, W2-1), due-target scan.
- `onDelete`: PublishTarget.account / Post.createdBy / Invite.invitedBy `NoAction`; TargetEvent.actor and
  SocialAccount.disconnectedBy `SetNull`.
- `TargetEventType` + `committed`, `published_after_cancel`, `warning` (commit point / post-publish warnings).
- `SocialAccount @@unique([workspaceId, position])` (max+1 races fail with P2002 → retry).
- Raw SQL at the end of the init migration (not modelled by Prisma; `migrate dev` leaves it alone, but review every
  generated migration anyway): trigger `publish_targets_same_workspace` — a target's workspaceId must equal its
  post's and its account's.
