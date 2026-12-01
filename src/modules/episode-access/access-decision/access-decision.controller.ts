import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { AccessDecisionService } from './access-decision.service';
import { AccessDecisionDto } from './dto/access-decision.dto';

const ID = new ParseUUIDPipe({ version: '4' });

/** Signed-in callers only: the decision carries the prices and what the wallet is short of. */
@ApiTags('episode-access')
@ApiBearerAuth()
@Controller('episodes')
export class AccessDecisionController {
  constructor(private readonly decisions: AccessDecisionService) {}

  @Get(':episodeId/access')
  @ApiOperation({
    summary: 'May this caller watch the episode, and if not, what is left to do (steps 6, 7, 9, 11, 14, 18)',
  })
  @ApiOkResponse({ type: AccessDecisionDto })
  access(@Param('episodeId', ID) episodeId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.decisions.decide(episodeId, user.id);
  }
}
