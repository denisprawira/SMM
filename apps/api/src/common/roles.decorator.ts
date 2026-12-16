import { SetMetadata } from '@nestjs/common'
import type { Role } from '@smm/shared'

export const MIN_ROLE = 'relay:min-role'
/** Minimum role for a handler or controller (`owner > admin > editor > contributor > viewer`). Default: viewer. */
export const Roles = (min: Role) => SetMetadata(MIN_ROLE, min)
