import { initialsOf } from '@smm/shared'
import {
  ASSIGNABLE_ROLE_OPTIONS,
  NOTIFICATION_CHANNELS,
  PUBLISHING_DEFAULTS,
  ROLE_LABEL,
  SETTINGS_TIME_ZONES,
  type AssignableRole,
  type IntegrationsData,
  type InviteLink,
  type NotificationChannel,
  type NotificationEvent,
  type NotificationSettings,
  type Profile,
  type PublishingDefaults,
  type ResentInvite,
  type SlackChannel,
  type SlackDestination,
  type TeamMember,
  type WorkspaceSettings,
} from '@smm/shared/settings'
import { queryOptions, useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { toast } from 'sonner'
import { sessionQueryOptions, useSession, type Session } from '@/features/session/api'
import { apiRequest, isApiError } from '@/lib/api'

/* ── Contracts (source of truth: @smm/shared/settings) ─────────────── */

export { DATE_FORMATS, NOTIFICATION_GROUPS, WEEK_STARTS } from '@smm/shared/settings'
export { NOTIFICATION_CHANNELS, PUBLISHING_DEFAULTS, ROLE_LABEL }
export type {
  AssignableRole,
  DateFormat,
  DriveImage,
  IntegrationsData,
  NotificationChannel,
  NotificationEvent,
  NotificationGroup,
  NotificationSettings,
  PlatformHealth,
  PlatformIntegration,
  Profile,
  PublishingDefaults,
  Role,
  SettingsTimeZone as TimeZone,
  SlackChannel,
  TeamMember,
  WeekStart,
  WorkspaceSettings,
} from '@smm/shared/settings'

/** Settings time zone picker (9 zones). */
export const TIME_ZONES = SETTINGS_TIME_ZONES
/** Role legend + invite radio list. */
export const ASSIGNABLE_ROLES = ASSIGNABLE_ROLE_OPTIONS

/* ── Queries ───────────────────────────────────────────────────────── */

const KEYS = {
  workspace: ['settings', 'workspace'],
  team: ['settings', 'team'],
  profile: ['settings', 'profile'],
  notifications: ['settings', 'notifications'],
  slackChannels: ['settings', 'slack-channels'],
  integrations: ['settings', 'integrations'],
} as const satisfies Record<string, QueryKey>
const SESSION_KEY = sessionQueryOptions.queryKey

export const workspaceSettingsQueryOptions = queryOptions({ queryKey: KEYS.workspace, queryFn: () => apiRequest<WorkspaceSettings>('/api/settings/workspace') })
export const teamQueryOptions = queryOptions({ queryKey: KEYS.team, queryFn: () => apiRequest<TeamMember[]>('/api/settings/team') })
export const profileQueryOptions = queryOptions({ queryKey: KEYS.profile, queryFn: () => apiRequest<Profile>('/api/me/profile') })
export const notificationsQueryOptions = queryOptions({ queryKey: KEYS.notifications, queryFn: () => apiRequest<NotificationSettings>('/api/me/notifications') })
export const integrationsQueryOptions = queryOptions({ queryKey: KEYS.integrations, queryFn: () => apiRequest<IntegrationsData>('/api/settings/integrations') })
/** Channels the workspace's Slack exposes (sandbox: the 4 seed channels). */
export const slackChannelsQueryOptions = queryOptions({
  queryKey: KEYS.slackChannels,
  queryFn: () => apiRequest<SlackChannel[]>('/api/settings/notifications/slack/channels'),
  staleTime: 5 * 60_000,
})

/** A fresh invite link (`POST`, because every call rotates the invite's token). */
export const fetchInviteLink = (inviteId: string) => apiRequest<InviteLink>(`/api/settings/team/invites/${encodeURIComponent(inviteId)}/link`, { method: 'POST' }).then((r) => r.url)

/* ── Mutations ─────────────────────────────────────────────────────── */

const SAVE_FAILED = { description: 'Your change wasn’t saved. Please try again.', duration: Infinity }

/** Server refusals that retrying can't fix (role, slug taken, duplicate invite, image not in Drive) say why. */
const saveFailed = (err: unknown) =>
  isApiError(err) && (err.status === 403 || err.status === 409 || err.status === 422) ? { description: err.message, duration: Infinity } : SAVE_FAILED

const teamPath = (id: string) => `/api/settings/team/${encodeURIComponent(id)}`

/**
 * Optimistic mutation over one settings query: `update` is applied to the
 * cache immediately, rolled back on error, and re-synced when settled
 * (together with `invalidate`, the other caches whose figures it changes).
 */
function useOptimisticMutation<TData, TVars, TResult = unknown>({
  queryKey,
  request,
  update,
  onSuccess,
  invalidate,
}: {
  queryKey: QueryKey
  request: (vars: TVars) => Promise<TResult>
  update: (old: TData, vars: TVars) => TData
  onSuccess?: (vars: TVars, result: TResult) => void
  invalidate?: (vars: TVars) => QueryKey[] | 'all'
}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: request,
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey })
      const previous = queryClient.getQueryData<TData>(queryKey)
      if (previous !== undefined) queryClient.setQueryData<TData>(queryKey, update(previous, vars))
      return { previous }
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous !== undefined) queryClient.setQueryData(queryKey, ctx.previous)
      toast.error('Something went wrong', saveFailed(err))
    },
    onSuccess: (data, vars) => onSuccess?.(vars, data),
    onSettled: (_data, _err, vars) => {
      const extra = invalidate?.(vars) ?? []
      if (extra === 'all') return queryClient.invalidateQueries()
      return Promise.all([queryKey, ...extra].map((key) => queryClient.invalidateQueries({ queryKey: key })))
    },
  })
}

