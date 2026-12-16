-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Platform" AS ENUM ('tiktok', 'instagram', 'facebook', 'youtube');

-- CreateEnum
CREATE TYPE "PublishStatus" AS ENUM ('draft', 'scheduled', 'processing', 'published', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "ConnectionStatus" AS ENUM ('connected', 'reauth', 'disconnected', 'connecting');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('video', 'image');

-- CreateEnum
CREATE TYPE "ThumbnailTone" AS ENUM ('sunset', 'ocean', 'forest', 'studio', 'night', 'sand', 'berry', 'slate');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('owner', 'admin', 'editor', 'contributor', 'viewer');

-- CreateEnum
CREATE TYPE "OAuthPurpose" AS ENUM ('signin', 'drive', 'account_connect', 'account_reconnect');

-- CreateEnum
CREATE TYPE "SyncState" AS ENUM ('ok', 'error');

-- CreateEnum
CREATE TYPE "PauseReason" AS ENUM ('drive_disconnected', 'account_disconnected');

-- CreateEnum
CREATE TYPE "HealthState" AS ENUM ('operational', 'degraded');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('pending', 'approved');

-- CreateEnum
CREATE TYPE "TargetEventType" AS ENUM ('created', 'scheduled', 'queued', 'fetched', 'uploading', 'published', 'rejected', 'retry_requested', 'cancelled', 'restored', 'rescheduled', 'paused', 'resumed', 'deleted', 'undeleted', 'committed', 'published_after_cancel', 'warning');

-- CreateTable
CREATE TABLE "workspaces" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "planLabel" TEXT NOT NULL DEFAULT 'Pro plan',
    "logo" JSONB,
    "timeZone" TEXT NOT NULL DEFAULT 'America/New_York',
    "weekStart" TEXT NOT NULL DEFAULT 'monday',
    "autoRetry" BOOLEAN NOT NULL DEFAULT true,
    "stagger" BOOLEAN NOT NULL DEFAULT true,
    "requireApproval" BOOLEAN NOT NULL DEFAULT true,
    "slackChannel" TEXT,
    "slackWorkspaceName" TEXT,
    "analyticsRefreshedAt" TIMESTAMP(3),
    "sandbox" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "googleSub" TEXT,
    "photo" JSONB,
    "timeZone" TEXT NOT NULL DEFAULT 'workspace',
    "dateFormat" TEXT NOT NULL DEFAULT 'mdy-12',
    "lastActiveAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "accessAll" BOOLEAN NOT NULL DEFAULT true,
    "accessAccountIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invites" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "accessAll" BOOLEAN NOT NULL DEFAULT true,
    "accessAccountIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "invitedById" TEXT NOT NULL,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tokenHash" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_sessions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "userAgent" TEXT,

    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_states" (
    "id" TEXT NOT NULL,
    "purpose" "OAuthPurpose" NOT NULL,
    "platform" "Platform",
    "workspaceId" TEXT,
    "userId" TEXT,
    "codeVerifier" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "oauth_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "inApp" BOOLEAN NOT NULL,
    "email" BOOLEAN NOT NULL,
    "slack" BOOLEAN NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("userId","workspaceId","eventId")
);

-- CreateTable
CREATE TABLE "drive_connections" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connected" BOOLEAN NOT NULL,
    "googleEmail" TEXT NOT NULL,
    "googleSub" TEXT,
    "scope" TEXT NOT NULL DEFAULT 'https://www.googleapis.com/auth/drive.readonly',
    "connectedSince" TIMESTAMP(3) NOT NULL,
    "disconnectedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "syncIntervalMinutes" INTEGER NOT NULL DEFAULT 15,
    "contentFolderId" TEXT NOT NULL,
    "storageUsageBytes" BIGINT NOT NULL DEFAULT 0,
    "storageLimitBytes" BIGINT NOT NULL DEFAULT 0,
    "videosBytes" BIGINT NOT NULL DEFAULT 0,
    "imagesBytes" BIGINT NOT NULL DEFAULT 0,
    "otherBytes" BIGINT NOT NULL DEFAULT 0,
    "brandFolderId" TEXT,
    "accessTokenEnc" TEXT,
    "refreshTokenEnc" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "changesPageToken" TEXT,

    CONSTRAINT "drive_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drive_folders" (
    "pk" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "driveId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentDriveId" TEXT,
    "items" INTEGER NOT NULL,
    "videos" INTEGER NOT NULL,
    "images" INTEGER NOT NULL,
    "subfolders" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "drive_folders_pkey" PRIMARY KEY ("pk")
);

