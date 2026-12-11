import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { RecommendationRunStatus, type MovieProjectType } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { CHAT_CLIENT, type ChatClient, type ChatMessage } from 'src/infrastructure/ai/llm-client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { Taste } from '../recommendation-taste';
import {
  buildPromptTasteContext,
  buildRerankTasteContext,
  parseRerankItems,
  RANK_RECOMMENDATIONS_TOOL_NAME,
  RANK_TOOL,
  RERANK_SYSTEM_PROMPT,
  type RerankedItem,
} from './ai-reranker.prompt';
import { RERANK_SOFT_BUDGET_MS } from './recommendation-ai.constants';
import { RecommendationAiLogService } from './recommendation-ai.log.service';
import type { AiRankedMovie } from './recommendation-ai.orchestrator';

export { parseRerankItems, sanitizeReason } from './ai-reranker.prompt';
export type { RerankedItem } from './ai-reranker.prompt';

/** Synopsis characters sent per candidate — enough for taste, small enough for the budget. */
const SYNOPSIS_LIMIT = 160;

export interface RerankCandidateInput {
  movieId: string;
  title: string;
  genres: string[];
  releaseYear: number | null;
  accessType?: string;
  ruleScore: number;
  semanticScore?: number;
}

export interface RerankTasteContext {
  preferredGenres: { name: string; score: number }[];
  recent: { movieId: string; engagement: string }[];
}

export interface RerankInput {
  surface: 'for-you' | 'after';
  candidates: RerankCandidateInput[];
  tasteContext: RerankTasteContext;
}

export type RerankOutcome =
  | {
      ok: true;
      items: RerankedItem[];
      model: string;
      promptTokens?: number;
      completionTokens?: number;
      latencyMs: number;
    }
  | {
      ok: false;
      reason: string;
      model?: string;
      promptTokens?: number;
      completionTokens?: number;
      latencyMs: number;
    };

export interface RerankRankedOptions {
  surface: 'for-you' | 'after';
  userId: string;
  cacheKey?: string;
  allowLlm?: boolean;
  taste: Taste;
  preferences?: Map<string, number>;
}

/**
 * LLM re-rank + explanation (plan §5.6, Phase 5): sends the top-N hybrid candidates with a
 * compact taste context, forces the structured `rank_recommendations` tool, then validates
 * the output server-side — unknown ids and duplicate ranks are dropped, reasons sanitised.
 * One corrective retry on malformed output (the support agent's pattern); every failure
 * returns `ok:false` so the caller serves the hybrid order instead. `rerankRanked` adds the
 * cache, single-flight, soft budget, daily cap and run logging around that call.
 */
