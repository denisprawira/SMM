import { accountLabel, formatMonthDayIn, isPlatform, PLATFORMS, type Platform, type ProviderMode } from '@smm/shared'
import {
  OAUTH_POLL_MS,
  OAUTH_POPUP_MESSAGE_TYPE,
  type AccountGroup,
  type AccountGroupBody,
  type AccountType,
  type ConnectAccountResult,
  type OAuthEndReason,
  type ReconnectResult,
  type SocialAccount,
} from '@smm/shared/accounts'
import { queryOptions, useMutation, useQueryClient, type MutateOptions } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useSession } from '@/features/session/api'
import { apiRequest, isApiError } from '@/lib/api'
import { appNowDate, workspaceTimeZone } from '@/lib/clock'
import { PLATFORM_LABEL } from '@/lib/types'

/* ── Types ─────────────────────────────────────────────────────────── */

/** Figma 05 group order (tiktok, instagram, facebook, youtube). */
export { accountLabel, isPlatform, PLATFORMS }
export type { AccountGroup, AccountType, SocialAccount }

/** `/accounts` — `tab` is the platform filter. */
export type AccountsSearch = { tab?: Platform }
/** `/accounts/connect` — `platform` is the option selected in the Connect modal. */
export type ConnectSearch = { platform?: Platform }

/** "@northwind.shop and Northwind Outlet", "a, b and c". */
export function joinLabels(labels: string[]) {
  if (labels.length <= 1) return labels[0] ?? ''
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
}

/* ── Account groups ────────────────────────────────────────────────── */

/** Cross-platform account sets (Create post one-click select; also the Analytics / Overview account filter). */
export const accountGroupsQueryOptions = queryOptions({
  queryKey: ['account-groups'],
  queryFn: () => apiRequest<AccountGroup[]>('/api/account-groups'),
})

function useInvalidateGroups() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: accountGroupsQueryOptions.queryKey }),
      queryClient.invalidateQueries({ queryKey: ['analytics'] }),
      queryClient.invalidateQueries({ queryKey: ['overview'] }),
    ])
}

/** Creates a group, or updates it when `id` is given. */
export function useSaveAccountGroup() {
  const invalidate = useInvalidateGroups()
  return useMutation({
    mutationFn: ({ id, ...body }: AccountGroupBody & { id?: string }) =>
      id
        ? apiRequest<AccountGroup>(`/api/account-groups/${encodeURIComponent(id)}`, { method: 'PUT', json: body })
        : apiRequest<AccountGroup>('/api/account-groups', { method: 'POST', json: body }),
    onSuccess: (group, vars) => toast.success(vars.id ? 'Group saved' : 'Group created', { description: group.name }),
    onError: (err) => toast.error('Couldn’t save the group', { description: isApiError(err) ? err.message : 'Please try again.' }),
    onSettled: invalidate,
  })
}

export function useDeleteAccountGroup() {
  const invalidate = useInvalidateGroups()
  return useMutation({
    mutationFn: (group: AccountGroup) => apiRequest<void>(`/api/account-groups/${encodeURIComponent(group.id)}`, { method: 'DELETE' }),
    onSuccess: (_r, group) => toast.success('Group deleted', { description: `${group.name} — the accounts stay connected.` }),
    onError: () => toast.error('Couldn’t delete the group', { description: 'Please try again.' }),
    onSettled: invalidate,
  })
}

/** "Nov 21" — today on the server clock, in the workspace zone (what the server writes after a disconnect). */
const today = () => formatMonthDayIn(appNowDate(), workspaceTimeZone())

/* ── Queries ───────────────────────────────────────────────────────── */

export const accountsQueryOptions = queryOptions({
  queryKey: ['accounts'],
  queryFn: () => apiRequest<SocialAccount[]>('/api/accounts'),
})

const KEY = accountsQueryOptions.queryKey

