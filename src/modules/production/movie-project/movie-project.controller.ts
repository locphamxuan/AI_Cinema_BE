import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiPaginatedResponse, Paginate, type PaginateQuery } from '@nestarc/pagination';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { CreateMovieProjectRequestDto } from './dto/create-movie-project.request.dto';
import { ReassignManagerRequestDto, ReasonRequestDto } from './dto/project-actions.request.dto';
import { MovieProjectSummaryDto } from './dto/movie-project-summary.dto';
import { UpdateMovieProjectRequestDto } from './dto/update-movie-project.request.dto';
import { MovieProjectService } from './movie-project.service';
import { ProjectPipelineService } from './project-pipeline.service';
import { ProjectLifecycleService } from './project-lifecycle.service';

const ID = new ParseUUIDPipe({ version: '4' });

/**
 * Movie projects (MF-1, §4.1.2). A Content Manager creates a project and owns it end to end; the Admin reads every
 * project and steps in only to reassign its manager or cancel it (2026-11-28).
 */
@ApiTags('movie-projects')
@ApiBearerAuth()
@Controller('projects')
export class MovieProjectController {
  constructor(
    private readonly projects: MovieProjectService,
    private readonly lifecycle: ProjectLifecycleService,
    private readonly pipelines: ProjectPipelineService,
  ) {}

  @Post()
  @RequirePermission(PERMISSION.PROJECT_CREATE)
  @ApiOperation({ summary: 'Content Manager: create a movie project, owned by the caller (MF-1)' })
  create(@Body() dto: CreateMovieProjectRequestDto, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.create(dto, user);
  }

  @Get()
  @ApiOperation({ summary: 'Projects the caller may see, newest activity first' })
  @ApiPaginatedResponse(MovieProjectSummaryDto, { filterableColumns: { status: ['$eq', '$in'], managerId: ['$eq'] } })
  list(@Paginate() query: PaginateQuery, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.list(query, user);
  }

  // Declared before :projectId so "pipeline" is not read as an id.
  @Get('pipeline')
  @ApiOperation({ summary: 'The projects of GET /projects, each with its script, episodes and open contract round' })
  pipeline(@Paginate() query: PaginateQuery, @CurrentUser() user: AuthenticatedUser) {
    return this.pipelines.list(query, user);
  }

  @Get(':projectId')
  detail(@Param('projectId', ID) projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.detail(projectId, user);
  }

  @Patch(':projectId')
  @RequirePermission(PERMISSION.PROJECT_MANAGE)
  @ApiOperation({ summary: 'Edit the project and its catalog metadata (synopsis, age rating)' })
  update(
    @Param('projectId', ID) projectId: string,
    @Body() dto: UpdateMovieProjectRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.projects.update(projectId, dto, user);
  }

  @Post(':projectId/manager')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PERMISSION.PROJECT_OVERSEE)
  @ApiOperation({ summary: 'Admin: hand the project to another Content Manager, with the reason (oversight)' })
  reassignManager(
    @Param('projectId', ID) projectId: string,
    @Body() dto: ReassignManagerRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lifecycle.reassignManager(projectId, dto.managerId, dto.reason, user);
  }

  @Post(':projectId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PERMISSION.PROJECT_MANAGE, PERMISSION.PROJECT_OVERSEE)
  @ApiOperation({ summary: 'Cancel a project none of whose episodes was published: its manager, or the Admin (BR-39)' })
  cancel(
    @Param('projectId', ID) projectId: string,
    @Body() dto: ReasonRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lifecycle.cancel(projectId, dto.reason, user);
  }

  @Post(':projectId/stop')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PERMISSION.PROJECT_MANAGE, PERMISSION.PROJECT_OVERSEE)
  @ApiOperation({
    summary:
      'Stop a project: if no signed contract, cancels directly; if signed contract, marks STOPPED with reason; if completed, use unpublish instead',
  })
  stop(
    @Param('projectId', ID) projectId: string,
    @Body() dto: ReasonRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lifecycle.stop(projectId, dto.reason, user);
  }

  @Get(':projectId/events')
  @ApiOperation({ summary: 'Content events of the project (§4.1.6), newest first' })
  events(@Param('projectId', ID) projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.events(projectId, user);
  }

  @Delete(':projectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PERMISSION.PROJECT_OVERSEE, PERMISSION.MOVIE_DELETE)
  @ApiOperation({
    summary:
      'Admin: permanently delete a movie project and its catalog movie; refused if a published episode or production/financial records remain',
  })
  remove(@Param('projectId', ID) projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.remove(projectId, user);
  }
}
