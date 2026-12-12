import { Controller, Delete, HttpCode, HttpStatus, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ProjectDeletionService } from './project-deletion.service';

const ID = new ParseUUIDPipe({ version: '4' });

@ApiTags('movie-projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectDeletionController {
  constructor(private readonly deletions: ProjectDeletionService) {}

  @Delete(':projectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PERMISSION.PROJECT_OVERSEE, PERMISSION.MOVIE_DELETE)
  @ApiOperation({
    summary:
      'Admin: delete a never-released or fully taken-down movie from the database; bought episodes refunded, Coin ledger and audit kept',
  })
  remove(@Param('projectId', ID) projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.deletions.remove(projectId, user);
  }
}
