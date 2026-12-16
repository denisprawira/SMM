import { z } from 'zod'
import { zonedInstant } from './time.ts'
import { PlatformSchema } from './primitives.ts'
import { TargetSettingsSchema } from './target-settings.ts'

const DriveIdSchema = z.string().min(1).max(200)
const AccountIdSchema = z.string().min(1).max(64)
const IsoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const DraftScheduleSchema = z.object({
  mode: z.enum(['now', 'schedule']),
  date: IsoDaySchema,
  minutes: z.number().int().min(0).max(1439),
  timezone: z.string().min(1).max(128),
  stagger: z.boolean(),
  offsets: z.record(z.string(), z.number().int().min(0).max(1440)),
}).strict()
export type DraftSchedule = z.infer<typeof DraftScheduleSchema>

/** Persisted shape of the Create Post flow. UI-only `showErrors` and `touched` are deliberately excluded. */
export const DraftShapeSchema = z.object({
  mediaIds: z.array(DriveIdSchema).max(10),
  targetIds: z.array(AccountIdSchema).max(50),
  caption: z.string().max(63_206),
  settings: z.record(AccountIdSchema, TargetSettingsSchema),
  schedule: DraftScheduleSchema.nullable(),
  visited: z.array(AccountIdSchema).max(50),
}).strict().superRefine((draft, ctx) => {
  if (new Set(draft.mediaIds).size !== draft.mediaIds.length) ctx.addIssue({ code: 'custom', path: ['mediaIds'], message: 'Media ids must be unique' })
  if (new Set(draft.targetIds).size !== draft.targetIds.length) ctx.addIssue({ code: 'custom', path: ['targetIds'], message: 'Target ids must be unique' })
})
export type DraftShape = z.infer<typeof DraftShapeSchema>

export const CAPTION_LIMIT: Record<z.infer<typeof PlatformSchema>, number> = { tiktok: 2200, instagram: 2200, youtube: 5000, facebook: 63206 }
export const TITLE_LIMIT = 100
export const FACEBOOK_HOOK_LENGTH = 125
export type TargetIssues = { errors: string[]; suggestions: string[] }

/** Shared Create Post target validation (client UI and server publish preflight use the same copy and limits). */
export function targetIssues(draft: Pick<DraftShape, 'caption' | 'settings'>, targetId: string): TargetIssues {
  const settings = draft.settings[targetId]
  const errors: string[] = []
  const suggestions: string[] = []
  if (!settings) return { errors, suggestions }
  const caption = settings.platform === 'youtube' ? (settings.description ?? draft.caption) : (settings.caption ?? draft.caption)
  if (caption.length > CAPTION_LIMIT[settings.platform]) errors.push(`${settings.platform === 'youtube' ? 'Description' : 'Caption'} is over the ${CAPTION_LIMIT[settings.platform].toLocaleString('en-US')}-character limit`)
  if (settings.platform === 'youtube') {
    if (!settings.title.trim()) errors.push('Add a title — YouTube requires one')
    else if (settings.title.length > TITLE_LIMIT) errors.push('Title is over 100 characters')
    if (settings.publishAs === 'video' && !settings.thumbnailId) suggestions.push('Pick a custom thumbnail from your Drive')
  }
  if (settings.platform === 'facebook' && caption.length > FACEBOOK_HOOK_LENGTH) suggestions.push('Feed cuts captions after 3 lines — consider a shorter hook')
  return { errors, suggestions }
}

/** Same schedule error copy used in the flow and final server validation. */
export function scheduleError(schedule: DraftSchedule | null, nowMs: number): string | null {
  if (!schedule) return 'Pick when this should go out'
  if (schedule.mode === 'now') return null
  if (zonedInstant(schedule.date, schedule.minutes, schedule.timezone).getTime() <= nowMs) return 'Pick a time in the future'
  return null
}

/** `GET /api/drafts/current` adds client-only status flags on return. */
export const DraftSchema = DraftShapeSchema.extend({ showErrors: z.boolean(), touched: z.boolean() })
export type Draft = z.infer<typeof DraftSchema>

export const SaveDraftBodySchema = z.object({ draft: DraftShapeSchema }).strict()
export type SaveDraftBody = z.infer<typeof SaveDraftBodySchema>
export const SaveDraftResultSchema = z.object({ ok: z.literal(true), savedAt: z.string().datetime() })

export const CreatePostBodySchema = z.object({ draft: DraftShapeSchema, mode: z.enum(['now', 'schedule']) }).strict()
export type CreatePostBody = z.infer<typeof CreatePostBodySchema>

export const PublishJobSchema = z.object({
  id: z.string(),
  accountId: AccountIdSchema,
  platform: PlatformSchema,
  label: z.string(),
  at: z.string().datetime().nullable(),
  minutes: z.number().int().nullable(),
})
export type PublishJob = z.infer<typeof PublishJobSchema>

export const ScheduleResultSchema = z.object({ title: z.string(), mode: z.enum(['now', 'schedule']), jobs: z.array(PublishJobSchema) })
export type ScheduleResult = z.infer<typeof ScheduleResultSchema>

/** "autumn_lookbook_reel_v3.mp4" → "Autumn lookbook reel". */
export function postTitle(names: string[]) {
  if (!names.length) return 'Untitled post'
  const base = names[0]!.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]v\d+$/i, '').replace(/[_-]+/g, ' ').trim()
  const title = base.charAt(0).toUpperCase() + base.slice(1)
  return names.length > 1 ? `${title} carousel` : title
}
