import type { AppConfig } from 'src/config/app-config';
import type { ChatClient, ChatResult } from 'src/infrastructure/ai/llm-client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AiRerankerService, parseRerankItems, sanitizeReason, type RerankInput } from './ai-reranker.service';
import type { RecommendationAiLogService } from './recommendation-ai.log.service';
import type { AiRankedMovie } from './recommendation-ai.orchestrator';

const candidate = (movieId: string) => ({
  movieId,
  title: `Phim ${movieId}`,
  genres: ['Drama'],
  releaseYear: 2025,
  accessType: 'FREE',
  ruleScore: 0.8,
});

const input: RerankInput = {
  surface: 'for-you',
  candidates: [candidate('a'), candidate('b')],
  tasteContext: {
    preferredGenres: [{ name: 'Drama', score: 1 }],
    recent: [{ movieId: 'r1', engagement: 'FINISHED' }],
  },
};

function buildService(chat: ChatClient | null, configOverrides: Record<string, unknown> = {}) {
  const prisma = {
    movie: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'a', title: 'Phim a', synopsis: 'x'.repeat(300), project: { projectType: 'FEATURE_FILM' } },
        { id: 'b', title: 'Phim b', synopsis: 'Tóm tắt b', project: { projectType: 'EPISODIC_SERIES' } },
        { id: 'r1', title: 'Phim cũ', synopsis: null, project: null },
      ]),
    },
  };
  const runLog = { record: jest.fn().mockResolvedValue(undefined) };
  const config = {
    support: {},
    recommendationAi: {
      mode: 'full',
      rolloutPercent: 100,
      recallTopK: 120,
      rerankTopK: 15,
      timeoutMs: 3500,
      cacheTtlSeconds: 21600,
      profileTtlSeconds: 86400,
      profileHalfLifeDays: 45,
      mmrLambda: 0.75,
      similarMinScore: 0.65,
      dailyRerankLimit: 0,
      logRetentionDays: 90,
      sweepMs: 600000,
      ...configOverrides,
    },
  } as unknown as AppConfig;
  const service = new AiRerankerService(
    prisma as unknown as PrismaService,
    config,
    runLog as unknown as RecommendationAiLogService,
    chat,
  );
  return { prisma, runLog, service };
}

const toolResult = (items: unknown, extra: Record<string, unknown> = {}) => ({
  content: '',
  toolCalls: [{ name: 'rank_recommendations', arguments: JSON.stringify({ items }) }],
  model: 'gemini-test',
  promptTokens: 120,
  completionTokens: 40,
  ...extra,
});

describe('sanitizeReason / parseRerankItems', () => {
  it('strips urls and control characters and caps at 120 characters', () => {
    expect(sanitizeReason('Hay https://spam.example/x lắm')).toBe('Hay lắm');
    expect(sanitizeReason('[Phim hay](https://x.example)')).toBe('Phim hay');
    expect(sanitizeReason('a'.repeat(200))).toHaveLength(120);
    expect(sanitizeReason(42)).toBe('');
  });

  it('drops unknown ids and duplicate ids/ranks', () => {
    const items = parseRerankItems(
      JSON.stringify({
        items: [
          { movieId: 'a', rank: 1, reason: 'một' },
          { movieId: 'unknown', rank: 2, reason: 'lạ' },
          { movieId: 'b', rank: 1, reason: 'trùng rank' },
          { movieId: 'a', rank: 2, reason: 'trùng id' },
          { movieId: 'b', rank: 2, reason: 'hai' },
        ],
      }),
      new Set(['a', 'b']),
    );
    expect(items).toEqual([
      { movieId: 'a', rank: 1, reason: 'một' },
      { movieId: 'b', rank: 2, reason: 'hai' },
    ]);
  });

  it('throws when nothing valid remains so the caller retries once', () => {
    expect(() => parseRerankItems('không phải json', new Set(['a']))).toThrow(/not valid JSON/);
    expect(() => parseRerankItems(JSON.stringify({ items: [] }), new Set(['a']))).toThrow(/no valid items/);
  });
});

