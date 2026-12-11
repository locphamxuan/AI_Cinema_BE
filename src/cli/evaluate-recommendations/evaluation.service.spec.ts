import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { EvaluationService } from './evaluation.service';

const DAY = 24 * 3600 * 1000;
const genreRows = (...names: string[]) => names.map((name) => ({ genre: { name } }));

const candidate = (id: string, genres: string[]) => ({
  id,
  title: `Phim ${id}`,
  ageRating: 'P',
  posterUrl: null,
  releaseYear: 2025,
  genres: genreRows(...genres),
  episodes: [
    {
      isFreeForMember: true,
      status: 'PUBLISHED',
      revisionStartedAt: null,
      approvedMediaAsset: { ingestStatus: 'READY', isSelfHosted: true, streamUrl: 'https://cdn.example/x.m3u8' },
    },
  ],
});

describe('EvaluationService (temporal holdout)', () => {
  it('ranks the held-out movie by earlier signals only: embeddings beat classic here', async () => {
    const now = Date.now();
    const at = (daysAgo: number) => new Date(now - daysAgo * DAY);
    const like = (movieId: string, genres: string[], daysAgo: number) => ({
      userId: 'u1',
      movieId,
      createdAt: at(daysAgo),
      movie: { id: movieId, genres: genreRows(...genres) },
    });
    const prisma = {
      movie: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            candidate('gt', ['Drama']),
            candidate('a', ['Drama']),
            candidate('b', ['Comedy']),
            candidate('d1', ['Drama']),
            candidate('d2', ['Drama']),
            candidate('d3', ['Drama']),
            candidate('d4', ['Drama']),
          ]),
      },
      movieLike: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            like('gt', ['Drama'], 1),
            like('d1', ['Drama'], 2),
            like('d2', ['Drama'], 2),
            like('d3', ['Drama'], 3),
            like('d4', ['Drama'], 3),
          ]),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      savedMovie: { findMany: jest.fn().mockResolvedValue([]) },
      watchProgress: { findMany: jest.fn().mockResolvedValue([]) },
      // Declared Comedy: classic genre matching chases that label, the taste vector stays Drama.
      userGenrePreference: {
        findMany: jest.fn().mockResolvedValue([{ userId: 'u1', genreId: 'g-comedy', updatedAt: at(10) }]),
      },
      genre: { findMany: jest.fn().mockResolvedValue([{ id: 'g-comedy', name: 'Comedy' }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'u1', dateOfBirth: new Date('1990-01-01') }]) },
      $queryRaw: jest.fn().mockImplementation((...args: unknown[]) => {
        const text = Array.isArray(args[0]) ? (args[0] as string[]).join(' ') : (args[0] as { text: string }).text;
        if (text.includes('episode_watch_stats')) {
          return Promise.resolve([{ movieId: 'b', total: BigInt(100) }]);
        }
        if (text.includes('movie_embeddings')) {
          return Promise.resolve([
            { movieId: 'gt', embedding: '[1,0]' },
            { movieId: 'a', embedding: '[1,0]' },
            { movieId: 'b', embedding: '[0,1]' },
            { movieId: 'd1', embedding: '[1,0]' },
            { movieId: 'd2', embedding: '[1,0]' },
            { movieId: 'd3', embedding: '[1,0]' },
            { movieId: 'd4', embedding: '[1,0]' },
          ]);
        }
        return Promise.resolve([]);
      }),
    };
    const config = {
      support: { aiEmbeddingModel: 'embed-model', aiEmbeddingDimensions: 2 },
      recommendationAi: { mmrLambda: 1, profileHalfLifeDays: 45, rerankTopK: 15 },
    } as unknown as AppConfig;
    const service = new EvaluationService(prisma as unknown as PrismaService, config, { rerank: jest.fn() } as never);

    const report = await service.evaluate({ modes: ['classic', 'embeddings'], limit: 10 });

    expect(report.eligibleUsers).toBe(1);
    expect(report.usersEvaluated).toBe(1);
    // Embeddings puts the held-out Drama at rank 1; classic (popularity-driven) ranks it second.
    expect(report.modes.embeddings!.ndcgAt10).toBe(1);
    expect(report.modes.classic!.ndcgAt10).toBeCloseTo(1 / Math.log2(3));
    expect(report.modes.embeddings!.fallbackRate).toBe(0);
  });
});
