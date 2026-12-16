import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Logger, type OnApplicationBootstrap } from '@nestjs/common'
import type { Job } from 'bullmq'
import { QUEUE, type PublishJobData } from '../../../infra/queue/queue-names.js'
import { PublishRunner, type RunOutcome } from './publish-runner.service.js'

/** Per-queue start limits (DESIGN §7.1); the per-account semaphore and TikTok's per-token window are in the runner. */
export const PUBLISH_WORKER_CONCURRENCY = 4
export const PUBLISH_QUEUE_LIMITS = {
  tiktok: { max: 30, duration: 60_000 },
  instagram: { max: 60, duration: 60_000 },
  facebook: { max: 60, duration: 60_000 },
  youtube: { max: 20, duration: 60_000 },
} as const

/** One BullMQ worker per platform queue, all delegating to `PublishRunner`. */
abstract class PublishProcessorBase extends WorkerHost implements OnApplicationBootstrap {
  protected abstract readonly logger: Logger

  constructor(protected readonly runner: PublishRunner) {
    super()
  }

  onApplicationBootstrap() {
    // A BullMQ worker without an 'error' listener crashes the process on a Redis hiccup.
    this.worker.on('error', (e) => this.logger.warn(`Worker error: ${e.message}`))
  }

  process(job: Job<PublishJobData>, token?: string): Promise<RunOutcome> {
    return this.runner.run(job, token)
  }
}

@Processor(QUEUE.publishTiktok, { concurrency: PUBLISH_WORKER_CONCURRENCY, limiter: PUBLISH_QUEUE_LIMITS.tiktok })
export class TikTokPublishProcessor extends PublishProcessorBase {
  protected readonly logger = new Logger(TikTokPublishProcessor.name)
  constructor(runner: PublishRunner) {
    super(runner)
  }
}

@Processor(QUEUE.publishInstagram, { concurrency: PUBLISH_WORKER_CONCURRENCY, limiter: PUBLISH_QUEUE_LIMITS.instagram })
export class InstagramPublishProcessor extends PublishProcessorBase {
  protected readonly logger = new Logger(InstagramPublishProcessor.name)
  constructor(runner: PublishRunner) {
    super(runner)
  }
}

@Processor(QUEUE.publishFacebook, { concurrency: PUBLISH_WORKER_CONCURRENCY, limiter: PUBLISH_QUEUE_LIMITS.facebook })
export class FacebookPublishProcessor extends PublishProcessorBase {
  protected readonly logger = new Logger(FacebookPublishProcessor.name)
  constructor(runner: PublishRunner) {
    super(runner)
  }
}

@Processor(QUEUE.publishYoutube, { concurrency: PUBLISH_WORKER_CONCURRENCY, limiter: PUBLISH_QUEUE_LIMITS.youtube })
export class YouTubePublishProcessor extends PublishProcessorBase {
  protected readonly logger = new Logger(YouTubePublishProcessor.name)
  constructor(runner: PublishRunner) {
    super(runner)
  }
}

export const PUBLISH_PROCESSORS = [TikTokPublishProcessor, InstagramPublishProcessor, FacebookPublishProcessor, YouTubePublishProcessor]
