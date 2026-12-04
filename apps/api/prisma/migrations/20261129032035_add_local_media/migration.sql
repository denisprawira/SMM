-- CreateTable
CREATE TABLE "local_media" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "uploadedById" TEXT,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "tone" "ThumbnailTone" NOT NULL,
    "durationSec" INTEGER,
    "sizeBytes" BIGINT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "format" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "thumbnailKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "local_media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "local_media_workspaceId_createdAt_idx" ON "local_media"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "local_media" ADD CONSTRAINT "local_media_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