/** Screens that show account counts, labels or paused posts (DESIGN §10.3). */
const RELATED_KEYS = [['session'], ['overview'], ['settings', 'integrations'], ['create-post', 'accounts'], ['calendar'], ['monitoring']] as const

/** Shared optimistic plumbing: cancel in-flight reads, snapshot, apply `update`, roll back on error. */
function useOptimisticAccounts() {
  const queryClient = useQueryClient()
  return {
    queryClient,
    async apply(update: (accounts: SocialAccount[]) => SocialAccount[]) {
      await queryClient.cancelQueries({ queryKey: KEY })
      const snapshot = queryClient.getQueryData(KEY)
      queryClient.setQueryData(KEY, (old) => (old ? update(old) : old))
      return { snapshot }
    },
    set(update: (accounts: SocialAccount[]) => SocialAccount[]) {
      queryClient.setQueryData(KEY, (old) => (old ? update(old) : old))
    },
    rollback(ctx: { snapshot?: SocialAccount[] } | undefined) {
      if (ctx?.snapshot) queryClient.setQueryData(KEY, ctx.snapshot)
    },
    /** Refetch the accounts and, unless `accountsOnly`, everything that shows them. */
    invalidate: ({ accountsOnly = false }: { accountsOnly?: boolean } = {}) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: KEY }),
        ...(accountsOnly ? [['create-post', 'accounts'] as const] : RELATED_KEYS).map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ]),
  }
}

const patchList = (ids: string[], patch: (a: SocialAccount) => Partial<SocialAccount>) => (list: SocialAccount[]) =>
  list.map((a) => (ids.includes(a.id) ? { ...a, ...patch(a) } : a))

/** Replace cached rows with the server's DTOs (same ids). */
const replaceIn = (fresh: SocialAccount[]) => (list: SocialAccount[]) => list.map((a) => fresh.find((f) => f.id === a.id) ?? a)

const somethingWentWrong = () => toast.error('Something went wrong', { description: 'Please try again.', duration: Infinity })

/* ── OAuth consent window (DESIGN §6.5) ─────────────────────────────── */

const POPUP_NAME = 'relay-oauth'
const POPUP_FEATURES = 'popup=yes,width=520,height=680'
/** OAuth states live 10 minutes; past that the server ends the flow as `expired`. */
const CONSENT_TIMEOUT_MS = 10 * 60_000
/** Polls in a row that find the consent window closed by the user before we give up on it. */
const CLOSED_POLLS = 2

/**
 * The consent popup must be opened inside the click handler (Safari, Chrome transient activation — REVIEW W2-2):
 * open a blank window now and point it at the platform once the authorize URL arrives. The sandbox has no consent
 * screen (the server completes the flow by itself), so no window there. Exported for Overview / Create post, which
 * call it in their click handlers before `runReconnect`.
 */
export function openConsentWindow(providerMode: ProviderMode): Window | null {
  return providerMode === 'live' ? window.open('about:blank', POPUP_NAME, POPUP_FEATURES) : null
}

/** Navigate the pre-opened window to `url` (or open one now); `null` when the browser blocked it. */
function showConsent(win: Window | null, url: string): Window | null {
  if (win && !win.closed) {
    win.location.href = url
    return win
  }
  return window.open(url, POPUP_NAME, POPUP_FEATURES)
}

/** The popup could not open at all: continue in this tab (the callback page then lands on /accounts). */
function redirectToConsent(url: string): Promise<never> {
  window.location.assign(url)
  return new Promise<never>(() => {})
}

/** `relay:oauth` messages from the callback page short-circuit the poll interval. */
function consentChannel() {
  let wake: (() => void) | null = null
  const onMessage = (e: MessageEvent) => {
    const data = e.data as { type?: unknown } | null
    if (e.origin === window.location.origin && data?.type === OAUTH_POPUP_MESSAGE_TYPE) wake?.()
  }
  window.addEventListener('message', onMessage)
  return {
    /** Wait one poll interval, or less when the popup reports back. */
    tick: () =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          wake = null
          resolve()
        }
        const timer = setTimeout(done, OAUTH_POLL_MS)
        wake = done
      }),
    close: () => window.removeEventListener('message', onMessage),
  }
}

