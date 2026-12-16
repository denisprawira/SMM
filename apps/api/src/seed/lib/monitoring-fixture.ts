/**
 * The canonical publishing dataset (DESIGN §9.4): a verbatim port of `FEATURED`, `SCHEDULED_TITLES`, `PAST_TITLES`,
 * `TONES`, `COMBOS`, `TIMES`, `PEOPLE`, `slug`, `jobId`, `generated()` and `seed()` from the web monitoring mock
 * (`apps/web/src/features/monitoring/api.ts` before the API swap), with account ids and people mapped to the
 * canonical rows. 64 posts · 182 targets: Scheduled 36 · Processing 2 · Published 138 · Failed 3 · Cancelled 2 ·
 * Draft 1. Pure data — `seed/posts.ts` turns it into rows.
 */
import { jobError, type JobError, type Platform, type PublishStatus, type ThumbnailTone } from '@smm/shared'

/** Mock account keys → canonical social account ids. */
export const ACCOUNT_ID = {
  'tt-studio': 'acc_tt_studio',
  'ig-studio': 'acc_ig_studio',
  'fb-studio': 'acc_fb_studio',
  'yt-studio': 'acc_yt_studio',
  'ig-shop': 'acc_ig_shop',
} as const
type MockAccount = keyof typeof ACCOUNT_ID

export const ACCOUNT_PLATFORM: Record<MockAccount, Platform> = {
  'tt-studio': 'tiktok',
  'ig-studio': 'instagram',
  'fb-studio': 'facebook',
  'yt-studio': 'youtube',
  'ig-shop': 'instagram',
}

/** Mock author names → user ids ("Lena Fischer" is the team's Lena Ortiz, §9.8 #7). */
export const PERSON_ID: Record<string, string> = {
  'Maya Rahman': 'usr_maya',
  'Daniel Okafor': 'usr_daniel',
  'Lena Fischer': 'usr_lena',
}

/** Drive files the seed posts reference (by name) when the file is in the Drive index (§9.4). */
export const DRIVE_FILE_ID: Record<string, string> = {
  'autumn_lookbook_reel_v3.mp4': 'f_autumn',
  'spring_drop_teaser_cut2.mp4': 'f_spring',
  'studio_tour_60s.mov': 'f_studio',
  'store_opening_recap.mp4': 'f_store',
  'behind_the_seams_ep4.mp4': 'f_seams',
  'lena_morning_routine.mp4': 'f_lena',
  'holiday_gift_guide_9x16.mp4': 'f_holiday',
}

export type FixtureTarget = {
  id: string
  account: MockAccount
  platform: Platform
  status: PublishStatus
  publishedAfter?: number
  progress?: number
  error?: JobError
}

export type FixturePost = {
  id: string
  title: string
  file: string
  duration: string
  sizeMb: number
  tone: ThumbnailTone
  /** Day of Nov 2025 (New York); null = unscheduled draft. */
  day: number | null
  minutes: number | null
  /** "Nov 18, 4:12 PM" (New York, 2025). */
  createdAt: string
  createdBy: string
  targets: FixtureTarget[]
}

/** The mock's "today": Nov 21, 2025. */
const TODAY = 21

/** Byte-identical to the mock's `ERRORS` (asserted in monitoring-fixture.test.ts). */
export const ERRORS = {
  duration: jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }),
  quota: jobError('ERR_QUOTA_EXCEEDED', 'youtube'),
  permission: jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' }),
}