-- CreateTable
CREATE TABLE "drive_files" (
    "pk" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "driveId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "tone" "ThumbnailTone" NOT NULL,
    "parentDriveId" TEXT NOT NULL,
    "durationSec" INTEGER,
    "sizeBytes" BIGINT NOT NULL,
    "modifiedAt" TIMESTAMP(3) NOT NULL,
    "modifiedByName" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "format" TEXT NOT NULL,
    "codecs" TEXT,
    "starred" BOOLEAN NOT NULL DEFAULT false,
    "sharedWithMe" BOOLEAN NOT NULL DEFAULT false,
    "thumbnailLink" TEXT,
    "webViewLink" TEXT,
    "trashed" BOOLEAN NOT NULL DEFAULT false,
    "indexOrder" INTEGER NOT NULL,

    CONSTRAINT "drive_files_pkey" PRIMARY KEY ("pk")
);

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "externalId" TEXT,
    "name" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "initials" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "status" "ConnectionStatus" NOT NULL,
    "reconnecting" BOOLEAN NOT NULL DEFAULT false,
    "syncing" BOOLEAN NOT NULL DEFAULT false,
    "audienceCount" INTEGER,
    "audienceTz" TEXT NOT NULL DEFAULT 'America/New_York',
    "profileUrl" TEXT,
    "accessTokenEnc" TEXT,
    "refreshTokenEnc" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "providerMeta" JSONB NOT NULL DEFAULT '{}',
    "lastSyncedAt" TIMESTAMP(3),
    "disconnectedAt" TIMESTAMP(3),
    "disconnectedById" TEXT,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_groups" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "platforms" "Platform"[],
    "position" INTEGER NOT NULL,

    CONSTRAINT "account_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_group_members" (
    "groupId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "account_group_members_pkey" PRIMARY KEY ("groupId","accountId")
);

-- CreateTable
CREATE TABLE "posts" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "tone" "ThumbnailTone" NOT NULL,
    "timezone" TEXT NOT NULL,
    "sharedCaption" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalStatus" "ApprovalStatus",
    "idempotencyKey" TEXT,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_media" (
    "postId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "driveFileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "durationSec" INTEGER,
    "durationLabel" TEXT NOT NULL,
    "sizeMb" DOUBLE PRECISION NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "format" TEXT NOT NULL,

    CONSTRAINT "post_media_pkey" PRIMARY KEY ("postId","position")
);

-- CreateTable
CREATE TABLE "publish_targets" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "position" INTEGER NOT NULL,
    "status" "PublishStatus" NOT NULL,
    "scheduledAt" TIMESTAMP(3),
    "scheduleVersion" INTEGER NOT NULL DEFAULT 0,
    "armSeq" INTEGER NOT NULL DEFAULT 0,
    "publishedAt" TIMESTAMP(3),
    "progress" INTEGER,
    "bytesTransferred" BIGINT,
    "retried" BOOLEAN NOT NULL DEFAULT false,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "cancelledFrom" "PublishStatus",
    "error" JSONB,
    "pausedReason" "PauseReason",
    "settings" JSONB NOT NULL DEFAULT '{}',
    "caption" TEXT,
    "externalPostId" TEXT,
    "externalUrl" TEXT,
    "committedAt" TIMESTAMP(3),
    "providerState" JSONB NOT NULL DEFAULT '{}',
    "queueJobId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publish_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "target_events" (
    "id" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "type" "TargetEventType" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "actorId" TEXT,
    "meta" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "target_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_drafts" (
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "post_drafts_pkey" PRIMARY KEY ("userId","workspaceId")
);

-- CreateTable
CREATE TABLE "metric_daily" (
    "accountId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "views" DOUBLE PRECISION NOT NULL,
    "engagements" DOUBLE PRECISION NOT NULL,
    "published" DOUBLE PRECISION NOT NULL,
    "failed" DOUBLE PRECISION NOT NULL,
    "likes" DOUBLE PRECISION,
    "comments" DOUBLE PRECISION,
    "shares" DOUBLE PRECISION,
    "saves" DOUBLE PRECISION,
    "reach" DOUBLE PRECISION,

    CONSTRAINT "metric_daily_pkey" PRIMARY KEY ("accountId","date")
);

-- CreateTable
CREATE TABLE "workspace_rate_daily" (
    "workspaceId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "workspace_rate_daily_pkey" PRIMARY KEY ("workspaceId","date")
);

