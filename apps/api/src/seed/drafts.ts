import type { Prisma, PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'

/** The saved Create Post draft shown by the Figma flow on first run. */
const SEED_DRAFT = {
  mediaIds: ['f_autumn'],
  targetIds: ['acc_ig_studio', 'acc_tt_studio', 'acc_yt_studio', 'acc_fb_studio'],
  caption: '5 knitwear looks for the first cold week 🍂 Which one are you wearing? #fallfashion #lookbook',
  settings: {
    acc_tt_studio: {
      platform: 'tiktok', caption: '5 knitwear looks for the first cold week 🍂 Which one are you wearing? Shot in our studio with Lena — full lookbook on the site. #fallfashion #lookbook #slowfashion',
      coverFrame: 1, whoCanView: 'everyone', allowComments: true, allowDuet: true, allowStitch: false, brandedContent: false,
    },
    acc_ig_studio: { platform: 'instagram', caption: null, coverFrame: 1, publishAs: 'reel', shareToFeed: true, allowComments: true, hideLikes: false },
    acc_yt_studio: {
      platform: 'youtube', publishAs: 'short', title: 'Autumn lookbook — 5 knitwear looks for fall',
      description: 'Five knitwear looks for the first cold week, styled by Lena in our studio. Shop the lookbook: northwind.studio/fall\n\n#Shorts #fallfashion',
      thumbnailId: null, visibility: 'public', category: 'Howto & Style', playlist: 'fall-2025', tags: ['knitwear', 'fall fashion', 'lookbook', 'northwind'], madeForKids: false,
    },
    acc_fb_studio: {
      platform: 'facebook', publishAs: 'reel', caption: 'Five knitwear looks for the first cold week, styled by Lena in our studio. Shop the lookbook: northwind.studio/fall #fallfashion',
      allowComments: true, allowEmbedding: true,
    },
  },
  schedule: null,
  visited: ['acc_tt_studio', 'acc_ig_studio'],
} as const

/** Called after canonical accounts, Drive and posts are seeded. */
export async function seedDrafts(prisma: PrismaClient, ctx: SeedContext): Promise<void> {
  await prisma.postDraft.upsert({
    where: { userId_workspaceId: { userId: 'usr_maya', workspaceId: 'ws_northwind' } },
    create: { userId: 'usr_maya', workspaceId: 'ws_northwind', data: SEED_DRAFT as unknown as Prisma.InputJsonValue, updatedAt: ctx.now },
    update: { data: SEED_DRAFT as unknown as Prisma.InputJsonValue, updatedAt: ctx.now },
  })
}