function formatClock(totalSeconds: number) {
  const h = Math.floor(totalSeconds / 3600) % 24
  const m = Math.floor(totalSeconds / 60) % 60
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

const target = (id: string, account: MockAccount, status: PublishStatus, extra: Partial<FixtureTarget> = {}): FixtureTarget => ({
  id,
  account,
  platform: ACCOUNT_PLATFORM[account],
  status,
  ...extra,
})

/** Page 1 — the rows drawn in Figma (11 Post Monitoring — Desktop). */
const FEATURED = (): FixturePost[] => [
  {
    id: 'post_spring', title: 'Spring drop teaser', file: 'spring_drop_teaser_cut2.mp4', duration: '11:02', sizeMb: 1843, tone: 'berry',
    day: 19, minutes: 9 * 60, createdAt: 'Nov 18, 4:12 PM', createdBy: 'Maya Rahman',
    targets: [
      target('job_3b7e10', 'ig-studio', 'published', { publishedAfter: 1 }),
      target('job_8f21c4', 'tt-studio', 'failed', { error: ERRORS.duration }),
      target('job_5c90d2', 'fb-studio', 'published', { publishedAfter: 2 }),
    ],
  },
  {
    id: 'post_studio', title: 'Studio tour — 60s cut', file: 'studio_tour_60s.mov', duration: '1:00', sizeMb: 248, tone: 'ocean',
    day: 21, minutes: 12 * 60 + 30, createdAt: 'Nov 20, 10:05 AM', createdBy: 'Maya Rahman',
    targets: [
      target('job_2e4a71', 'yt-studio', 'processing', { progress: 64 }),
      target('job_9a1f33', 'fb-studio', 'scheduled'),
      target('job_4d6b08', 'tt-studio', 'scheduled'),
    ],
  },
  {
    id: 'post_store', title: 'Store opening recap', file: 'store_opening_recap.mp4', duration: '2:14', sizeMb: 412, tone: 'sunset',
    day: 12, minutes: 18 * 60, createdAt: 'Nov 11, 3:40 PM', createdBy: 'Daniel Okafor',
    targets: [target('job_6a9e21', 'fb-studio', 'failed', { error: ERRORS.permission }), target('job_1f8c55', 'ig-studio', 'published', { publishedAfter: 1 })],
  },
  {
    id: 'post_seams', title: 'Behind the seams ep. 4', file: 'behind_the_seams_ep4.mp4', duration: '18:40', sizeMb: 2662, tone: 'night',
    day: 18, minutes: 12 * 60 + 30, createdAt: 'Nov 17, 2:20 PM', createdBy: 'Maya Rahman',
    targets: [target('job_7d1049', 'yt-studio', 'failed', { error: ERRORS.quota })],
  },
  {
    id: 'post_morning', title: 'Morning routine with Lena', file: 'lena_morning_routine.mp4', duration: '0:58', sizeMb: 186, tone: 'forest',
    day: 21, minutes: 9 * 60, createdAt: 'Nov 19, 11:30 AM', createdBy: 'Lena Fischer',
    targets: [target('job_0c3d92', 'tt-studio', 'published', { publishedAfter: 1 }), target('job_e81a47', 'ig-studio', 'published', { publishedAfter: 1 })],
  },
  {
    id: 'post_autumn', title: 'Autumn lookbook reel', file: 'autumn_lookbook_reel_v3.mp4', duration: '0:45', sizeMb: 142, tone: 'sunset',
    day: 21, minutes: 16 * 60 + 30, createdAt: 'Nov 20, 9:15 AM', createdBy: 'Maya Rahman',
    targets: [target('job_b4f6e0', 'ig-studio', 'scheduled'), target('job_c7a2d8', 'tt-studio', 'scheduled')],
  },
  {
    id: 'post_holiday', title: 'Holiday gift guide', file: 'holiday_gift_guide_9x16.mp4', duration: '1:20', sizeMb: 268, tone: 'berry',
    day: null, minutes: null, createdAt: 'Nov 20, 5:48 PM', createdBy: 'Daniel Okafor',
    targets: [target('job_d1e9b3', 'ig-studio', 'draft')],
  },
  {
    id: 'post_bf', title: 'Black Friday teaser (old cut)', file: 'bf_teaser_v1.mp4', duration: '0:30', sizeMb: 96, tone: 'slate',
    day: 20, minutes: 10 * 60, createdAt: 'Nov 14, 1:05 PM', createdBy: 'Maya Rahman',
    targets: [target('job_f20b6c', 'ig-studio', 'cancelled'), target('job_a95e17', 'tt-studio', 'cancelled')],
  },
]

const SCHEDULED_TITLES = [
  'Fabric care tips #3', 'Studio tour — full cut', 'Holiday window reveal', 'Gift wrapping hacks', 'Founders’ Q&A part 2', 'Winter capsule preview',
  'Customer stories: Priya', 'Knitwear close-ups', 'Packing orders with Sam', 'Year in review teaser', 'New Year sale countdown',
]
const PAST_TITLES = [
  'Black Friday teaser — final', 'Packaging unboxing', 'New collection — night shoot', 'Q&A with the founders', 'Linen vs. cotton explained', 'Fabric care tips #2',
  'Studio playlist vol. 3', 'Meet the makers: Ana', 'Denim fit guide', 'Behind the seams ep. 3', 'Weekend market recap', 'How we dye our yarn',
  'Pop-up shop day one', 'Styling one coat 3 ways', 'Customer stories: Jonah', 'Sustainable shipping 101', 'Fabric care tips #1', 'Sketch to sample',
  'Autumn lookbook stills', 'Morning routine with Lena (pt. 1)', 'Restock alert: wool scarves', 'Atelier time-lapse', 'Behind the seams ep. 2',
  'Colour of the month: rust', 'Tailoring basics', 'Studio dog cameo', 'Choosing the right zipper', 'Shop floor tour', 'Pattern cutting ASMR',
  'Designer picks: November', 'Repair café recap', 'Behind the seams ep. 1', 'Swatch library tour', 'Cozy knits haul', 'Photo day bloopers',
  'Thread count myths', 'Mending a hem live', 'Mood board walkthrough', 'Fit check: Lena', 'Inside the dye lab', 'Wool sourcing trip',
  'Store opening teaser', 'Sneak peek: holiday drop', 'Thank you, 10K followers', 'Ironing like a pro',
]
const TONES: ThumbnailTone[] = ['sunset', 'ocean', 'forest', 'studio', 'night', 'sand', 'berry', 'slate']
const COMBOS: MockAccount[][] = [
  ['tt-studio', 'ig-studio', 'fb-studio'],
  ['ig-studio', 'yt-studio', 'fb-studio'],
  ['tt-studio', 'ig-shop', 'yt-studio'],
  ['ig-shop', 'tt-studio', 'fb-studio'],
]
const TIMES = [9 * 60, 12 * 60 + 30, 18 * 60, 10 * 60, 16 * 60 + 30, 8 * 60 + 15]
const PEOPLE = ['Maya Rahman', 'Daniel Okafor', 'Lena Fischer']

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’'.]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
const jobId = (n: number) => `job_${(0x10a3f + n * 7919).toString(16).slice(-6).padStart(6, '0')}`

function generated(title: string, i: number, day: number, status: 'scheduled' | 'published', count: number): FixturePost {
  const accounts = (count === 2 ? [['ig-studio', 'tt-studio']] : COMBOS)[i % (count === 2 ? 1 : COMBOS.length)] as MockAccount[]
  return {
    id: `post_${slug(title)}`,
    title,
    file: `${slug(title)}.mp4`,
    duration: `${(i % 3) + 0}:${String((i * 17) % 60).padStart(2, '0')}`,
    sizeMb: 80 + ((i * 53) % 400),
    tone: TONES[i % TONES.length]!,
    day,
    minutes: TIMES[i % TIMES.length]!,
    createdAt: `Nov ${Math.max(1, day - 2)}, ${formatClock(((i * 97) % 600 + 540) * 60)}`,
    createdBy: PEOPLE[i % PEOPLE.length]!,
    targets: accounts.map((account, k) => target(jobId(i * 3 + k), account, status, status === 'published' ? { publishedAfter: k + 1 } : {})),
  }
}

/** The posts in display order (= `seq DESC`): FEATURED, generated scheduled ascending, generated past descending. */
export function monitoringFixture(): FixturePost[] {
  const scheduled = SCHEDULED_TITLES.map((title, i) => generated(title, i, 22 + Math.floor((i * 9) / SCHEDULED_TITLES.length), 'scheduled', i === SCHEDULED_TITLES.length - 1 ? 2 : 3))
  const past = PAST_TITLES.map((title, i) => generated(title, 100 + i, 20 - Math.floor((i * 20) / PAST_TITLES.length), 'published', i === PAST_TITLES.length - 1 ? 2 : 3))
  // The second processing job: a cross-post still uploading to Instagram.
  const live = past[0]!
  live.day = TODAY
  live.minutes = 12 * 60 + 15
  live.targets[1] = { ...live.targets[1]!, status: 'processing', progress: 22, publishedAfter: undefined }
  return [...FEATURED(), ...scheduled, ...past]
}