type Channel = ReturnType<typeof consentChannel>

const closeWindow = (win: Window | null) => {
  if (win && !win.closed) win.close()
}

/* ── Connect ───────────────────────────────────────────────────────── */

/** The pending connection ended without connecting because it was cancelled (Cancel, or the consent window closed). */
export class ConnectionCancelledError extends Error {
  /** `true` when the user closed the consent window (nobody has told them yet). */
  readonly byWindow: boolean
  readonly account?: SocialAccount
  constructor(byWindow = false, account?: SocialAccount) {
    super('The connection was cancelled')
    this.name = 'ConnectionCancelledError'
    this.byWindow = byWindow
    this.account = account
  }
}

/** The platform did not approve, or the flow failed (`reason` from the server: denied, already_connected, expired…). */
export class ConnectionFailedError extends Error {
  readonly reason: OAuthEndReason | null
  constructor(reason: OAuthEndReason | null) {
    super(`The connection failed${reason ? ` (${reason})` : ''}`)
    this.name = 'ConnectionFailedError'
    this.reason = reason
  }
}

const endReason = (e: unknown) => ((e as { details?: { reason?: OAuthEndReason } }).details?.reason ?? null) as OAuthEndReason | null

/** Client-chosen id of a new connection (the server keeps it unless it is taken). */
export function newConnectionId() {
  return `acc_${Date.now().toString(36)}`
}

/** Requested id → id the server gave the pending row, when it had to pick another one. */
const connectionAliases = new Map<string, string>()
/** The id of the pending row created for a `newConnectionId()`. */
export const resolveConnectionId = (requestedId: string) => connectionAliases.get(requestedId) ?? requestedId

/** Live placeholder until the platform reports the identity (the server answers with the real pending card). */
const PLACEHOLDER_TYPE: Record<Platform, AccountType> = { tiktok: 'Creator', instagram: 'Business', facebook: 'Page', youtube: 'Channel' }

function pendingAccount(platform: Platform, id: string): SocialAccount {
  return {
    id,
    platform,
    name: `${PLATFORM_LABEL[platform]} account`,
    handle: '',
    initials: '··',
    status: 'connecting',
    accountType: PLACEHOLDER_TYPE[platform],
    lastSync: `Waiting for ${PLATFORM_LABEL[platform]} approval…`,
    lastSyncWarning: false,
    audience: '—',
    reconnecting: false,
    syncing: false,
    audienceTz: workspaceTimeZone(),
    profileUrl: null,
    hasTargets: false,
  }
}

const cancelOnServer = (id: string) => apiRequest<SocialAccount>(`/api/accounts/connections/${encodeURIComponent(id)}`, { method: 'DELETE' })

/** Poll `GET /api/accounts/:id` until the pending connection resolves (DESIGN §6.5). */
async function waitForConnection(account: SocialAccount, win: Window | null, channel: Channel): Promise<SocialAccount> {
  const deadline = Date.now() + CONSENT_TIMEOUT_MS
  let closedPolls = 0
  for (;;) {
    try {
      const current = await apiRequest<SocialAccount>(`/api/accounts/${encodeURIComponent(account.id)}`)
      if (current.status !== 'connecting') return current
    } catch (e) {
      if (!isApiError(e, 404)) throw e
      const reason = endReason(e)
      if (reason === 'cancelled') throw new ConnectionCancelledError()
      throw new ConnectionFailedError(reason)
    }
    if (win?.closed && ++closedPolls >= CLOSED_POLLS) {
      // The user closed the consent window without finishing: stop the flow so the pending card goes away.
      await cancelOnServer(account.id).catch(() => undefined)
      throw new ConnectionCancelledError(true, account)
    }
    if (Date.now() > deadline) throw new ConnectionFailedError('expired')
    await channel.tick()
  }
}

