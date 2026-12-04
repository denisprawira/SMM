import { describe, expect, it, vi } from 'vitest'
import { TokenService } from './token.service.js'

function service(status: string, changed: boolean) {
  const account = {
    id: 'acc_ig_studio',
    workspaceId: 'ws_northwind',
    platform: 'instagram',
    name: 'Northwind Studio',
    handle: '@northwind.studio',
    status,
    reconnecting: false,
    deletedAt: null,
    accessTokenEnc: null,
    refreshTokenEnc: null,
    tokenExpiresAt: null,
  }
  const updateMany = vi.fn().mockResolvedValue({ count: changed ? 1 : 0 })
  const notificationCreate = vi.fn().mockResolvedValue({})
  const tx = { socialAccount: { updateMany }, notification: { create: notificationCreate } }
  const transact = (fn: (client: typeof tx) => unknown) => fn(tx)
  const prisma = {
    socialAccount: { findUnique: vi.fn().mockResolvedValue(account) },
    $transaction: transact,
  }
  return {
    service: new TokenService(prisma as never, {} as never, {} as never, {} as never, {} as never),
    updateMany,
    notificationCreate,
  }
}

describe('TokenService reauthentication', () => {
  it('moves only a connected account to reauth and queues one notification', async () => {
    const test = service('connected', true)

    await expect(test.service.getAccessToken('acc_ig_studio')).rejects.toMatchObject({ code: 'ERR_TOKEN_EXPIRED' })

    expect(test.updateMany).toHaveBeenCalledWith({
      where: { id: 'acc_ig_studio', workspaceId: 'ws_northwind', status: 'connected', reconnecting: false, deletedAt: null },
      data: { status: 'reauth', syncing: false },
    })
    expect(test.notificationCreate).toHaveBeenCalledWith({
      data: {
        workspaceId: 'ws_northwind',
        eventId: 'account_reauth',
        payload: { accountId: 'acc_ig_studio', platform: 'instagram', label: '@northwind.studio' },
      },
    })
  })

  it.each(['disconnected', 'connecting', 'reauth'])('does not change a %s account or notify again', async (status) => {
    const test = service(status, false)

    await expect(test.service.getAccessToken('acc_ig_studio')).rejects.toMatchObject({ code: 'ERR_TOKEN_EXPIRED' })

    expect(test.updateMany).toHaveBeenCalled()
    expect(test.notificationCreate).not.toHaveBeenCalled()
  })
})
