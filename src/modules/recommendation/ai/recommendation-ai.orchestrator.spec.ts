import type { AppConfig } from 'src/config/app-config';
import type { CandidateMovie } from '../recommendation-catalog';
import type { Taste } from '../recommendation-taste';
import { RecommendationAiOrchestrator, rolloutBucket } from './recommendation-ai.orchestrator';
import type { SemanticRecallService } from './semantic-recall.service';
import type { TasteProfileService } from './taste-profile.service';

const EMPTY_TASTE: Taste = { seen: new Set(), behaviors: new Map(), genre: new Map(), positiveGenre: 0 };

const movie = (id: string, genres: string[] = [], overrides: Partial<CandidateMovie> = {}): CandidateMovie => ({
  id,
  title: `Phim ${id}`,
  ageRating: 'P',
  posterUrl: null,
  releaseYear: null,
  accessType: 'FREE',
  genres: genres.map((name) => ({ genre: { name } })),
  ...overrides,
});

function buildOrchestrator(
  overrides: {
    mode?: string;
    aiMode?: string;
    rolloutPercent?: number;
    mmrLambda?: number;
    similarMinScore?: number;
  } = {},
) {
  const tasteProfiles = { getTasteVector: jest.fn().mockResolvedValue(null) };
  const recall = {
    recallForTaste: jest.fn().mockResolvedValue(new Map<string, number>()),
    vectorsOf: jest.fn().mockResolvedValue(new Map<string, number[]>()),
  };
  const reranker = {
    rerankRanked: jest.fn((scored: unknown[]) => scored),
  };
  const config = {
    support: { aiMode: overrides.aiMode ?? 'live' },
    recommendationAi: {
      mode: overrides.mode ?? 'embeddings',
      rolloutPercent: overrides.rolloutPercent ?? 100,
      recallTopK: 120,
      mmrLambda: overrides.mmrLambda ?? 1,
      similarMinScore: overrides.similarMinScore ?? 0.65,
    },
  } as unknown as AppConfig;
  const orchestrator = new RecommendationAiOrchestrator(
    config,
    tasteProfiles as unknown as TasteProfileService,
    recall as unknown as SemanticRecallService,
    reranker as never,
  );
  return { tasteProfiles, recall, reranker, orchestrator };
}

describe('gating', () => {
  it('is off by mode, by the global AI kill switch, and outside the rollout', () => {
    expect(buildOrchestrator({ mode: 'off' }).orchestrator.isEnabledFor('u1')).toBe(false);
    expect(buildOrchestrator({ aiMode: 'disabled' }).orchestrator.isEnabledFor('u1')).toBe(false);
    expect(buildOrchestrator({ rolloutPercent: 0 }).orchestrator.isEnabledFor('u1')).toBe(false);
    expect(buildOrchestrator({ rolloutPercent: 100 }).orchestrator.isEnabledFor('u1')).toBe(true);
  });

  it('buckets members stably in 0..99', () => {
    const bucket = rolloutBucket('member-1');
    expect(bucket).toBe(rolloutBucket('member-1'));
    expect(bucket).toBeGreaterThanOrEqual(0);
    expect(bucket).toBeLessThan(100);
  });
});

describe('rankForYou', () => {
  const input = () => ({
    userId: 'u1',
    adult: true,
    candidates: [movie('m1', ['Drama']), movie('m2', ['Comedy'])],
    taste: EMPTY_TASTE,
    preferences: new Map<string, number>(),
    popularity: new Map<string, number>(),
  });

  it('scores recalled movies semantically and the rest classically, flagged per item', async () => {
    const { tasteProfiles, recall, orchestrator } = buildOrchestrator();
    tasteProfiles.getTasteVector.mockResolvedValue([1, 0]);
    recall.recallForTaste.mockResolvedValue(new Map([['m2', 0.9]]));

    const ranked = await orchestrator.rankForYou(input());

    expect(ranked!.map((r) => r.movie.id)).toEqual(['m2', 'm1']);
    expect(ranked![0]).toMatchObject({ semanticScore: 0.9, aiFallback: false });
    expect(ranked![1].aiFallback).toBe(true);
    expect(ranked![1].semanticScore).toBeUndefined();
  });

  it('falls back to classic genre scores (flagged) when there is no taste vector', async () => {
    const { orchestrator } = buildOrchestrator();
    const ranked = await orchestrator.rankForYou({
      ...input(),
      preferences: new Map([['Drama', 1]]),
    });

    expect(ranked!.map((r) => r.movie.id)).toEqual(['m1', 'm2']);
    expect(ranked!.every((r) => r.aiFallback)).toBe(true);
    expect(ranked![0].score).toBeGreaterThan(ranked![1].score);
  });

  it('falls back instead of throwing when recall fails', async () => {
    const { tasteProfiles, recall, orchestrator } = buildOrchestrator();
    tasteProfiles.getTasteVector.mockResolvedValue([1, 0]);
    recall.recallForTaste.mockRejectedValue(new Error('relation does not exist'));

    const ranked = await orchestrator.rankForYou(input());

    expect(ranked).not.toBeNull();
    expect(ranked!.every((r) => r.aiFallback)).toBe(true);
  });

  it('returns null when disabled so the caller runs the untouched classic path', async () => {
    const { orchestrator } = buildOrchestrator({ mode: 'off' });
    await expect(orchestrator.rankForYou(input())).resolves.toBeNull();
  });

  it('delegates to the LLM re-ranker in full mode (Phase 5)', async () => {
    const { tasteProfiles, recall, reranker, orchestrator } = buildOrchestrator({ mode: 'full' });
    tasteProfiles.getTasteVector.mockResolvedValue([1, 0]);
    recall.recallForTaste.mockResolvedValue(new Map([['m2', 0.9]]));
    reranker.rerankRanked.mockImplementation((scored: { movie: { id: string } }[]) =>
      [...scored].reverse().map((item, index) => ({ ...item, aiMode: 'rerank' as const, aiRank: index + 1 })),
    );

    const ranked = await orchestrator.rankForYou(input());

    expect(reranker.rerankRanked).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ surface: 'for-you', userId: 'u1' }),
    );
    expect(ranked![0].movie.id).toBe('m1');
    expect(ranked![0].aiMode).toBe('rerank');
  });

  it('diversifies the top pool with MMR', async () => {
    const { tasteProfiles, recall, orchestrator } = buildOrchestrator({ mmrLambda: 0.75 });
    tasteProfiles.getTasteVector.mockResolvedValue([1, 0]);
    recall.recallForTaste.mockResolvedValue(
      new Map([
        ['a', 0.9],
        ['b', 0.85],
        ['c', 0.8],
      ]),
    );
    recall.vectorsOf.mockResolvedValue(
      new Map([
        ['a', [1, 0]],
        ['b', [1, 0]],
        ['c', [0, 1]],
      ]),
    );

    const ranked = await orchestrator.rankForYou({
      ...input(),
      candidates: [movie('a'), movie('b'), movie('c')],
    });

    expect(ranked!.map((r) => r.movie.id)).toEqual(['a', 'c', 'b']);
  });
});

