import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ProjectFinanceService } from './project-finance.service';

/** RS-13: the Content Manager reads the money of an own project, read-only. */
@ApiTags('finance')
@ApiBearerAuth()
@Controller('projects')
export class ProjectFinanceController {
  constructor(private readonly finance: ProjectFinanceService) {}

  @Get(':projectId/finance')
  @RequirePermission(PERMISSION.FINANCE_PROJECT_READ)
  @ApiOperation({ summary: "A project's revenue, cost, profit and its studio's share month by month" })
  forProject(
    @Param('projectId', new ParseUUIDPipe({ version: '4' })) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finance.forProject(projectId, user);
  }
}