/** Keeps the sidebar / breadcrumb (session) in sync with settings changes. */
function usePatchSession() {
  const queryClient = useQueryClient()
  return (patch: (s: Session) => Session) => queryClient.setQueryData<Session>(sessionQueryOptions.queryKey, (old) => (old ? patch(old) : old))
}

export function useUpdateWorkspace() {
  const queryClient = useQueryClient()
  const patchSession = usePatchSession()
  return useOptimisticMutation<WorkspaceSettings, WorkspaceSettings, WorkspaceSettings>({
    queryKey: KEYS.workspace,
    request: (values) => apiRequest<WorkspaceSettings>('/api/settings/workspace', { method: 'PUT', json: values }),
    update: (_old, values) => values,
    onSuccess: (values) => {
      patchSession((s) => ({ ...s, workspace: { ...s.workspace, name: values.name, initial: values.name.trim()[0]?.toUpperCase() ?? s.workspace.initial } }))
      toast.success('Workspace settings saved', { description: 'Teammates see the changes right away.' })
    },
    // A new time zone / week start changes server-formatted dates everywhere: refetch every cache.
    invalidate: (values) => {
      const session = queryClient.getQueryData<Session>(SESSION_KEY)
      return session && (session.workspace.timeZone !== values.timeZone || session.workspace.weekStart !== values.weekStart) ? 'all' : [SESSION_KEY]
    },
  })
}

export function useUpdateProfile() {
  const patchSession = usePatchSession()
  return useOptimisticMutation<Profile, Profile, Profile>({
    queryKey: KEYS.profile,
    request: (values) => apiRequest<Profile>('/api/me/profile', { method: 'PUT', json: values }),
    update: (_old, values) => values,
    onSuccess: (values) => {
      const name = values.fullName.trim()
      patchSession((s) => ({ ...s, user: { ...s.user, name, firstName: name.split(/\s+/)[0] ?? name, initials: initialsOf(name) } }))
      toast.success('Profile saved', { description: 'Your details are up to date.' })
    },
    invalidate: () => [SESSION_KEY, KEYS.team],
  })
}

export function useInviteMember() {
  const queryClient = useQueryClient()
  const invitedBy = useSession().user.firstName
  const toMember = ({ email, role }: { email: string; role: AssignableRole }): TeamMember => ({
    id: `inv_${email}`,
    name: null,
    email,
    initials: email.slice(0, 2).toUpperCase(),
    role,
    access: 'all',
    lastActive: 'Pending',
    invite: { by: invitedBy, on: 'Today' },
  })
  return useOptimisticMutation<TeamMember[], { email: string; role: AssignableRole }, TeamMember>({
    queryKey: KEYS.team,
    request: (vars) => apiRequest<TeamMember>('/api/settings/team/invites', { method: 'POST', json: vars }),
    update: (old, vars) => [...old, toMember(vars)],
    onSuccess: (vars, created) => {
      // Swap the placeholder row for the server's (real invite id) before the refetch lands.
      queryClient.setQueryData<TeamMember[]>(KEYS.team, (old) => old?.map((m) => (m.id === toMember(vars).id ? created : m)))
      toast.success('Invite sent', { description: `${vars.email} will get an email to join the workspace.` })
    },
  })
}

