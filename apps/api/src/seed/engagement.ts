import { commentsSupported } from '@smm/shared/engagement'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'
import { SEED_WORKSPACE_ID } from './identity.js'

/**
 * Engagement page sandbox data: comment threads on the seeded content rows of the Instagram, Facebook and YouTube
 * accounts (TikTok has none: its Display API exposes counts only). Deterministic: authors, texts, times and which
 * comments the account already answered derive from the content id, so every reseed is identical. Some threads stay
 * unanswered on purpose (the "Needs reply" filter), and one reply per account was "sent from Relay".
 */

const AUTHORS = [
  ['Ava Thompson', '@avathompson'],
  ['Marcus Lee', '@marcus.lee'],
  ['Priya Nair', '@priyanair'],
  ['Diego Ramos', '@diegoramos'],
  ['Hannah Park', '@hannahpark'],
  ['Tom Becker', '@tbecker'],
  ['Sofia Rossi', '@sofia.rossi'],
  ['Kenji Watanabe', '@kenjiw'],
  ['Amara Okafor', '@amaraokafor'],
  ['Liam O’Brien', '@liamobrien'],
  ['Chloe Martin', '@chloemartin'],
  ['Noah Fischer', '@noahfischer'],
  ['Isabela Costa', '@isabelacosta'],
  ['Ethan Wright', '@ethanwright'],
  ['Maya Hassan', '@mayahassan'],
  ['Lucas Silva', '@lucas.silva'],
] as const

const COMMENTS = [
  'Where can I buy this? The link in bio isn’t working for me.',
  'This is so good 😍 love the colors!',
  'Do you ship to Canada?',
  'What camera did you use for this?',
  'Been waiting for this drop all week 🙌',
  'Is the medium size true to size?',
  'Obsessed with the lighting here.',
  'Can you do a behind-the-scenes video next?',
  'Price please? 🙏',
  'The music choice is perfect.',
  'Is this available in black?',
  'Just ordered one, can’t wait!',
  'How long does delivery usually take?',
  'Saved this for later, the details are amazing.',
  'Will there be a restock soon?',
  'Tutorial please!! How did you make the transition?',
  'Love this brand so much ❤️',
  'Is there a discount code for first orders?',
] as const

const OWNER_REPLIES = [
  'Thank you so much! 💛',
  'Yes, we ship worldwide. Delivery takes 5–7 business days.',
  'Fixed the link, thanks for letting us know!',
  'Restock is coming next Friday, stay tuned!',
  'Glad you like it! More behind-the-scenes coming soon.',
  'Use WELCOME10 for 10% off your first order 🎉',
] as const

const FAN_REPLIES = ['Same question here!', 'Following for the answer 👀', 'Agreed, this is great.'] as const

/** Small deterministic hash (FNV-1a) for picking fixtures. */
function hash(s: string): number {
  let h = 0x811c9dc5
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193)
  return h >>> 0
}
const pick = <T>(list: readonly T[], key: string): T => list[hash(key) % list.length]!

type Row = {
  id: string
  workspaceId: string
  accountId: string
  contentId: string
  platform: 'instagram' | 'facebook' | 'youtube'
  externalId: string
  parentId: string | null
  authorName: string
  authorHandle: string | null
  authorAvatarUrl: null
  authorIsOwner: boolean
  text: string
  likeCount: number
  replyCount: number
  publishedAt: Date
  sentById: string | null
}

export async function seedEngagement(prisma: PrismaClient, ctx: SeedContext): Promise<void> {
  const workspaceId = SEED_WORKSPACE_ID
  const [contents, accounts, sender] = await Promise.all([
    prisma.contentInsight.findMany({ where: { workspaceId }, orderBy: [{ publishedOn: 'desc' }, { id: 'asc' }], include: { targets: true } }),
    prisma.socialAccount.findMany({ where: { workspaceId, deletedAt: null }, select: { id: true, platform: true, name: true, handle: true } }),
    prisma.membership.findFirst({ where: { workspaceId, role: { in: ['owner', 'admin', 'editor'] } }, orderBy: { userId: 'asc' }, select: { userId: true } }),
  ])
  const accountOf = new Map(accounts.map((a) => [a.id, a]))
  const nowMs = ctx.now.getTime()
  const sentFromRelay = new Set<string>()
  const tops: Row[] = []
  const replies: Row[] = []

  for (const c of contents) {
    for (const t of c.targets) {
      const account = accountOf.get(t.accountId)
      if (!account || !commentsSupported(account.platform)) continue
      const platform = account.platform as Row['platform']
      const base = `${c.id}_${t.position}`
      const total = Math.max(1, Math.round(c.comments * t.weight))
      const count = Math.min(total, 3 + (hash(base) % 6))
      const start = c.publishedOn.getTime() + 14 * 3_600_000
      const ownerHandle = platform === 'facebook' ? null : account.handle
      const row = (id: string, name: string, handle: string | null, owner: boolean, text: string, at: number, parentId: string | null, likes: number): Row => ({
        id,
        workspaceId,
        accountId: account.id,
        contentId: c.id,
        platform,
        externalId: `sbx_${id}`,
        parentId,
        authorName: name,
        authorHandle: handle,
        authorAvatarUrl: null,
        authorIsOwner: owner,
        text,
        likeCount: likes,
        replyCount: 0,
        publishedAt: new Date(at),
        sentById: null,
      })

      for (let i = 0; i < count; i++) {
        const key = `${base}_${i}`
        const [authorName, authorHandle] = pick(AUTHORS, `a${key}`)
        const at = Math.min(start + (i + 1) * (40 + (hash(`t${key}`) % 300)) * 60_000, nowMs - (count - i) * 7 * 60_000)
        const id = `cmt_${key}`
        const ownerAnswers = hash(`o${key}`) % 3 !== 0 && i < count - 1
        const fanReply = hash(`f${key}`) % 5 === 0
        const threadReplies: Row[] = []
        if (fanReply) {
          const [n, h] = pick(AUTHORS, `fa${key}`)
          threadReplies.push(row(`${id}_f`, n, platform === 'facebook' ? null : h, false, pick(FAN_REPLIES, `ft${key}`), at + Math.min(25 * 60_000, (nowMs - at) * 0.3), id, 1))
        }
        if (ownerAnswers) {
          const relay = !sentFromRelay.has(account.id) && !!sender
          if (relay) sentFromRelay.add(account.id)
          threadReplies.push({
            ...row(`${id}_o`, account.name, ownerHandle, true, pick(OWNER_REPLIES, `r${key}`), at + Math.min((50 + (hash(`rt${key}`) % 120)) * 60_000, (nowMs - at) * 0.6), id, 2 + (hash(`rl${key}`) % 9)),
            sentById: relay ? sender!.userId : null,
          })
        }
        tops.push({ ...row(id, authorName, platform === 'facebook' ? null : authorHandle, false, pick(COMMENTS, `c${key}`), at, null, hash(`l${key}`) % 48), replyCount: threadReplies.length })
        replies.push(...threadReplies)
      }
    }
  }

  if (tops.length) await prisma.postComment.createMany({ data: tops })
  if (replies.length) await prisma.postComment.createMany({ data: replies })

  const synced = new Date(nowMs - 12 * 60_000)
  const states = accounts.filter((a) => commentsSupported(a.platform))
  if (states.length) {
    await prisma.commentSyncState.createMany({ data: states.map((a) => ({ accountId: a.id, workspaceId, status: 'ok', lastSyncAt: synced, message: null })) })
  }
}
