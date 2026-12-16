import { PLATFORMS, type Platform } from '@smm/shared'
import { LiveDriveProvider } from './live/google/drive.live.js'
import { GoogleDriveOAuthProvider } from './live/google/oauth.live.js'
import { FacebookLivePublisher } from './live/meta/facebook.publisher.live.js'
import { MetaCommentsProvider } from './live/meta/comments.live.js'
import { MetaInsightsProvider } from './live/meta/insights.live.js'
import { InstagramLivePublisher } from './live/meta/instagram.publisher.live.js'
import { MetaOAuthProvider } from './live/meta/oauth.live.js'
import { MetaProfileProvider } from './live/meta/profile.live.js'
import { TikTokCommentsProvider } from './live/tiktok/comments.live.js'
import { TikTokInsightsProvider } from './live/tiktok/insights.live.js'
import { TikTokOAuthProvider } from './live/tiktok/oauth.live.js'
import { TikTokProfileProvider } from './live/tiktok/profile.live.js'
import { TikTokLivePublisher } from './live/tiktok/publisher.live.js'
import { YouTubeCommentsProvider } from './live/youtube/comments.live.js'
import { YouTubeInsightsProvider } from './live/youtube/insights.live.js'
import { YouTubeOAuthProvider } from './live/youtube/oauth.live.js'
import { YouTubeProfileProvider } from './live/youtube/profile.live.js'
import { YouTubeLivePublisher } from './live/youtube/publisher.live.js'
import type { ProviderBundle, ProviderDeps } from './provider.types.js'
import { SandboxCommentsProvider } from './sandbox/comments.sandbox.js'
import { SandboxDriveProvider } from './sandbox/drive.sandbox.js'
import { SandboxInsightsProvider } from './sandbox/insights.sandbox.js'
import { SandboxOAuthProvider } from './sandbox/oauth.sandbox.js'
import { SandboxProfileProvider } from './sandbox/profile.sandbox.js'
import { SandboxFacebookPublisher } from './sandbox/publishers/facebook.sandbox.js'
import { SandboxInstagramPublisher } from './sandbox/publishers/instagram.sandbox.js'
import { SandboxTikTokPublisher } from './sandbox/publishers/tiktok.sandbox.js'
import { SandboxYouTubePublisher } from './sandbox/publishers/youtube.sandbox.js'

const perPlatform = <T>(make: (p: Platform) => T) => Object.fromEntries(PLATFORMS.map((p) => [p, make(p)])) as Record<Platform, T>

/** Sandbox implementations: deterministic, no credentials (DESIGN §6.3). */
export function sandboxProviders(deps: ProviderDeps): ProviderBundle {
  return {
    drive: new SandboxDriveProvider(deps),
    oauth: {
      'google-drive': new SandboxOAuthProvider('google-drive', deps),
      tiktok: new SandboxOAuthProvider('tiktok', deps),
      meta: new SandboxOAuthProvider('meta', deps),
      youtube: new SandboxOAuthProvider('youtube', deps),
    },
    publishers: {
      tiktok: new SandboxTikTokPublisher(deps),
      instagram: new SandboxInstagramPublisher(deps),
      facebook: new SandboxFacebookPublisher(deps),
      youtube: new SandboxYouTubePublisher(deps),
    },
    profiles: perPlatform((p) => new SandboxProfileProvider(p, deps)),
    insights: perPlatform((p) => new SandboxInsightsProvider(p, deps)),
    comments: perPlatform((p) => new SandboxCommentsProvider(p, deps)),
  }
}

/** Live implementations (DESIGN §6.4). */
export function liveProviders(deps: ProviderDeps): ProviderBundle {
  return {
    drive: new LiveDriveProvider(deps),
    oauth: {
      'google-drive': new GoogleDriveOAuthProvider(deps),
      tiktok: new TikTokOAuthProvider(deps),
      meta: new MetaOAuthProvider(deps),
      youtube: new YouTubeOAuthProvider(deps),
    },
    publishers: {
      tiktok: new TikTokLivePublisher(deps),
      instagram: new InstagramLivePublisher(deps),
      facebook: new FacebookLivePublisher(deps),
      youtube: new YouTubeLivePublisher(deps),
    },
    profiles: {
      tiktok: new TikTokProfileProvider('tiktok', deps),
      instagram: new MetaProfileProvider('instagram', deps),
      facebook: new MetaProfileProvider('facebook', deps),
      youtube: new YouTubeProfileProvider('youtube', deps),
    },
    insights: {
      tiktok: new TikTokInsightsProvider('tiktok', deps),
      instagram: new MetaInsightsProvider('instagram', deps),
      facebook: new MetaInsightsProvider('facebook', deps),
      youtube: new YouTubeInsightsProvider('youtube', deps),
    },
    comments: {
      tiktok: new TikTokCommentsProvider(),
      instagram: new MetaCommentsProvider('instagram', deps),
      facebook: new MetaCommentsProvider('facebook', deps),
      youtube: new YouTubeCommentsProvider(deps),
    },
  }
}

/** The only place that reads `PROVIDER_MODE` for providers. */
export function buildProviders(deps: ProviderDeps): ProviderBundle {
  return deps.cfg.providerMode === 'live' ? liveProviders(deps) : sandboxProviders(deps)
}
