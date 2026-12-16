import { Injectable } from '@nestjs/common'
import { firstNameOf, initialsOf, type AssignableRole, type Role } from '@smm/shared'
import type { InviteBody, ResentInvite, TeamMember } from '@smm/shared/settings'
import type { Request, Response } from 'express'
import { AuthService } from '../../auth/auth.service.js'
import { randomToken, sha256Hex } from '../../auth/oauth-state.service.js'
import { SessionGuard } from '../../auth/session.guard.js'
import { AppError, forbidden, notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { AppConfig } from '../../config/env.js'
import { Prisma, type Invite, type Membership, type User } from '../../generated/prisma/client.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { newId } from '../../seed/lib/ids.js'
import { MailerPort } from './mailer.js'
import { accessValue, inviteInitials, inviteOnLabel, lastActiveLabel, nameFromEmail } from './settings-format.js'

type MemberRow = Membership & { user: User }
type InviteRow = Invite & { invitedBy: User }
/** What every row mapper needs: the caller, the clock, the workspace zone and the accounts that still exist. */
type View = { callerId: string; now: Date; tz: string; existing: ReadonlySet<string> }

const memberNotFound = (id: string) => notFound(`No team member or pending invite with id “${id}”.`)

/**
 * Settings › Team members (#51–#55c, DESIGN §5.3 "Settings", REVIEW W1-1). `TeamMember.id` is the user id for members
 * and the invite id for pending invites; memberships are looked up by `(workspaceId, userId)`.
 */
@Injectable()
export class TeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
    private readonly mailer: MailerPort,
    private readonly auth: AuthService,
    private readonly sessions: SessionGuard,
  ) {}

  /* ── Reads ───────────────────────────────────────────────────────── */

  /** Active members (owner first, then join order), then pending invites by invite date. */
  async list(ctx: RequestContext): Promise<TeamMember[]> {
    const [view, members, invites] = await Promise.all([
      this.view(ctx),
      this.prisma.membership.findMany({ where: { workspaceId: ctx.workspaceId, removedAt: null }, include: { user: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.invite.findMany({ where: { workspaceId: ctx.workspaceId, acceptedAt: null, revokedAt: null }, include: { invitedBy: true }, orderBy: [{ invitedAt: 'asc' }, { id: 'asc' }] }),
    ])
    const owners = members.filter((m) => m.role === 'owner')
    const rest = members.filter((m) => m.role !== 'owner')
    return [...owners, ...rest].map((m) => this.memberDto(m, view)).concat(invites.map((i) => this.inviteDto(i, view)))
  }

  /* ── Invites ─────────────────────────────────────────────────────── */

  /** #52 → 201 TeamMember. 409 ALREADY_MEMBER / INVITE_PENDING; the email goes out through `MailerPort`. */
  async invite(ctx: RequestContext, body: InviteBody): Promise<TeamMember> {
    const email = body.email
    const member = await this.prisma.membership.findFirst({ where: { workspaceId: ctx.workspaceId, removedAt: null, user: { email: { equals: email, mode: 'insensitive' } } }, include: { user: true } })
    if (member) throw AppError.of('ALREADY_MEMBER', `${member.user.name || email} is already on the team.`, { email })
    const pending = await this.prisma.invite.findFirst({ where: { workspaceId: ctx.workspaceId, email, acceptedAt: null, revokedAt: null }, select: { id: true } })
    if (pending) throw this.invitePending(email)

    const token = randomToken(32)
    const now = this.clock.now()
    let invite: InviteRow
    try {
      invite = await this.prisma.invite.create({
        data: { id: newId('inv'), workspaceId: ctx.workspaceId, email, role: body.role, accessAll: true, accessAccountIds: [], invitedById: ctx.userId, invitedAt: now, lastSentAt: now, tokenHash: sha256Hex(token) },
        include: { invitedBy: true },
      })
    } catch (e) {
      // Partial unique index `invites_pending_email`: a concurrent invite for the same address won.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw this.invitePending(email)
      throw e
    }
    await this.sendInvite(ctx, invite, token)
    return this.inviteDto(invite, await this.view(ctx))
  }

  /** #55 → fresh token (the previous link stops working), email re-sent, `lastSentAt` = now. */
  async resend(ctx: RequestContext, id: string): Promise<ResentInvite> {
    const invite = await this.pendingInvite(ctx, id)
    const { row, url } = await this.rotate(invite, true)
    await this.sendInvite(ctx, row, url.token)
    return { ...this.inviteDto(row, await this.view(ctx)), inviteUrl: url.href }
  }

  /** #55b → fresh link to copy (rotates the token, so it is a POST behind the Origin check — REVIEW F21). */
  async link(ctx: RequestContext, id: string): Promise<{ url: string }> {
    const invite = await this.pendingInvite(ctx, id)
    const { url } = await this.rotate(invite, false)
    return { url: url.href }
  }

  /**
   * #55c `POST /api/invites/accept { token }` (public). Single use. Signed in: the invite must be for the signed-in
   * user's email. Signed out: the token (sent to that address) identifies the person — an existing user joins and
   * signs in with Google as usual; a new user is created and gets a session for the workspace.
   */
  async accept(token: string, http: { req: Request; res: Response }): Promise<void> {
    const invite = await this.prisma.invite.findUnique({ where: { tokenHash: sha256Hex(token) } })
    if (!invite || invite.acceptedAt || invite.revokedAt) throw notFound('This invite link is no longer valid. Ask a workspace admin for a new one.')

    const cookie = this.auth.tokenFrom(http.req)
    const caller = cookie ? await this.sessions.resolve(cookie, http.res) : null
    let user = caller
      ? await this.prisma.user.findUnique({ where: { id: caller.userId } })
      : await this.prisma.user.findFirst({ where: { email: { equals: invite.email, mode: 'insensitive' } } })
    if (caller && user && user.email.toLowerCase() !== invite.email) {
      throw forbidden(`This invite was sent to ${invite.email}. Sign in with that Google account to accept it.`, { reason: 'email_mismatch' })
    }

    const now = this.clock.now()
    const created = !user
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.invite.updateMany({ where: { id: invite.id, acceptedAt: null, revokedAt: null }, data: { acceptedAt: now } })
      if (claimed.count !== 1) throw notFound('This invite link is no longer valid. Ask a workspace admin for a new one.')
      if (!user) user = await tx.user.create({ data: { id: newId('usr'), email: invite.email, name: nameFromEmail(invite.email), createdAt: now } })
      const existing = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId: user.id } } })
      if (!existing) {
        await tx.membership.create({ data: { workspaceId: invite.workspaceId, userId: user.id, role: invite.role, accessAll: invite.accessAll, accessAccountIds: invite.accessAccountIds, createdAt: now } })
      } else if (existing.removedAt) {
        // A removed member comes back with the invite's role and access (authorship history kept on the same row).
        await tx.membership.update({ where: { id: existing.id }, data: { removedAt: null, role: invite.role, accessAll: invite.accessAll, accessAccountIds: invite.accessAccountIds, createdAt: now } })
      }
      // Already an active member: the invite is simply used up; their role stays.
    })

    if (!caller && created && user) {
      const session = await this.auth.createSession(user.id, invite.workspaceId, http.req.headers['user-agent'])
      if (session) this.auth.setCookie(http.res, session.token)
    }
  }

  /* ── Members ─────────────────────────────────────────────────────── */

  /** #53 → member or invite with the new role. The owner's role never changes through the API. */
  async changeRole(ctx: RequestContext, id: string, role: AssignableRole): Promise<TeamMember> {
    const member = await this.activeMember(ctx, id)
    if (member) {
      if (member.role === 'owner') throw forbidden('The workspace owner’s role can’t be changed.', { reason: 'owner' })
      const saved = await this.prisma.membership.update({ where: { id: member.id }, data: { role }, include: { user: true } })
      return this.memberDto(saved, await this.view(ctx))
    }
    const invite = await this.pendingInvite(ctx, id)
    const saved = await this.prisma.invite.update({ where: { id: invite.id }, data: { role }, include: { invitedBy: true } })
    return this.inviteDto(saved, await this.view(ctx))
  }

  /**
   * #54 → 204. A member loses access right away (`removedAt`, their sessions in this workspace end; authorship and
   * scheduled posts stay). An invite is revoked. The owner can't be removed, and nobody removes themselves here.
   */
  async remove(ctx: RequestContext, id: string): Promise<void> {
    const member = await this.activeMember(ctx, id)
    if (member) {
      if (member.role === 'owner') throw forbidden('The workspace owner can’t be removed.', { reason: 'owner' })
      if (member.userId === ctx.userId) throw forbidden('You can’t remove yourself from the workspace.', { reason: 'self' })
      const now = this.clock.now()
      await this.prisma.$transaction([
        this.prisma.membership.update({ where: { id: member.id }, data: { removedAt: now } }),
        this.prisma.authSession.deleteMany({ where: { workspaceId: ctx.workspaceId, userId: member.userId } }),
      ])
      return
    }
    const invite = await this.pendingInvite(ctx, id)
    await this.prisma.invite.update({ where: { id: invite.id }, data: { revokedAt: this.clock.now() } })
  }

  /* ── Helpers ─────────────────────────────────────────────────────── */

  private async view(ctx: RequestContext): Promise<View> {
    const [ws, accounts] = await Promise.all([
      this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { timeZone: true } }),
      this.prisma.socialAccount.findMany({ where: { workspaceId: ctx.workspaceId, deletedAt: null }, select: { id: true } }),
    ])
    return { callerId: ctx.userId, now: this.clock.now(), tz: ws?.timeZone ?? 'America/New_York', existing: new Set(accounts.map((a) => a.id)) }
  }

  private memberDto(m: MemberRow, v: View): TeamMember {
    const dto: TeamMember = {
      id: m.userId,
      name: m.user.name,
      email: m.user.email,
      initials: initialsOf(m.user.name),
      role: m.role as Role,
      access: accessValue(m, v.existing),
      lastActive: lastActiveLabel(m.user.lastActiveAt, v.now, v.tz),
    }
    if (m.userId === v.callerId) dto.you = true
    return dto
  }

  private inviteDto(i: InviteRow, v: View): TeamMember {
    return {
      id: i.id,
      name: null,
      email: i.email,
      initials: inviteInitials(i.email),
      role: i.role as Role,
      access: accessValue(i, v.existing),
      lastActive: 'Pending',
      invite: { by: firstNameOf(i.invitedBy.name), on: inviteOnLabel(i.invitedAt, v.now, v.tz) },
    }
  }

  /** Active membership of `userId` in the caller's workspace (ids of other workspaces resolve to nothing → 404). */
  private activeMember(ctx: RequestContext, userId: string) {
    return this.prisma.membership.findFirst({ where: { workspaceId: ctx.workspaceId, userId, removedAt: null } })
  }

  private async pendingInvite(ctx: RequestContext, id: string): Promise<Invite> {
    const invite = await this.prisma.invite.findFirst({ where: { id, workspaceId: ctx.workspaceId, acceptedAt: null, revokedAt: null } })
    if (!invite) throw memberNotFound(id)
    return invite
  }

  /** New random token; only its sha256 is stored, so every link request mints a new one. */
  private async rotate(invite: Invite, resent: boolean) {
    const token = randomToken(32)
    const row = await this.prisma.invite.update({
      where: { id: invite.id },
      data: { tokenHash: sha256Hex(token), ...(resent ? { lastSentAt: this.clock.now() } : {}) },
      include: { invitedBy: true },
    })
    return { row, url: { token, href: this.inviteUrl(token) } }
  }

  private inviteUrl(token: string) {
    return this.cfg.publicUrl(`/join/${token}`)
  }

  private async sendInvite(ctx: RequestContext, invite: InviteRow, token: string) {
    const ws = await this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { name: true } })
    const url = this.inviteUrl(token)
    const inviter = invite.invitedBy.name
    await this.mailer.send({
      kind: 'invite',
      to: invite.email,
      subject: `${inviter} invited you to ${ws?.name ?? 'a workspace'} on Relay`,
      text: `${inviter} invited you to join ${ws?.name ?? 'their workspace'} on Relay.\n\nAccept the invite: ${url}\n\nSign in with the Google account for ${invite.email}.`,
      meta: { inviteId: invite.id, url, workspaceId: ctx.workspaceId },
    })
  }

  private invitePending(email: string) {
    return AppError.of('INVITE_PENDING', `${email} already has a pending invite.`, { email })
  }
}