type ConnectVariables = { platform: Platform; id: string; popup: Window | null }

/**
 * Starts an OAuth connection. Optimistically adds a "Connecting" card (the server's pending row replaces it), opens
 * the platform's consent screen (live), then waits until the platform approves — or the user cancels.
 */
export function useConnectAccount() {
  const o = useOptimisticAccounts()
  const { providerMode } = useSession()
  const mutation = useMutation({
    mutationFn: async ({ platform, id, popup }: ConnectVariables) => {
      const channel = consentChannel()
      let win: Window | null = popup
      try {
        const { account, authorizeUrl } = await apiRequest<ConnectAccountResult>('/api/accounts/connections', { method: 'POST', json: { platform, id } })
        if (account.id !== id) connectionAliases.set(id, account.id)
        // The backend records the pending connection right away, so refetches keep the card.
        o.set((list) => [...list.filter((a) => a.id !== id && a.id !== account.id), account])
        if (authorizeUrl) {
          win = showConsent(win, authorizeUrl)
          if (!win) return await redirectToConsent(authorizeUrl)
        } else {
          closeWindow(win)
          win = null
        }
        return await waitForConnection(account, win, channel)
      } catch (e) {
        closeWindow(win)
        throw e
      } finally {
        channel.close()
      }
    },
    onMutate: ({ platform, id }) => o.apply((list) => (list.some((a) => a.id === id) ? list : [...list, pendingAccount(platform, id)])),
    onError: (err, _vars, ctx) => {
      if (err instanceof ConnectionCancelledError) {
        if (!err.byWindow) return
        o.rollback(ctx)
        if (err.account) toast.info('Connection cancelled', { description: `${PLATFORM_LABEL[err.account.platform]} sign-in for ${accountLabel(err.account)} was cancelled.` })
        return
      }
      o.rollback(ctx)
      toast.error('Couldn’t connect the account', { description: 'The platform didn’t approve access. Please try again.', duration: Infinity })
    },
    onSuccess: (account) => {
      o.set((list) => list.map((a) => (a.id === account.id ? account : a)))
      toast.success(`${PLATFORM_LABEL[account.platform]} account connected`, { description: `${accountLabel(account)} is ready to publish.` })
    },
    onSettled: () => o.invalidate(),
  })
  const mutate = (variables: Omit<ConnectVariables, 'popup'>, options?: MutateOptions<SocialAccount, Error, ConnectVariables, { snapshot?: SocialAccount[] }>) =>
    mutation.mutate({ ...variables, popup: openConsentWindow(providerMode) }, options)
  return { ...mutation, mutate }
}

/** Cancel a connection that is still waiting for the platform (Figma: "Cancel" on a Connecting card). */
export function useCancelConnection() {
  const o = useOptimisticAccounts()
  return useMutation({
    mutationFn: async (account: SocialAccount) => {
      try {
        await cancelOnServer(account.id)
      } catch (e) {
        // Cancel pressed before the server recorded the connection (no end reason yet): try once more shortly.
        if (!isApiError(e, 404) || endReason(e)) throw e
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await cancelOnServer(resolveConnectionId(account.id))
      }
      return account
    },
    onMutate: (account) => o.apply((list) => list.filter((a) => a.id !== account.id)),
    onError: (_err, _account, ctx) => {
      o.rollback(ctx)
      somethingWentWrong()
    },
    onSuccess: (account) => toast.info('Connection cancelled', { description: `${PLATFORM_LABEL[account.platform]} sign-in for ${accountLabel(account)} was cancelled.` }),
    onSettled: () => o.invalidate(),
  })
}

/* ── Reconnect ─────────────────────────────────────────────────────── */