export function useChangeRole() {
  return useOptimisticMutation<TeamMember[], { member: TeamMember; role: AssignableRole }, TeamMember>({
    queryKey: KEYS.team,
    request: ({ member, role }) => apiRequest<TeamMember>(teamPath(member.id), { method: 'PATCH', json: { role } }),
    update: (old, { member, role }) => old.map((m) => (m.id === member.id ? { ...m, role } : m)),
    onSuccess: ({ member, role }) => toast.success('Role updated', { description: `${member.name ?? member.email} is now ${role === 'admin' ? 'an' : 'a'} ${ROLE_LABEL[role]}.` }),
    // Your own role is part of the session.
    invalidate: ({ member }) => (member.you ? [SESSION_KEY] : []),
  })
}

export function useRemoveMember() {
  const patchSession = usePatchSession()
  return useOptimisticMutation<TeamMember[], TeamMember, void>({
    queryKey: KEYS.team,
    request: (member) => apiRequest<void>(teamPath(member.id), { method: 'DELETE' }),
    update: (old, member) => old.filter((m) => m.id !== member.id),
    onSuccess: (member) => {
      if (member.invite) {
        toast.success('Invite revoked', { description: `${member.email} can no longer join with that link.` })
        return
      }
      patchSession((s) => ({ ...s, workspace: { ...s.workspace, members: Math.max(1, s.workspace.members - 1) } }))
      toast.success('Member removed', { description: `${member.name} no longer has access to the workspace.` })
    },
    invalidate: (member) => (member.invite ? [] : [SESSION_KEY]),
  })
}

export function useResendInvite() {
  return useMutation({
    mutationFn: (member: TeamMember) => apiRequest<ResentInvite>(`/api/settings/team/invites/${encodeURIComponent(member.id)}/resend`, { method: 'POST' }),
    onSuccess: (member) => toast.success('Invite resent', { description: `We emailed ${member.email} a fresh link.` }),
    onError: (err) => toast.error('Couldn’t resend the invite', saveFailed(err)),
  })
}

const setChannel = (s: NotificationSettings, id: string, channel: NotificationChannel, on: boolean): NotificationSettings => ({
  ...s,
  events: s.events.map((e) => (e.id === id ? { ...e, channels: { ...e.channels, [channel]: on } } : e)),
})

export function useToggleNotification() {
  return useOptimisticMutation<NotificationSettings, { event: NotificationEvent; channel: NotificationChannel; on: boolean }, NotificationEvent>({
    queryKey: KEYS.notifications,
    request: ({ event, channel, on }) => apiRequest<NotificationEvent>(`/api/me/notifications/events/${encodeURIComponent(event.id)}`, { method: 'PATCH', json: { channel, on } }),
    update: (old, { event, channel, on }) => setChannel(old, event.id, channel, on),
    onSuccess: ({ event, channel, on }) => {
      const label = NOTIFICATION_CHANNELS.find((c) => c.id === channel)?.label ?? channel
      // One toast id, so flipping several switches updates a single toast instead of stacking.
      toast.success('Notification preferences saved', { id: 'notification-prefs', description: `${label} ${on ? 'on' : 'off'} · ${event.title}` })
    },
  })
}

export function useSetSlackChannel() {
  return useOptimisticMutation<NotificationSettings, string, SlackDestination>({
    queryKey: KEYS.notifications,
    request: (channel) => apiRequest<SlackDestination>('/api/settings/notifications/slack', { method: 'PUT', json: { channel } }),
    update: (old, channel) => ({ ...old, slack: { ...old.slack, channel } }),
    onSuccess: (channel) => toast.success('Slack channel updated', { description: `Notifications now post to ${channel}.` }),
  })
}

export function useUpdatePublishingDefault() {
  return useOptimisticMutation<IntegrationsData, { key: keyof PublishingDefaults; on: boolean }, PublishingDefaults>({
    queryKey: KEYS.integrations,
    request: (vars) => apiRequest<PublishingDefaults>('/api/settings/publishing-defaults', { method: 'PATCH', json: vars }),
    update: (old, { key, on }) => ({ ...old, defaults: { ...old.defaults, [key]: on } }),
    onSuccess: ({ key, on }) => {
      const title = PUBLISHING_DEFAULTS.find((d) => d.key === key)?.title ?? key
      toast.success('Publishing defaults saved', { id: 'publishing-defaults', description: `${title} ${on ? 'on' : 'off'} for new posts.` })
    },
    // The session carries `stagger` (create-post's default).
    invalidate: ({ key }) => (key === 'stagger' ? [SESSION_KEY] : []),
  })
}