describe('rankSimilar', () => {
  const input = () => ({
    viewerId: 'u1',
    targetId: 't1',
    targetTitle: 'Target',
    targetGenres: ['Drama'],
    candidates: [movie('a', ['Drama']), movie('b', ['Comedy']), movie('c', ['Comedy']), movie('d', ['Drama'])],
    popularity: new Map<string, number>(),
  });

  it('admits above-threshold cosine without shared genres, and shared genres below it', async () => {
    const { recall, orchestrator } = buildOrchestrator();
    recall.vectorsOf.mockResolvedValue(
      new Map([
        ['t1', [1, 0]],
        ['a', [1, 0]],
        ['b', [0.9, 0.4359]],
        ['c', [0, 1]],
        ['d', [0, 1]],
      ]),
    );

    const ranked = await orchestrator.rankSimilar(input());

    expect(ranked!.map((r) => r.movie.id)).toEqual(['a', 'b', 'd']);
    expect(ranked![1].reason).toBe('Cùng vibe với "Target"');
    expect(ranked!.every((r) => !r.aiFallback)).toBe(true);
  });

  it('returns null when the target has no vector so the caller keeps Jaccard', async () => {
    const { recall, orchestrator } = buildOrchestrator();
    recall.vectorsOf.mockResolvedValue(new Map([['a', [1, 0]]]));

    await expect(orchestrator.rankSimilar(input())).resolves.toBeNull();
  });
});

describe('rankAfter', () => {
  it('blends target and user cosine; movies without a vector fall back per item', async () => {
    const { tasteProfiles, recall, orchestrator } = buildOrchestrator();
    tasteProfiles.getTasteVector.mockResolvedValue([0, 1]);
    recall.vectorsOf.mockResolvedValue(
      new Map([
        ['t1', [1, 0]],
        ['x', [1, 0]],
        ['y', [0, 1]],
      ]),
    );

    const ranked = await orchestrator.rankAfter({
      userId: 'u1',
      target: { id: 't1', title: 'Target', genres: [{ genre: { name: 'Drama' } }] },
      candidates: [movie('x', ['Drama']), movie('y', ['Drama']), movie('z', ['Drama'])],
      taste: EMPTY_TASTE,
      popularity: new Map(),
    });

    const byId = new Map(ranked!.map((r) => [r.movie.id, r]));
    expect(byId.get('x')!.aiFallback).toBe(false);
    expect(byId.get('y')!.aiFallback).toBe(false);
    expect(byId.get('z')!.aiFallback).toBe(true);
    // x: 0.5 * (0.6*1 + 0.4*0) = 0.3; y: 0.5 * (0.6*0 + 0.4*1) = 0.2 (taste/popularity are zero).
    expect(byId.get('x')!.score).toBeCloseTo(0.3);
    expect(byId.get('y')!.score).toBeCloseTo(0.2);
  });

  it('returns null when neither target nor user has a vector', async () => {
    const { tasteProfiles, recall, orchestrator } = buildOrchestrator();
    tasteProfiles.getTasteVector.mockResolvedValue(null);
    recall.vectorsOf.mockResolvedValue(new Map());

    await expect(
      orchestrator.rankAfter({
        userId: 'u1',
        target: { id: 't1', title: 'Target', genres: [] },
        candidates: [movie('x')],
        taste: EMPTY_TASTE,
        popularity: new Map(),
      }),
    ).resolves.toBeNull();
  });
});
