import { Plus } from 'lucide-react'
import { PlatformLogo } from '@/components/platform-logo'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PLATFORM_LABEL, type Platform } from '@/lib/types'
import type { SocialAccount } from '../api'
import { AccountCard } from './account-card'
import { ConnectLink } from './connect-link'

/** Figma v2 05 "Platform/<Platform>": one card per platform with a row per account. */
export function PlatformGroup({ platform, accounts }: { platform: Platform; accounts: SocialAccount[] }) {
  const label = PLATFORM_LABEL[platform]
  const headingId = `accounts-${platform}`
  return (
    <Card role="region" aria-labelledby={headingId}>
      <div className="flex items-center gap-2 px-4 py-2.5">
        <PlatformLogo platform={platform} size={18} />
        <h2 id={headingId} className="text-h3 text-foreground">
          {label}
        </h2>
        <span className="text-body-sm text-tertiary">{accounts.length}</span>
        <div className="flex-1" />
        <Button asChild variant="ghost" size="sm">
          <ConnectLink platform={platform}>
            <Plus />
            Add {label} account
          </ConnectLink>
        </Button>
      </div>
      {accounts.map((account) => (
        <AccountCard key={account.id} account={account} />
      ))}
      {accounts.length === 0 && (
        <ConnectLink
          platform={platform}
          className="flex items-center justify-center gap-2 border-t px-4 py-6 text-body-sm font-medium text-muted-foreground transition-colors hover:bg-subtle"
        >
          <Plus aria-hidden className="size-4" />
          {`Connect ${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label} account`}
        </ConnectLink>
      )}
    </Card>
  )
}