-- CreateTable
CREATE TABLE "account_baselines" (
    "accountId" TEXT NOT NULL,
    "periodEnd" DATE NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "periodDays" INTEGER NOT NULL,
    "views" DOUBLE PRECISION NOT NULL,
    "reach" DOUBLE PRECISION,
    "likes" DOUBLE PRECISION NOT NULL,
    "comments" DOUBLE PRECISION NOT NULL,
    "shares" DOUBLE PRECISION NOT NULL,
    "saves" DOUBLE PRECISION,
    "engRate" DOUBLE PRECISION NOT NULL,
    "posts" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "account_baselines_pkey" PRIMARY KEY ("accountId","periodEnd")
);

-- CreateTable
CREATE TABLE "analytics_calibration" (
    "workspaceId" TEXT NOT NULL,
    "views" DOUBLE PRECISION NOT NULL,
    "reach" DOUBLE PRECISION NOT NULL,
    "likes" DOUBLE PRECISION NOT NULL,
    "comments" DOUBLE PRECISION NOT NULL,
    "shares" DOUBLE PRECISION NOT NULL,
    "engagement" DOUBLE PRECISION NOT NULL,
    "engRatePt" DOUBLE PRECISION NOT NULL,
    "engRate" DOUBLE PRECISION NOT NULL,
    "prevPosts" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "analytics_calibration_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "content_insights" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "platform" "Platform",
    "externalPostId" TEXT,
    "postId" TEXT,
    "title" TEXT NOT NULL,
    "tone" "ThumbnailTone" NOT NULL,
    "publishedOn" DATE NOT NULL,
    "views" INTEGER NOT NULL,
    "engRate" DOUBLE PRECISION NOT NULL,
    "likes" INTEGER NOT NULL,
    "comments" INTEGER NOT NULL,
    "shares" INTEGER,

    CONSTRAINT "content_insights_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_insight_targets" (
    "contentId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "platform" "Platform" NOT NULL,
    "accountId" TEXT NOT NULL,
    "weight" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "content_insight_targets_pkey" PRIMARY KEY ("contentId","position")
);

-- CreateTable
CREATE TABLE "provider_sync_states" (
    "workspaceId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "status" "SyncState" NOT NULL,
    "lastSyncAt" TIMESTAMP(3) NOT NULL,
    "code" INTEGER,

    CONSTRAINT "provider_sync_states_pkey" PRIMARY KEY ("workspaceId","platform")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "eventId" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_status" (
    "platform" "Platform" NOT NULL,
    "health" "HealthState" NOT NULL,
    "label" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_status_pkey" PRIMARY KEY ("platform")
);

-- CreateTable
CREATE TABLE "best_time_slots" (
    "workspaceId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "minutes" INTEGER NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "best_time_slots_pkey" PRIMARY KEY ("workspaceId","position")
);

-- CreateIndex
CREATE UNIQUE INDEX "workspaces_slug_key" ON "workspaces"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_googleSub_key" ON "users"("googleSub");

-- CreateIndex
CREATE INDEX "memberships_workspaceId_removedAt_idx" ON "memberships"("workspaceId", "removedAt");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_workspaceId_userId_key" ON "memberships"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "invites_tokenHash_key" ON "invites"("tokenHash");

-- CreateIndex
CREATE INDEX "invites_workspaceId_idx" ON "invites"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "invites_pending_email" ON "invites"("workspaceId", "email") WHERE ("acceptedAt" IS NULL AND "revokedAt" IS NULL);

-- CreateIndex
CREATE INDEX "auth_sessions_userId_idx" ON "auth_sessions"("userId");

-- CreateIndex
CREATE INDEX "auth_sessions_expiresAt_idx" ON "auth_sessions"("expiresAt");

-- CreateIndex
CREATE INDEX "oauth_states_expiresAt_idx" ON "oauth_states"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "drive_connections_workspaceId_key" ON "drive_connections"("workspaceId");

-- CreateIndex
CREATE INDEX "drive_folders_connectionId_parentDriveId_idx" ON "drive_folders"("connectionId", "parentDriveId");

-- CreateIndex
CREATE UNIQUE INDEX "drive_folders_connectionId_driveId_key" ON "drive_folders"("connectionId", "driveId");

-- CreateIndex
CREATE INDEX "drive_files_connectionId_parentDriveId_idx" ON "drive_files"("connectionId", "parentDriveId");

-- CreateIndex
CREATE INDEX "drive_files_connectionId_modifiedAt_idx" ON "drive_files"("connectionId", "modifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "drive_files_connectionId_driveId_key" ON "drive_files"("connectionId", "driveId");

-- CreateIndex
CREATE INDEX "social_accounts_workspaceId_status_idx" ON "social_accounts"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_active_external_key" ON "social_accounts"("workspaceId", "platform", "externalId") WHERE ("deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_workspaceId_position_key" ON "social_accounts"("workspaceId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "account_groups_workspaceId_key_key" ON "account_groups"("workspaceId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "posts_seq_key" ON "posts"("seq");

-- CreateIndex
CREATE INDEX "posts_workspaceId_deletedAt_idx" ON "posts"("workspaceId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "posts_workspaceId_idempotencyKey_key" ON "posts"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "publish_targets_workspaceId_status_idx" ON "publish_targets"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "publish_targets_workspaceId_scheduledAt_idx" ON "publish_targets"("workspaceId", "scheduledAt");

-- CreateIndex
CREATE INDEX "publish_targets_postId_position_idx" ON "publish_targets"("postId", "position");

-- CreateIndex
CREATE INDEX "publish_targets_accountId_status_idx" ON "publish_targets"("accountId", "status");

-- CreateIndex
CREATE INDEX "publish_targets_due" ON "publish_targets"("scheduledAt") WHERE (status = 'scheduled' AND "pausedReason" IS NULL);

-- CreateIndex
CREATE INDEX "target_events_targetId_at_idx" ON "target_events"("targetId", "at");

-- CreateIndex
CREATE INDEX "metric_daily_workspaceId_date_idx" ON "metric_daily"("workspaceId", "date");

-- CreateIndex
CREATE INDEX "content_insights_workspaceId_publishedOn_idx" ON "content_insights"("workspaceId", "publishedOn");

-- CreateIndex
CREATE UNIQUE INDEX "content_insights_workspaceId_platform_externalPostId_key" ON "content_insights"("workspaceId", "platform", "externalPostId");

-- CreateIndex
CREATE INDEX "notifications_workspaceId_createdAt_idx" ON "notifications"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drive_connections" ADD CONSTRAINT "drive_connections_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "drive_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drive_files" ADD CONSTRAINT "drive_files_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "drive_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_disconnectedById_fkey" FOREIGN KEY ("disconnectedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_groups" ADD CONSTRAINT "account_groups_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_group_members" ADD CONSTRAINT "account_group_members_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "account_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_group_members" ADD CONSTRAINT "account_group_members_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_targets" ADD CONSTRAINT "publish_targets_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_targets" ADD CONSTRAINT "publish_targets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_targets" ADD CONSTRAINT "publish_targets_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "target_events" ADD CONSTRAINT "target_events_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "publish_targets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "target_events" ADD CONSTRAINT "target_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_drafts" ADD CONSTRAINT "post_drafts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_drafts" ADD CONSTRAINT "post_drafts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "metric_daily" ADD CONSTRAINT "metric_daily_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "metric_daily" ADD CONSTRAINT "metric_daily_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_rate_daily" ADD CONSTRAINT "workspace_rate_daily_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_baselines" ADD CONSTRAINT "account_baselines_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_baselines" ADD CONSTRAINT "account_baselines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_calibration" ADD CONSTRAINT "analytics_calibration_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_insights" ADD CONSTRAINT "content_insights_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_insights" ADD CONSTRAINT "content_insights_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_insight_targets" ADD CONSTRAINT "content_insight_targets_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "content_insights"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_insight_targets" ADD CONSTRAINT "content_insight_targets_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_states" ADD CONSTRAINT "provider_sync_states_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "best_time_slots" ADD CONSTRAINT "best_time_slots_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenancy invariant (not modelled by Prisma, so `migrate dev` never touches it): a publish target belongs to the same
-- workspace as its post and its social account. Writes that break it fail with SQLSTATE 23514 (check_violation).
CREATE FUNCTION "publish_targets_same_workspace"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."postId" AND p."workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'publish_targets %: workspaceId % differs from its post %', NEW."id", NEW."workspaceId", NEW."postId" USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "social_accounts" a WHERE a."id" = NEW."accountId" AND a."workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'publish_targets %: account % is not in workspace %', NEW."id", NEW."accountId", NEW."workspaceId" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "publish_targets_same_workspace"
  BEFORE INSERT OR UPDATE OF "workspaceId", "postId", "accountId" ON "publish_targets"
  FOR EACH ROW EXECUTE FUNCTION "publish_targets_same_workspace"();
