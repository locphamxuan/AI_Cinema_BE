import type { AppConfig } from 'src/config/app-config';
import { RecommendationAiOrchestrator, type AiRankedMovie } from './ai/recommendation-ai.orchestrator';
import { RecommendationService } from './recommendation.service';
import { RecommendationResponseDto } from './dto/recommendation.response.dto';

describe('RecommendationService', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    movieLike: { findMany: jest.fn(), groupBy: jest.fn(), count: jest.fn() },
    watchProgress: { findMany: jest.fn(), findFirst: jest.fn() },
    savedMovie: { findMany: jest.fn(), count: jest.fn() },
    movie: { findMany: jest.fn(), findFirst: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const viewingHistory = {
    listForTaste: jest.fn(),
    latestUpdatedAt: jest.fn(),
  };
  const userPreferences = {
    getGenrePreferences: jest.fn(),
  };
  const orchestrator = {
    isEnabledFor: jest.fn().mockReturnValue(false),
    cacheSegment: jest.fn().mockReturnValue('classic'),
    rankForYou: jest.fn().mockResolvedValue(null),
    rankSimilar: jest.fn().mockResolvedValue(null),
    rankAfter: jest.fn().mockResolvedValue(null),
  };
  /** A fresh service per test: results are cached 6 h per member. The orchestrator is stubbed
   * off here so the classic-path tests stay exactly as they were before the AI layer. */
  const newService = () =>
    new RecommendationService(
      prisma as never,
      viewingHistory as never,
      userPreferences as never,
      orchestrator as never,
    );

  const aiConfig = {
    support: { aiMode: 'live', aiEmbeddingModel: 'embed-model', aiEmbeddingDimensions: 2 },
    recommendationAi: { mode: 'embeddings', rolloutPercent: 100, recallTopK: 120, mmrLambda: 1, similarMinScore: 0.65 },
  } as unknown as AppConfig;
  const newAiService = (
    stubs: { getTasteVector: jest.Mock; recallForTaste: jest.Mock; vectorsOf: jest.Mock },
    opts: { mode?: string; rerankRanked?: jest.Mock } = {},
  ) => {
    const config = {
      ...aiConfig,
      recommendationAi: { ...aiConfig.recommendationAi, mode: opts.mode ?? 'embeddings' },
    } as unknown as AppConfig;
    const reranker = { rerankRanked: opts.rerankRanked ?? jest.fn((scored: AiRankedMovie[]) => scored) };
    const ai = new RecommendationAiOrchestrator(
      config,
      { getTasteVector: stubs.getTasteVector } as never,
      { recallForTaste: stubs.recallForTaste, vectorsOf: stubs.vectorsOf } as never,
      reranker as never,
    );
    return new RecommendationService(prisma as never, viewingHistory as never, userPreferences as never, ai);
  };

  const movie = (overrides: Record<string, unknown> = {}) => ({
    id: 'm1',
    title: 'The Last Starlight',
    ageRating: 'P',
    posterUrl: null,
    releaseYear: 2025,
    genres: [{ genre: { name: 'Drama' } }],
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.movieLike.groupBy.mockResolvedValue([]);
    prisma.movieLike.findMany.mockResolvedValue([]);
    viewingHistory.listForTaste.mockResolvedValue([]);
    prisma.movieLike.count.mockResolvedValue(0);
    viewingHistory.latestUpdatedAt.mockResolvedValue(null);
    userPreferences.getGenrePreferences.mockResolvedValue([]);
    prisma.savedMovie.findMany.mockResolvedValue([]);
    prisma.savedMovie.count.mockResolvedValue(0);
  });

  it('returns recommendations for an adult member, age-gated', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([movie()]);
    prisma.$queryRaw.mockResolvedValue([{ movieId: 'm1', total: 100n }]);

    const res = await newService().forYou('u1');
    expect(res[0]).toBeInstanceOf(RecommendationResponseDto);
    expect(res[0].source).toBe('hybrid');
    expect(res[0].movieId).toBe('m1');
  });

  it('filters out T18 films for members who are not 18', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('2010-01-01') });
    prisma.movie.findMany.mockResolvedValue([
      movie({ id: 'm1', ageRating: 'P' }),
      movie({ id: 'm2', ageRating: 'T18' }),
    ]);
    prisma.$queryRaw.mockResolvedValue([
      { movieId: 'm1', total: 100n },
      { movieId: 'm2', total: 50n },
    ]);

    const res = await newService().forYou('u1');
    expect(res.map((r) => r.movieId)).toEqual(['m1']);
  });

  it('includes T18 films for members who are 18 or older', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([
      movie({ id: 'm1', ageRating: 'P' }),
      movie({ id: 'm2', ageRating: 'T18' }),
    ]);
    prisma.$queryRaw.mockResolvedValue([
      { movieId: 'm1', total: 100n },
      { movieId: 'm2', total: 50n },
    ]);

    const res = await newService().forYou('u1');
    expect(res.map((r) => r.movieId).sort()).toEqual(['m1', 'm2']);
  });

  it('scores the genres and the country the member actually watches (BR-68)', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    // The member watched a Vietnamese Drama; m-drama matches both, m-comedy neither.
    viewingHistory.listForTaste.mockResolvedValue([
      {
        positionSeconds: 600,
        durationSeconds: 600,
        completed: true,
        episode: {
          targetDurationSeconds: 600,
          movie: { id: 'seen', genres: [{ genre: { name: 'Drama' } }] },
        },
      },
    ]);
    prisma.movie.findMany.mockResolvedValue([
      movie({ id: 'm-drama', genres: [{ genre: { name: 'Drama' } }] }),
      movie({ id: 'm-comedy', genres: [{ genre: { name: 'Comedy' } }] }),
    ]);

    const res = await newService().forYou('u1');
    expect(res.map((r) => r.movieId)).toEqual(['m-drama', 'm-comedy']);
    expect(res[0].score).toBeGreaterThan(res[1].score);
  });

  it('never recommends what the member already watched or liked', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movieLike.findMany.mockResolvedValue([{ movie: { id: 'm1', genres: [] } }]);
    prisma.movie.findMany.mockResolvedValue([movie({ id: 'm1' }), movie({ id: 'm2' })]);

    const res = await newService().forYou('u1');
    expect(res.map((r) => r.movieId)).toEqual(['m2']);
  });

  it('caches a member result for the TTL window', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([movie()]);
    const service = newService();
    await service.forYou('u1');
    await service.forYou('u1');
    expect(prisma.movie.findMany).toHaveBeenCalledTimes(1);
  });

  it('rescores when the catalog set changes, even without any new interaction', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([movie({ id: 'a' }), movie({ id: 'b' })]);
    const service = newService();
    await service.forYou('u1');

    prisma.movie.findMany.mockResolvedValue([movie({ id: 'a' })]);
    now.mockReturnValue(1_000_000 + 6 * 60 * 1000); // past the 5-minute catalog snapshot, inside the 6 h list cache
    const res = await service.forYou('u1');

    // The catalog stamp changed, so the taste is read and scored again instead of serving the cache.
    expect(prisma.movieLike.findMany).toHaveBeenCalledTimes(2);
    expect(res.map((r) => r.movieId)).toEqual(['a']);
    now.mockRestore();
  });

  it('rescores at once after the member likes or watches something new (audit 2026-11-12)', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([movie()]);
    const service = newService();
    await service.forYou('u1');
    prisma.movieLike.count.mockResolvedValue(1);
    await service.forYou('u1');
    // The taste is read again; the shared catalog snapshot is not.
    expect(prisma.movieLike.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.movie.findMany).toHaveBeenCalledTimes(1);
  });

  it('only names movies with an episode playable from R2 (published, not under revision, film READY and self-hosted)', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([movie()]);
    await newService().trending('u1');
    expect(prisma.movie.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          episodes: {
            some: {
              status: 'PUBLISHED',
              revisionStartedAt: null,
              approvedMediaAsset: { is: { ingestStatus: 'READY', isSelfHosted: true, streamUrl: { not: null } } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
    );
    // The popularity SQL keeps to the same R2-playable episodes.
    const [[strings]] = prisma.$queryRaw.mock.calls as [[string[]]];
    const sql = strings.join('?');
    expect(sql).toContain('"is_self_hosted" = true');
    expect(sql).toContain(`"ingest_status" = 'READY'`);
    expect(sql).toContain('"revision_started_at" IS NULL');
  });

  it('reads saved movies as taste and never suggests them again', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.savedMovie.findMany.mockResolvedValue([{ movie: { id: 'saved', genres: [{ genre: { name: 'Horror' } }] } }]);
    prisma.movie.findMany.mockResolvedValue([
      movie({ id: 'saved', genres: [{ genre: { name: 'Horror' } }] }),
      movie({ id: 'horror', genres: [{ genre: { name: 'Horror' } }] }),
      movie({ id: 'drama', genres: [{ genre: { name: 'Drama' } }] }),
    ]);
    const res = await newService().forYou('u1');
    expect(res.map((r) => r.movieId)).toEqual(['horror', 'drama']);
    expect(res[0].reason).toBe('Hợp gu Horror bạn hay xem hết');
  });

  it('drops T18 from a cached list at once when the birthday changes to under 18', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([movie({ id: 'p' }), movie({ id: 'adult', ageRating: 'T18' })]);
    const service = newService();
    expect((await service.forYou('u1')).map((r) => r.movieId).sort()).toEqual(['adult', 'p']);
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('2012-01-01') });
    expect((await service.forYou('u1')).map((r) => r.movieId)).toEqual(['p']);
  });

  it('drops a movie that left the catalog from a cached list once the catalog is read again', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findMany.mockResolvedValue([movie({ id: 'a' }), movie({ id: 'gone' })]);
    const service = newService();
    expect(await service.forYou('u1')).toHaveLength(2);
    prisma.movie.findMany.mockResolvedValue([movie({ id: 'a' })]);
    now.mockReturnValue(1_000_000 + 6 * 60 * 1000); // past the 5-minute catalog snapshot, inside the 6 h list cache
    expect((await service.forYou('u1')).map((r) => r.movieId)).toEqual(['a']);
    now.mockRestore();
  });

  it('gives two members different picks after the same movie, from their own behaviour', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findFirst.mockResolvedValue({
      id: 't',
      title: 'Phim A',
      genres: [{ genre: { name: 'Drama' } }],
    });
    prisma.movie.findMany.mockResolvedValue([
      movie({
        id: 'drama-action',
        genres: [{ genre: { name: 'Drama' } }, { genre: { name: 'Action' } }],
      }),
      movie({
        id: 'drama-romance',
        genres: [{ genre: { name: 'Drama' } }, { genre: { name: 'Romance' } }],
      }),
    ]);
    const likes = (genre: string) => [{ movie: { id: `liked-${genre}`, genres: [{ genre: { name: genre } }] } }];
    const service = newService();
    prisma.movieLike.findMany.mockResolvedValueOnce(likes('Action'));
    const actionFan = await service.after('t', 'u-action');
    prisma.movieLike.findMany.mockResolvedValueOnce(likes('Romance'));
    const romanceFan = await service.after('t', 'u-romance');
    expect(actionFan[0].movieId).toBe('drama-action');
    expect(romanceFan[0].movieId).toBe('drama-romance');
  });

  it('explains a suggestion by the genre the member watches most', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movieLike.findMany.mockResolvedValue([{ movie: { id: 'seen', genres: [{ genre: { name: 'Drama' } }] } }]);
    prisma.movie.findMany.mockResolvedValue([movie(), movie({ id: 'm2', genres: [] })]);
    const [first, second] = await newService().forYou('u1');
    expect(first.reason).toBe('Hợp gu Drama bạn hay xem hết');
    expect(second.reason).toBe('Đang thịnh hành trên AI Cinema');
  });

  it('suggests after a movie ends: close to it, unseen, with the reason', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    prisma.movie.findFirst.mockResolvedValue({
      id: 't',
      title: 'Phim A',
      genres: [{ genre: { name: 'Drama' } }],
    });
    prisma.movieLike.findMany.mockResolvedValue([{ movie: { id: 'liked', genres: [] } }]);
    prisma.movie.findMany.mockResolvedValue([
      movie({ id: 't' }),
      movie({ id: 'liked' }),
      movie({ id: 'x', genres: [{ genre: { name: 'Action' } }] }),
      movie({ id: 'y' }),
    ]);
    const rows = await newService().after('t', 'u1');
    expect(rows.map((r) => r.movieId)).toEqual(['y', 'x']);
    expect(rows[0]).toMatchObject({ source: 'after', reason: 'Vì bạn vừa xem "Phim A": cùng thể loại Drama' });
    prisma.movie.findFirst.mockResolvedValue(null);
    await expect(newService().after('missing', 'u1')).rejects.toThrow('Movie not found');
  });

  describe('similar', () => {
    const target = { id: 't', genres: [{ genre: { name: 'Drama' } }, { genre: { name: 'Romance' } }] };

    it('ranks similar titles and hides T18 from Members without an adult birth date', async () => {
      prisma.user.findUnique.mockResolvedValue({ dateOfBirth: null });
      prisma.movie.findFirst.mockResolvedValue(target);
      prisma.movie.findMany.mockResolvedValue([
        movie({ id: 't' }),
        movie({ id: 'a' }),
        movie({ id: 'b', genres: [] }),
        movie({ id: 'c', genres: [] }),
        movie({ id: 'd', ageRating: 'T18' }),
      ]);
      const rows = await newService().similar('t', 'u1');
      expect(rows.map((r) => r.movieId)).toEqual(['a']);
      expect(rows[0]).toMatchObject({ source: 'similar', reason: 'Cùng thể loại Drama' });
    });

    it('shows T18 titles to an adult viewer and 404s an unknown movie', async () => {
      prisma.movie.findFirst.mockResolvedValue(target);
      prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
      prisma.movie.findMany.mockResolvedValue([movie({ id: 'd', ageRating: 'T18' })]);
      await expect(newService().similar('t', 'u1')).resolves.toHaveLength(1);
      prisma.movie.findFirst.mockResolvedValue(null);
      await expect(newService().similar('x', 'u1')).rejects.toThrow('Movie not found');
    });
  });

  describe('AI layer (embeddings mode)', () => {
    const stubs = () => ({
      getTasteVector: jest.fn().mockResolvedValue([1, 0]),
      recallForTaste: jest.fn().mockResolvedValue(new Map<string, number>()),
      vectorsOf: jest.fn().mockResolvedValue(new Map<string, number[]>()),
    });

    it('forYou ranks by semantic recall and flags each item', async () => {
      prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
      prisma.movie.findMany.mockResolvedValue([
        movie({ id: 'm1' }),
        movie({ id: 'm2', genres: [{ genre: { name: 'Comedy' } }] }),
      ]);
      const s = stubs();
      s.recallForTaste.mockResolvedValue(new Map([['m2', 0.9]]));

      const res = await newAiService(s).forYou('u1');

      expect(res.map((r) => r.movieId)).toEqual(['m2', 'm1']);
      expect(res[0]).toMatchObject({ aiMode: 'semantic', aiFallback: false });
      expect(res[1].aiFallback).toBe(true);
      expect(res[1].aiMode).toBeUndefined();
    });

    it('forYou surfaces the reranked order, reason and AI fields in full mode', async () => {
      prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
      prisma.movie.findMany.mockResolvedValue([
        movie({ id: 'm1' }),
        movie({ id: 'm2', genres: [{ genre: { name: 'Comedy' } }] }),
      ]);
      const s = stubs();
      s.recallForTaste.mockResolvedValue(new Map([['m2', 0.9]]));
      const rerankRanked = jest.fn((scored: AiRankedMovie[]) =>
        scored.map((item, index) =>
          index === 0
            ? { ...item, reason: 'Lý do AI', aiMode: 'rerank' as const, aiRank: 1, aiModel: 'gemini-test' }
            : item,
        ),
      );

      const res = await newAiService(s, { mode: 'full', rerankRanked }).forYou('u1');

      expect(res[0].movieId).toBe('m2');
      expect(res[0]).toMatchObject({ reason: 'Lý do AI', aiMode: 'rerank', aiRank: 1, aiModel: 'gemini-test' });
    });

    it('forYou falls back to flagged classic scores when there is no taste vector', async () => {
      prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
      prisma.movie.findMany.mockResolvedValue([
        movie({ id: 'm1' }),
        movie({ id: 'm2', genres: [{ genre: { name: 'Comedy' } }] }),
      ]);
      userPreferences.getGenrePreferences.mockResolvedValue([{ genre: 'Drama', score: 1 }]);
      const s = stubs();
      s.getTasteVector.mockResolvedValue(null);

      const res = await newAiService(s).forYou('u1');

      expect(res.map((r) => r.movieId)).toEqual(['m1', 'm2']);
      expect(res.every((r) => r.aiFallback === true)).toBe(true);
    });

    it('similar ranks by cosine to the target vector', async () => {
      prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
      prisma.movie.findFirst.mockResolvedValue({
        id: 't',
        title: 'Target',
        genres: [{ genre: { name: 'Drama' } }],
      });
      prisma.movie.findMany.mockResolvedValue([
        movie({ id: 't' }),
        movie({ id: 'a' }),
        movie({ id: 'b', genres: [{ genre: { name: 'Comedy' } }] }),
      ]);
      const s = stubs();
      s.vectorsOf.mockResolvedValue(
        new Map([
          ['t', [1, 0]],
          ['a', [1, 0]],
          ['b', [1, 0]],
        ]),
      );

      const res = await newAiService(s).similar('t', 'u1');

      expect(res.map((r) => r.movieId)).toEqual(['a', 'b']);
      expect(res[0]).toMatchObject({ aiMode: 'semantic', aiFallback: false, reason: 'Cùng thể loại Drama' });
      expect(res[1].reason).toBe('Cùng vibe với "Target"');
    });

    it('after blends the target and user vectors', async () => {
      prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
      prisma.movie.findFirst.mockResolvedValue({
        id: 't',
        title: 'Phim A',
        genres: [{ genre: { name: 'Drama' } }],
      });
      prisma.movie.findMany.mockResolvedValue([movie({ id: 't' }), movie({ id: 'x' })]);
      const s = stubs();
      s.getTasteVector.mockResolvedValue([0, 1]);
      s.vectorsOf.mockResolvedValue(
        new Map([
          ['t', [1, 0]],
          ['x', [0, 1]],
        ]),
      );

      const res = await newAiService(s).after('t', 'u1');

      expect(res.map((r) => r.movieId)).toEqual(['x']);
      expect(res[0]).toMatchObject({ aiMode: 'semantic', aiFallback: false });
      expect(res[0].score).toBeCloseTo(0.2);
    });
  });

  it('returns trending recommendations ranked by popularity and age-gated for Members', async () => {
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: null });
    prisma.movie.findMany.mockResolvedValue([
      movie({ id: 'm1', ageRating: 'P' }),
      movie({ id: 'm2', ageRating: 'T18' }),
      movie({ id: 'm3', ageRating: 'P' }),
    ]);
    prisma.$queryRaw.mockResolvedValue([
      { movieId: 'm1', total: 10n },
      { movieId: 'm3', total: 100n },
    ]);
    const res = await newService().trending('u1');
    expect(res.map((r) => r.movieId)).toEqual(['m3', 'm1']);
    expect(res[0].source).toBe('trending');
  });
});
