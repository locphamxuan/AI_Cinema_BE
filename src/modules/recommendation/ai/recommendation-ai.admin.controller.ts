import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { MovieEmbeddingJob } from './movie-embedding.job';

/**
 * Operations surface for the AI recommendation index (plan §6.2): queue a full backfill,
 * reindex one movie for debugging, and read the index status. Enqueueing never blocks on the
 * provider — with Redis absent the jobs run inline, which the queue absorbs the same way it
 * does for the support knowledge index.
 */
@ApiTags('admin-recommendations')
@ApiBearerAuth()
@RequirePermission(PERMISSION.RECOMMENDATION_MANAGE)
@Controller('admin/recommendations')
export class RecommendationAiAdminController {
  constructor(private readonly embeddingJob: MovieEmbeddingJob) {}

  @Post('reindex')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Queue every LISTED movie for (re)embedding; returns how many jobs were queued' })
  reindexAll() {
    return this.embeddingJob.reindexAll();
  }

  @Post('reindex/:movieId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Queue one movie for (re)embedding (debug)' })
  reindexOne(@Param('movieId', ParseUUIDPipe) movieId: string) {
    return this.embeddingJob.reindexOne(movieId);
  }

  @Get('ai/status')
  @ApiOperation({ summary: 'AI recommendation index status: mode, model, indexed/pending/failed/missing/stale counts' })
  status() {
    return this.embeddingJob.status();
  }
}
