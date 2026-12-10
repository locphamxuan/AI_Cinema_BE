import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { MovieEmbeddingJob, type MovieEmbeddingStatus } from './movie-embedding.job';
import { RecommendationAiLogService, type AiRecommendationRunSummary } from './recommendation-ai.log.service';

type StatusResponse = MovieEmbeddingStatus & { runsLast24h: AiRecommendationRunSummary };

/** How long the aggregated admin status is cached (plan §8.2). */
const STATUS_CACHE_MS = 60_000;
/** Default/max page size of the runs endpoint. */
const RUNS_DEFAULT_LIMIT = 50;
const RUNS_MAX_LIMIT = 200;

/**
 * Operations surface for the AI recommendation index (plan §6.2): queue a full backfill,
 * reindex one movie for debugging, and read the index status plus recent AI runs.
 * Enqueueing never blocks on the provider — with Redis absent the jobs run inline, which
 * the queue absorbs the same way it does for the support knowledge index.
 */
@ApiTags('admin-recommendations')
@ApiBearerAuth()
@RequirePermission(PERMISSION.RECOMMENDATION_MANAGE)
@Controller('admin/recommendations')
export class RecommendationAiAdminController {
  private statusCache: { at: number; value: StatusResponse } | null = null;

  constructor(
    private readonly embeddingJob: MovieEmbeddingJob,
    private readonly runLog: RecommendationAiLogService,
  ) {}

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
  @ApiOperation({
    summary: 'AI recommendation status: index counts, taste profiles and run metrics (fallback rate, latency, tokens)',
  })
  async status(): Promise<StatusResponse> {
    if (this.statusCache && Date.now() - this.statusCache.at < STATUS_CACHE_MS) {
      return this.statusCache.value;
    }
    const [index, runsLast24h] = await Promise.all([this.embeddingJob.status(), this.runLog.summary(24)]);
    const value = { ...index, runsLast24h };
    this.statusCache = { at: Date.now(), value };
    return value;
  }

  @Get('ai/runs')
  @ApiOperation({ summary: 'Most recent AI recommendation runs (latency, tokens, fallback), newest first' })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', default: RUNS_DEFAULT_LIMIT } })
  runs(@Query('limit') limit?: string) {
    const parsed = Number.parseInt(limit ?? '', 10);
    const bounded = Number.isFinite(parsed) ? Math.min(RUNS_MAX_LIMIT, Math.max(1, parsed)) : RUNS_DEFAULT_LIMIT;
    return this.runLog.listRecent(bounded);
  }
}
