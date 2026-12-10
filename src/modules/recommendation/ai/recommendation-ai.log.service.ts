import { Injectable, Logger } from '@nestjs/common';
import { RecommendationRunStatus } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

export interface AiRecommendationRunRecord {
  userId?: string | null;
  surface: string;
  mode: string;
  model?: string | null;
  candidateCount: number;
  resultCount: number;
  latencyMs: number;
  promptTokens?: number | null;
  completionTokens?: number | null;
  status: RecommendationRunStatus;
  fallbackReason?: string | null;
}

/**
 * Writes the observability row of one AI run (plan §4.3). Metadata only — never prompts,
 * responses or personal data. Recording must never break a recommendation: any failure
 * (including the table not existing yet) is logged and swallowed.
 */
@Injectable()
export class RecommendationAiLogService {
  private readonly logger = new Logger(RecommendationAiLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(input: AiRecommendationRunRecord): Promise<void> {
    try {
      await this.prisma.aiRecommendationRun.create({
        data: {
          userId: input.userId ?? null,
          surface: input.surface,
          mode: input.mode,
          model: input.model ?? null,
          candidateCount: input.candidateCount,
          resultCount: input.resultCount,
          latencyMs: input.latencyMs,
          promptTokens: input.promptTokens ?? null,
          completionTokens: input.completionTokens ?? null,
          status: input.status,
          fallbackReason: input.fallbackReason?.slice(0, 200) ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(`Could not record AI recommendation run: ${(error as Error).message}`);
    }
  }
}
