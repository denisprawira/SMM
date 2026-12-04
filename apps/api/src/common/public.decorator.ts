import { SetMetadata } from '@nestjs/common'

export const IS_PUBLIC = 'relay:public'
/** Skip the session guard (health, auth start/callback, OAuth callbacks, HMAC media proxy). */
export const Public = () => SetMetadata(IS_PUBLIC, true)
