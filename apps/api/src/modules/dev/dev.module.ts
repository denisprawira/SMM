import { Module } from '@nestjs/common'
import { DevController } from './dev.controller.js'

/** Sandbox developer tools (clock, reseed, scenario). Every route 404s outside sandbox. */
@Module({ controllers: [DevController] })
export class DevModule {}
