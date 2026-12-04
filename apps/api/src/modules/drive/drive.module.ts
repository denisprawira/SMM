import { Global, Module } from '@nestjs/common'
import { workerProviders } from '../../infra/queue/queue.module.js'
import { DriveConnectService } from './drive-connect.service.js'
import { DriveIndexProcessor, DriveIndexSchedule } from './drive-index.processor.js'
import { DriveIndexService } from './drive-index.service.js'
import { DriveController } from './drive.controller.js'
import { DriveService } from './drive.service.js'
import { LibraryController } from './library.controller.js'
import { LocalMediaController } from './local-media.controller.js'
import { LocalMediaService } from './local-media.service.js'
import { MediaProxyController } from './media-proxy.controller.js'
import { MediaTokenService } from './media-token.js'

/**
 * Drive & Library (DESIGN §5.3, endpoints #14–#23c). Global so the publish pipeline can use `DriveService.credsFor()`
 * (Drive streams) and `MediaTokenService.url()` (`PublishContext.pullUrl`) without importing this module.
 */
@Global()
@Module({
  controllers: [DriveController, LibraryController, LocalMediaController, MediaProxyController],
  providers: [DriveService, DriveIndexService, DriveConnectService, LocalMediaService, MediaTokenService, ...workerProviders(DriveIndexProcessor, DriveIndexSchedule)],
  exports: [DriveService, DriveIndexService, LocalMediaService, MediaTokenService],
})
export class DriveModule {}