@Injectable()
export class AiRerankerService {
  private readonly logger = new Logger(AiRerankerService.name);
  private readonly rerankCache = new Map<string, { at: number; outcome: Extract<RerankOutcome, { ok: true }> }>();
  private readonly rerankFlights = new Map<string, Promise<RerankOutcome>>();
  private rerankDay = '';
  private rerankToday = 0;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runLog: RecommendationAiLogService,
    @Optional() @Inject(CHAT_CLIENT) private readonly chat: ChatClient | null,
  ) {}

  async rerank(input: RerankInput): Promise<RerankOutcome> {
    const startedAt = Date.now();
    if (!this.chat) {
      return { ok: false, reason: 'Chat provider is not configured', latencyMs: Date.now() - startedAt };
    }
    if (!input.candidates.length) {
      return { ok: false, reason: 'no candidates', latencyMs: Date.now() - startedAt };
    }

    const { candidates, titles } = await this.withSynopsis(input.candidates, input.tasteContext.recent);
    const candidateIds = new Set(candidates.map((c) => c.movieId));
    const baseMessages: ChatMessage[] = [
      { role: 'system', content: RERANK_SYSTEM_PROMPT },
      {
        role: 'user',
        content: JSON.stringify({
          surface: input.surface,
          tasteContext: buildPromptTasteContext(input.tasteContext, titles),
          candidates,
        }),
      },
    ];

    let model = this.chat.model;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let lastError = 'invalid rerank output';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const messages =
        attempt === 0
          ? baseMessages
          : [
              ...baseMessages,
              {
                role: 'user' as const,
                content: `Câu trả lời trước không đúng định dạng (${lastError}). Hãy gọi lại tool ${RANK_RECOMMENDATIONS_TOOL_NAME} với đúng schema, mỗi movieId một rank duy nhất, chỉ dùng các movieId trong danh sách ứng viên.`,
              },
            ];
      try {
        const result = await this.chat.chat({
          messages,
          tools: [RANK_TOOL],
          toolChoice: { type: 'function', function: { name: RANK_RECOMMENDATIONS_TOOL_NAME } },
          temperature: 0.3,
          maxOutputTokens: 1200,
          timeoutMs: this.config.recommendationAi.timeoutMs,
        });
        model = result.model || model;
        promptTokens = (promptTokens ?? 0) + (result.promptTokens ?? 0) || undefined;
        completionTokens = (completionTokens ?? 0) + (result.completionTokens ?? 0) || undefined;
        const raw =
          result.toolCalls.find((call) => call.name === RANK_RECOMMENDATIONS_TOOL_NAME)?.arguments ?? result.content;
        const items = parseRerankItems(raw, candidateIds);
        return { ok: true, items, model, promptTokens, completionTokens, latencyMs: Date.now() - startedAt };
      } catch (error) {
        lastError = (error as Error).message;
      }
    }
    this.logger.warn(`AI re-rank fell back to hybrid order: ${lastError}`);
    return { ok: false, reason: lastError, model, promptTokens, completionTokens, latencyMs: Date.now() - startedAt };
  }

  /**
   * Re-ranks the top pool of an already-ranked list in `full` mode: cached by surface+caller
   * stamp, single-flight per key, soft-budgeted so a slow provider never blocks the response
   * (the flight keeps running and warms the cache), capped per day when configured, and
   * logged once per attempt. Any failure leaves the hybrid order untouched.
   */
  async rerankRanked(scored: AiRankedMovie[], opts: RerankRankedOptions): Promise<AiRankedMovie[]> {
    const ai = this.config.recommendationAi;
    if (ai.mode !== 'full' || opts.allowLlm === false || !scored.length) return scored;

    const today = new Date().toISOString().slice(0, 10);
    if (this.rerankDay !== today) {
      this.rerankDay = today;
      this.rerankToday = 0;
    }
    if (ai.dailyRerankLimit > 0 && this.rerankToday >= ai.dailyRerankLimit) return scored;

    const pool = scored.slice(0, ai.rerankTopK);
    const key = `${opts.surface}:${opts.cacheKey ?? opts.userId}`;
    const flight = this.rerankFlight(key, async () => {
      if (ai.dailyRerankLimit > 0) this.rerankToday += 1;
      const outcome = await this.rerank({
        surface: opts.surface,
        candidates: pool.map((item) => ({
          movieId: item.movie.id,
          title: item.movie.title,
          genres: item.movie.genres.map((genre) => genre.genre.name),
          releaseYear: item.movie.releaseYear,
          accessType: item.movie.accessType,
          ruleScore: item.score,
          semanticScore: item.semanticScore,
        })),
        tasteContext: buildRerankTasteContext(opts.taste, opts.preferences),
      });
      await this.runLog.record({
        userId: opts.userId,
        surface: opts.surface,
        mode: ai.mode,
        model: outcome.model ?? null,
        candidateCount: pool.length,
        resultCount: outcome.ok ? outcome.items.length : 0,
        latencyMs: outcome.latencyMs,
        promptTokens: outcome.promptTokens ?? null,
        completionTokens: outcome.completionTokens ?? null,
        status: outcome.ok ? RecommendationRunStatus.OK : RecommendationRunStatus.FALLBACK,
        fallbackReason: outcome.ok ? null : outcome.reason,
      });
      return outcome;
    });

    const outcome = await Promise.race([flight, delay(RERANK_SOFT_BUDGET_MS)]);
    if (!outcome?.ok) return scored;

    const byId = new Map(pool.map((item) => [item.movie.id, item]));
    const used = new Set<string>();
    const head: AiRankedMovie[] = [];
    for (const item of [...outcome.items].sort((a, b) => a.rank - b.rank)) {
      const base = byId.get(item.movieId);
      if (!base || used.has(item.movieId)) continue;
      used.add(item.movieId);
      head.push({
        ...base,
        reason: item.reason || base.reason,
        aiMode: 'rerank',
        aiRank: head.length + 1,
        aiModel: outcome.model,
        aiFallback: false,
      });
    }
    return [...head, ...pool.filter((item) => !used.has(item.movie.id)), ...scored.slice(pool.length)];
  }

  /** One in-flight re-rank per key; only successful outcomes are cached (for cacheTtlSeconds). */
  private rerankFlight(key: string, factory: () => Promise<RerankOutcome>): Promise<RerankOutcome> {
    const cached = this.rerankCache.get(key);
    if (cached && Date.now() - cached.at < this.config.recommendationAi.cacheTtlSeconds * 1000) {
      return Promise.resolve(cached.outcome);
    }
    const existing = this.rerankFlights.get(key);
    if (existing) return existing;
    const promise = factory()
      .then((outcome) => {
        if (outcome.ok) this.rerankCache.set(key, { at: Date.now(), outcome });
        this.rerankFlights.delete(key);
        return outcome;
      })
      .catch((error: unknown) => {
        this.rerankFlights.delete(key);
        throw error;
      });
    this.rerankFlights.set(key, promise);
    return promise;
  }

  /** One query enriches candidates with synopsis/projectType and resolves recent-movie titles. */
  private async withSynopsis(
    candidates: RerankCandidateInput[],
    recent: RerankTasteContext['recent'],
  ): Promise<{
    candidates: (RerankCandidateInput & { synopsis: string | null; projectType: MovieProjectType | null })[];
    titles: Map<string, string>;
  }> {
    const fallback = {
      candidates: candidates.map((candidate) => ({ ...candidate, synopsis: null, projectType: null })),
      titles: new Map<string, string>(),
    };
    try {
      const ids = [...new Set([...candidates.map((c) => c.movieId), ...recent.map((r) => r.movieId)])];
      const rows = await this.prisma.movie.findMany({
        where: { id: { in: ids } },
        select: { id: true, title: true, synopsis: true, project: { select: { projectType: true } } },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        candidates: candidates.map((candidate) => {
          const row = byId.get(candidate.movieId);
          return {
            ...candidate,
            synopsis: row?.synopsis ? row.synopsis.slice(0, SYNOPSIS_LIMIT) : null,
            projectType: row?.project?.projectType ?? null,
          };
        }),
        titles: new Map(rows.map((row) => [row.id, row.title])),
      };
    } catch (error) {
      this.logger.warn(`Could not load synopses for AI re-rank: ${(error as Error).message}`);
      return fallback;
    }
  }
}

function delay(ms: number): Promise<null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
  });
}
