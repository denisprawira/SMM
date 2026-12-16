import { Controller, Get } from '@nestjs/common'
import { OccupancyQuerySchema, OccupancySchema, type Occupancy, type OccupancyQuery } from '@smm/shared'
import { Ctx, type RequestContext } from '../../../common/request-context.js'
import { ResponseSchema } from '../../../common/response-schema.js'
import { ZQuery } from '../../../common/zod.decorators.js'
import { OccupancyService } from './occupancy.service.js'

/** #34 — owned by publishing core (REVIEW W9-3) so Create post and Calendar can both rely on it. */
@Controller('calendar')
export class OccupancyController {
  constructor(private readonly occupancy: OccupancyService) {}

  @Get('occupancy')
  @ResponseSchema(OccupancySchema)
  get(@Ctx() ctx: RequestContext, @ZQuery(OccupancyQuerySchema) q: OccupancyQuery): Promise<Occupancy> {
    return this.occupancy.get(ctx.workspaceId, q)
  }
}