/** A reconnect ended without re-authorizing every account (the server restored their previous status). */
export class ReconnectFailedError extends Error {
  readonly accounts: SocialAccount[]
  /** Every failure was the user closing the consent window. */
  readonly cancelled: boolean
  constructor(accounts: SocialAccount[]) {
    super('Reconnect failed')
    this.name = 'ReconnectFailedError'
    this.accounts = accounts
    this.cancelled = accounts.length > 0 && accounts.every((a) => a.reconnectError === 'cancelled')
  }
}

/** Poll `GET /api/accounts` until none of `ids` is reconnecting; `null` once the consent window was closed early. */
async function waitForReconnect(ids: string[], win: Window | null, channel: Channel): Promise<SocialAccount[] | null> {
  const deadline = Date.now() + CONSENT_TIMEOUT_MS
  let closedPolls = 0
  for (;;) {
    const list = await apiRequest<SocialAccount[]>('/api/accounts')
    const mine = ids.flatMap((id) => list.filter((a) => a.id === id))
    if (mine.every((a) => !a.reconnecting)) return mine
    if (win?.closed && ++closedPolls >= CLOSED_POLLS) return null
    if (Date.now() > deadline) throw new ReconnectFailedError(mine)
    await channel.tick()
  }
}

/**
 * Re-run OAuth for `accountIds` (DESIGN §5.3 Reconnect): the accounts go `connecting` (reconnecting) right away, then
 * one consent per platform login (Meta re-authorizes Instagram + Facebook together) runs in the same window, one
 * after another. Resolves with the reconnected accounts; rejects with `ReconnectFailedError` when any of them did not
 * come back (the server has restored those). Pass a window opened in the click handler (`openConsentWindow`).
 * Used by the Accounts page, Overview "Reconnect" and Create post.
 */
export async function runReconnect(accountIds: string[], popup: Window | null = null): Promise<SocialAccount[]> {
  const channel = consentChannel()
  let win: Window | null = popup
  try {
    const { authorizeUrls } = await apiRequest<ReconnectResult>('/api/accounts/reconnect', { method: 'POST', json: { accountIds } })
    if (authorizeUrls.length === 0) {
      closeWindow(win)
      win = null
    }
    for (const [i, consent] of authorizeUrls.entries()) {
      win = showConsent(win, consent.url)
      if (!win) return await redirectToConsent(consent.url)
      if ((await waitForReconnect(consent.accountIds, win, channel)) === null) {
        // Closed before finishing: stop this consent and the ones not started (their accounts go back as they were).
        const left = authorizeUrls.slice(i).flatMap((c) => c.accountIds)
        await Promise.all(left.map((id) => cancelOnServer(id).catch(() => undefined)))
        break
      }
    }
    const settled = (await waitForReconnect(accountIds, null, channel)) ?? []
    const failed = settled.filter((a) => a.reconnectError || a.status !== 'connected')
    if (failed.length > 0 || settled.length === 0) throw new ReconnectFailedError(failed)
    return settled
  } catch (e) {
    closeWindow(win)
    throw e
  } finally {
    channel.close()
  }
}

type ReconnectVariables = { accounts: SocialAccount[]; popup: Window | null }

/** Re-runs OAuth for one or more accounts (Reconnect, Reconnect all). Toasts read the accounts as they were. */
export function useReconnectAccounts() {
  const o = useOptimisticAccounts()
  const { providerMode } = useSession()
  const reconnecting = (a: SocialAccount): Partial<SocialAccount> => ({ status: 'connecting', reconnecting: true, lastSync: `Waiting for ${PLATFORM_LABEL[a.platform]} approval…`, lastSyncWarning: false })
  const mutation = useMutation({
    mutationFn: async ({ accounts, popup }: ReconnectVariables) => {
      await runReconnect(
        accounts.map((a) => a.id),
        popup,
      )
      return accounts
    },
    onMutate: ({ accounts }) => o.apply(patchList(accounts.map((a) => a.id), reconnecting)),
    onError: (err, _vars, ctx) => {
      // The server already put the accounts back; closing the consent window is not an error worth a toast.
      o.rollback(ctx)
      if (!(err instanceof ReconnectFailedError && err.cancelled)) somethingWentWrong()
    },
    onSuccess: (accounts) => {
      if (accounts.length === 1) {
        const [a] = accounts
        const wasBroken = a.status === 'reauth' || a.status === 'disconnected'
        toast.success('Account reconnected', { description: wasBroken ? `${accountLabel(a)} is publishing again.` : `${accountLabel(a)} has a fresh access token.` })
      } else {
        toast.success(`${accounts.length} accounts reconnected`, { description: 'Scheduled posts will publish as planned.' })
      }
    },
    onSettled: () => o.invalidate(),
  })
  const mutate = (accounts: SocialAccount[], options?: MutateOptions<SocialAccount[], Error, ReconnectVariables, { snapshot?: SocialAccount[] }>) =>
    mutation.mutate({ accounts, popup: openConsentWindow(providerMode) }, options)
  return { ...mutation, mutate }
}