describe('AiRerankerService.rerank', () => {
  it('forces the rank tool with enriched candidates and returns the validated order', async () => {
    const chat = {
      model: 'gemini-test',
      chat: jest.fn().mockResolvedValue(
        toolResult([
          { movieId: 'b', rank: 1, reason: 'Hợp gu của bạn https://spam.example' },
          { movieId: 'a', rank: 2, reason: 'Cũng ổn' },
        ]),
      ),
    };
    const { service } = buildService(chat);

    const outcome = await service.rerank(input);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.items.map((i) => i.movieId)).toEqual(['b', 'a']);
      expect(outcome.items[0].reason).toBe('Hợp gu của bạn');
      expect(outcome.model).toBe('gemini-test');
    }
    const request = (chat.chat.mock.calls as unknown[][])[0][0] as {
      toolChoice: unknown;
      temperature: number;
      timeoutMs: number;
      messages: { content: string }[];
    };
    expect(request.toolChoice).toEqual({ type: 'function', function: { name: 'rank_recommendations' } });
    expect(request.temperature).toBe(0.3);
    expect(request.timeoutMs).toBe(3500);
    const payload = JSON.parse(request.messages[1].content) as {
      candidates: { synopsis: string | null; projectType: string | null }[];
      tasteContext: { recentMovies: { title: string }[] };
    };
    expect(payload.candidates[0].synopsis).toHaveLength(160);
    expect(payload.candidates[0].projectType).toBe('FEATURE_FILM');
    expect(payload.tasteContext.recentMovies).toEqual([{ title: 'Phim cũ', engagement: 'FINISHED' }]);
  });

  it('retries once with a corrective prompt on malformed output', async () => {
    const chat = {
      model: 'gemini-test',
      chat: jest
        .fn()
        .mockResolvedValueOnce({ content: 'không phải json', toolCalls: [], model: 'gemini-test' })
        .mockResolvedValueOnce(toolResult([{ movieId: 'a', rank: 1, reason: 'Ok' }])),
    };
    const { service } = buildService(chat);

    const outcome = await service.rerank(input);

    expect(outcome.ok).toBe(true);
    expect(chat.chat).toHaveBeenCalledTimes(2);
    const second = (chat.chat.mock.calls as unknown[][])[1][0] as { messages: { content: string }[] };
    expect(second.messages.at(-1)!.content).toContain('không đúng định dạng');
  });

  it('returns ok:false after the provider fails twice', async () => {
    const chat = { model: 'gemini-test', chat: jest.fn().mockRejectedValue(new Error('provider down')) };
    const { service } = buildService(chat);

    const outcome = await service.rerank(input);

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toContain('provider down');
    expect(chat.chat).toHaveBeenCalledTimes(2);
  });

  it('returns ok:false without any DB or provider call when the chat client is not configured', async () => {
    const { prisma, service } = buildService(null);

    const outcome = await service.rerank(input);

    expect(outcome.ok).toBe(false);
    expect(prisma.movie.findMany).not.toHaveBeenCalled();
  });
});

describe('AiRerankerService.rerankRanked', () => {
  const ranked = (): AiRankedMovie[] =>
    (['a', 'b'] as const).map((id) => ({
      movie: {
        id,
        title: `Phim ${id}`,
        ageRating: 'P',
        posterUrl: null,
        releaseYear: 2025,
        accessType: 'FREE',
        genres: [{ genre: { name: 'Drama' } }],
      },
      score: 0.8,
      semanticScore: 0.9,
      aiMode: 'semantic' as const,
      aiFallback: false,
    }));
  const taste = {
    seen: new Set<string>(),
    behaviors: new Map([['r1', 'FINISHED' as const]]),
    genre: new Map([['Drama', 2]]),
    positiveGenre: 2,
  };
  const opts = { surface: 'for-you' as const, userId: 'u1', cacheKey: 'k1', taste };

  it('applies the LLM order and reasons, then serves the cache on the next call', async () => {
    const chat = {
      model: 'gemini-test',
      chat: jest.fn().mockResolvedValue(
        toolResult([
          { movieId: 'b', rank: 1, reason: 'Lý do B' },
          { movieId: 'a', rank: 2, reason: 'Lý do A' },
        ]),
      ),
    };
    const { runLog, service } = buildService(chat);

    const first = await service.rerankRanked(ranked(), opts);
    expect(first.map((r) => r.movie.id)).toEqual(['b', 'a']);
    expect(first[0]).toMatchObject({ reason: 'Lý do B', aiMode: 'rerank', aiRank: 1, aiModel: 'gemini-test' });
    expect(runLog.record).toHaveBeenCalledTimes(1);
    expect(runLog.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'OK', resultCount: 2 }));

    const second = await service.rerankRanked(ranked(), opts);
    expect(second.map((r) => r.movie.id)).toEqual(['b', 'a']);
    expect(chat.chat).toHaveBeenCalledTimes(1);
    expect(runLog.record).toHaveBeenCalledTimes(1);
  });

  it('serves the hybrid order unchanged when the provider is too slow (soft budget)', async () => {
    jest.useFakeTimers();
    try {
      const chat: ChatClient = {
        model: 'gemini-test',
        chat: jest.fn(() => new Promise<ChatResult>(() => {})),
      };

      const { service } = buildService(chat);
      const pending = service.rerankRanked(ranked(), opts);
      await jest.advanceTimersByTimeAsync(1500);

      const result = await pending;
      expect(result.map((r) => r.movie.id)).toEqual(['a', 'b']);
      expect(result.every((r) => r.aiMode === 'semantic')).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops calling the provider once the daily re-rank limit is reached', async () => {
    const chat = {
      model: 'gemini-test',
      chat: jest.fn().mockResolvedValue(toolResult([{ movieId: 'a', rank: 1, reason: 'Ok' }])),
    };
    const { service } = buildService(chat, { dailyRerankLimit: 1 });

    await service.rerankRanked(ranked(), opts);
    const second = await service.rerankRanked(ranked(), { ...opts, cacheKey: 'k2' });

    expect(chat.chat).toHaveBeenCalledTimes(1);
    expect(second.map((r) => r.movie.id)).toEqual(['a', 'b']);
    expect(second[0].aiMode).toBe('semantic');
  });

  it('never calls the provider when allowLlm is false', async () => {
    const chat = { model: 'gemini-test', chat: jest.fn() };
    const { service } = buildService(chat);

    const result = await service.rerankRanked(ranked(), { ...opts, allowLlm: false });

    expect(result.map((r) => r.movie.id)).toEqual(['a', 'b']);
    expect(chat.chat).not.toHaveBeenCalled();
  });
});
