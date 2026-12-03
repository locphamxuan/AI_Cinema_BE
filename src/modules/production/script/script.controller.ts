import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { CompleteScriptRequestDto } from './dto/script.request.dto';
import { ScriptService } from './script.service';

const ID = new ParseUUIDPipe({ version: '4' });

/** Scripts are written per episode; this route only marks them complete, which sends the studio its contract. */
@ApiTags('scripts')
@ApiBearerAuth()
@Controller('projects/:projectId/script')
export class ScriptController {
  constructor(private readonly scripts: ScriptService) {}

  @Post('complete')
  @RequirePermission(PERMISSION.PROJECT_MANAGE)
  @ApiOperation({ summary: 'Content Manager: every episode has its script; send the studio its template contract' })
  complete(
    @Param('projectId', ID) projectId: string,
    @Body() dto: CompleteScriptRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.scripts.complete(projectId, dto, user);
  }
}
