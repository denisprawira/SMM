import type { PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'

/**
 * DESIGN §9.2. Nothing to add: the foundation's `seed/canonical.ts` already seeds every accounts row the screens
 * need (REVIEW F9) — the 9 accounts at positions 0–8 with status, audience, audience zones, sync / token times,
 * encrypted sandbox tokens, `sbx_<id>` external ids, profile URLs, sandbox flags (acc_fb_studio permissionRevoked;
 * acc_fb_outlet + acc_ig_shop tokenRefreshFails), acc_yt_archive disconnected by Maya on Nov 2, and acc_tt_lena's
 * pending `account_connect` state (never expires, no completion job → the card stays pending until cancelled).
 * Kept as the accounts package's seed step so later additions have a home; it must never re-insert those rows.
 */
export async function seedAccounts(_prisma: PrismaClient, _ctx: SeedContext): Promise<void> {}
