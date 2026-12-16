import { Global, Module } from '@nestjs/common'
import { AuthController } from './auth.controller.js'
import { AuthService } from './auth.service.js'
import { GoogleSigninClient } from './google-signin.client.js'
import { OAuthStateService } from './oauth-state.service.js'
import { SessionGuard } from './session.guard.js'

/** Sessions, sign-in, OAuth state. `SessionGuard` is registered as a global guard by `AppModule`. */
@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, GoogleSigninClient, OAuthStateService, SessionGuard],
  exports: [AuthService, OAuthStateService, SessionGuard, GoogleSigninClient],
})
export class AuthModule {}
