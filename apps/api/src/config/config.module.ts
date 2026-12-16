import { Global, Module } from '@nestjs/common'
import { AppConfig, loadConfig } from './env.js'

/** Global `AppConfig` provider, parsed once from `process.env` at boot. */
@Global()
@Module({
  providers: [{ provide: AppConfig, useFactory: () => loadConfig() }],
  exports: [AppConfig],
})
export class ConfigModule {}