/* ── Refresh / disconnect / remove ─────────────────────────────────── */

/** Pull fresh profile + audience data for connected accounts (row "Refresh", header "Refresh all"). */
export function useRefreshAccounts() {
  const o = useOptimisticAccounts()
  return useMutation({
    mutationFn: (accounts: SocialAccount[]) => apiRequest<SocialAccount[]>('/api/accounts/refresh', { method: 'POST', json: { accountIds: accounts.map((a) => a.id) } }),
    onMutate: (accounts) => o.apply(patchList(accounts.map((a) => a.id), () => ({ syncing: true, lastSync: 'Syncing…' }))),
    onError: (_err, _accounts, ctx) => {
      o.rollback(ctx)
      somethingWentWrong()
    },
    onSuccess: (synced, _accounts, ctx) => {
      if (synced.length === 0) {
        // Nothing the caller may refresh was still connected.
        o.rollback(ctx)
        somethingWentWrong()
        return
      }
      o.set(replaceIn(synced))
      if (synced.length === 1) toast.success('Account refreshed', { description: `${accountLabel(synced[0])} synced just now.` })
      else toast.success('Accounts refreshed', { description: `${synced.length} connected accounts synced just now.` })
    },
    onSettled: () => o.invalidate({ accountsOnly: true }),
  })
}

export function useDisconnectAccount() {
  const o = useOptimisticAccounts()
  const session = useSession()
  const disconnected = (): Partial<SocialAccount> => ({
    status: 'disconnected',
    reconnecting: false,
    syncing: false,
    lastSync: `Disconnected by ${session.user.firstName} · ${today()}`,
    lastSyncWarning: false,
  })
  return useMutation({
    mutationFn: (account: SocialAccount) => apiRequest<SocialAccount>(`/api/accounts/${encodeURIComponent(account.id)}/disconnect`, { method: 'POST' }),
    onMutate: (account) => o.apply(patchList([account.id], disconnected)),
    onError: (_err, _account, ctx) => {
      o.rollback(ctx)
      somethingWentWrong()
    },
    onSuccess: (fresh, account) => {
      o.set(replaceIn([fresh]))
      toast.success('Account disconnected', { description: `Posts scheduled to ${accountLabel(account)} are paused until you reconnect.` })
    },
    onSettled: () => o.invalidate(),
  })
}

/** Remove a disconnected account from the workspace. */
export function useRemoveAccount() {
  const o = useOptimisticAccounts()
  const session = useSession()
  return useMutation({
    mutationFn: async (account: SocialAccount) => {
      await apiRequest<SocialAccount>(`/api/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE' })
      return account
    },
    onMutate: (account) => o.apply((list) => list.filter((a) => a.id !== account.id)),
    onError: (_err, _account, ctx) => {
      o.rollback(ctx)
      somethingWentWrong()
    },
    onSuccess: (account) => toast.success('Account removed', { description: `${accountLabel(account)} was removed from ${session.workspace.name}.` }),
    onSettled: () => o.invalidate(),
  })
}
