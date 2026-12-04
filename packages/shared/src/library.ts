import { z } from 'zod'
import { DriveFileSchema } from './drive.ts'
import { IdSchema } from './primitives.ts'

/**
 * Content Library contracts (DESIGN §5.2 #23b). The Library is the connected Drive's content folder: every video and
 * image in it and its subfolders, newest first (`modifiedAt DESC`, Drive listing order as the tie-break). Search,
 * filters and sorting stay client-side over this list.
 */

export { DriveFileSchema, type DriveFile } from './drive.ts'

/** `GET /api/library/files?folderId=` — defaults to the connection's content folder. */
export const LibraryFilesQuerySchema = z.object({ folderId: IdSchema.optional() })
export type LibraryFilesQuery = z.infer<typeof LibraryFilesQuerySchema>

export const LibraryFilesSchema = z.array(DriveFileSchema)
