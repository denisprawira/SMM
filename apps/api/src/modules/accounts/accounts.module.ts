import { Module } from '@nestjs/common'
import { workerProviders } from '../../infra/queue/queue.module.js'
import { AccountConnectionsService } from './account-connections.service.js'
import { AccountGroupsController } from './account-groups.controller.js'
import { AccountGroupsService } from './account-groups.service.js'
import { AccountHealthService } from './account-health.service.js'
import { AccountSchedulerJobs, OAuthCompletionProcessor } from './account-health.processor.js'
import { AccountsController } from './accounts.controller.js'
import { AccountsService } from './accounts.service.js'
import { OAuthCallbackController } from './oauth-callback.controller.js'

/**
 * Social accounts (DESIGN §5.2 #24–#32, §5.3 Accounts, §6.5): accounts list/detail, OAuth connect / reconnect /
 * cancel with the popup callback, refresh, disconnect (pauses the account's targets), remove, the `oauth` queue
 * worker (sandbox completion) and the `account-health` / `oauth-gc` jobs of the shared `scheduler` queue.
 */
@Module({
  controllers: [AccountsController, AccountGroupsController, OAuthCallbackController],
  providers: [AccountsService, AccountGroupsService, AccountConnectionsService, AccountHealthService, ...workerProviders(OAuthCompletionProcessor, AccountSchedulerJobs)],
  exports: [AccountsService, AccountConnectionsService, AccountHealthService],
})
export class AccountsModule {}
