import { RecommendationIndexStatus } from '@prisma/client';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import {
  buildMovieEmbeddingText,
  movieContentHash,
  MovieEmbeddingService,
  type EmbeddableMovie,
} from './movie-embedding.service';

const MODEL = 'gemini-embedding-001';
const DIMENSIONS = 3;

const movie: EmbeddableMovie = {
  title: 'Căn Hộ 13',
  synopsis: 'Một gia đình chuyển vào căn hộ cũ và nghe thấy tiếng gõ cửa mỗi đêm.',
  releaseYear: 2025,
  projectType: 'FEATURE_FILM',
  genres: ['Kinh dị', 'Tâm lý'],
};

/** Row as `loadMovie` reads it back from Prisma. */
const movieRow = (overrides: Record<string, unknown> = {}) => ({
  title: movie.title,
  synopsis: movie.synopsis,
  releaseYear: movie.releaseYear,
  project: { projectType: movie.projectType },
  genres: movie.genres.map((name) => ({ genre: { name } })),
  ...overrides,
});

type EmbeddingMock = { model: string; dimensions: number; embed: jest.Mock };

function buildService(embeddings: EmbeddingMock | null) {
  const db = {
    movie: { findUnique: jest.fn().mockResolvedValue(movieRow()) },
    movieEmbedding: {
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({}),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const config = {
    support: { aiEmbeddingModel: MODEL, aiEmbeddingDimensions: DIMENSIONS },
  } as unknown as AppConfig;
  const service = new MovieEmbeddingService(db as unknown as PrismaService, config, embeddings);
  return { db, service };
}

const readyRowFor = (value: EmbeddableMovie) => ({
  status: RecommendationIndexStatus.READY,
  contentHash: movieContentHash(buildMovieEmbeddingText(value), MODEL, DIMENSIONS),
  embeddingModel: MODEL,
  dimensions: DIMENSIONS,
  indexedAt: new Date('2026-12-01T00:00:00Z'),
});

describe('buildMovieEmbeddingText', () => {
  it('renders the labelled fields of plan §5.1 in order', () => {
    expect(buildMovieEmbeddingText(movie)).toBe(
      [
        'Tiêu đề: Căn Hộ 13',
        'Thể loại: Kinh dị, Tâm lý',
        'Năm phát hành: 2025',
        'Loại nội dung: FEATURE_FILM',
        `Tóm tắt: ${movie.synopsis}`,
      ].join('\n'),
    );
  });

  it('collapses whitespace and omits absent optional fields', () => {
    expect(buildMovieEmbeddingText({ title: '  Phim\n  Hay  ', genres: [] })).toBe('Tiêu đề: Phim Hay');
  });

  it('truncates the synopsis at 1200 characters', () => {
    const text = buildMovieEmbeddingText({ ...movie, synopsis: `  ${'a\n'.repeat(900)}` });
    const synopsisLine = text.split('\n').at(-1)!;
    expect(synopsisLine).toHaveLength('Tóm tắt: '.length + 1200);
  });
});

describe('movieContentHash', () => {
  it('is stable for the same text/model/dimensions and changes with any of them', () => {
    const text = buildMovieEmbeddingText(movie);
    const hash = movieContentHash(text, MODEL, DIMENSIONS);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(movieContentHash(text, MODEL, DIMENSIONS)).toBe(hash);
    expect(movieContentHash(`${text} mới`, MODEL, DIMENSIONS)).not.toBe(hash);
    expect(movieContentHash(text, 'model-khac', DIMENSIONS)).not.toBe(hash);
    expect(movieContentHash(text, MODEL, DIMENSIONS + 1)).not.toBe(hash);
  });
});

describe('MovieEmbeddingService.indexMovie', () => {
  const embeddings = (): EmbeddingMock => ({
    model: MODEL,
    dimensions: DIMENSIONS,
    embed: jest.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
  });

  it('embeds the built text and upserts the READY row through raw SQL', async () => {
    const client = embeddings();
    const { db, service } = buildService(client);

    await expect(service.indexMovie('m1')).resolves.toBe('indexed');

    expect(client.embed).toHaveBeenCalledWith([buildMovieEmbeddingText(movie)]);
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('does not call the provider when the stored vector is still current', async () => {
    const client = embeddings();
    const { db, service } = buildService(client);
    db.movieEmbedding.findUnique.mockResolvedValue(readyRowFor(movie));

    await expect(service.indexMovie('m1')).resolves.toBe('unchanged');

    expect(client.embed).not.toHaveBeenCalled();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('re-embeds when the movie text changed since the stored vector', async () => {
    const client = embeddings();
    const { db, service } = buildService(client);
    db.movieEmbedding.findUnique.mockResolvedValue(readyRowFor({ ...movie, title: 'Căn Hộ 14' }));

    await expect(service.indexMovie('m1')).resolves.toBe('indexed');
    expect(client.embed).toHaveBeenCalledTimes(1);
  });

  it('reports a missing movie without calling the provider', async () => {
    const client = embeddings();
    const { db, service } = buildService(client);
    db.movie.findUnique.mockResolvedValue(null);

    await expect(service.indexMovie('missing')).resolves.toBe('missing');
    expect(client.embed).not.toHaveBeenCalled();
  });

  it('marks FAILED without a provider call when embedding is not configured', async () => {
    const { db, service } = buildService(null);

    await expect(service.indexMovie('m1')).resolves.toBe('failed');

    expect(db.movieEmbedding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          movieId: 'm1',
          status: RecommendationIndexStatus.FAILED,
          embeddingModel: MODEL,
          dimensions: DIMENSIONS,
        }),
      }),
    );
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('keeps the previous vector and hash when the provider fails', async () => {
    const client = embeddings();
    client.embed.mockRejectedValue(new Error('provider down'));
    const { db, service } = buildService(client);
    db.movieEmbedding.findUnique.mockResolvedValue(readyRowFor({ ...movie, synopsis: 'bản cũ' }));

    await expect(service.indexMovie('m1')).rejects.toThrow('provider down');

    // Only status/error are written: the stored embedding and its hash stay untouched.
    expect(db.movieEmbedding.updateMany).toHaveBeenCalledWith({
      where: { movieId: 'm1' },
      data: { status: RecommendationIndexStatus.FAILED, lastError: 'provider down' },
    });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('rejects a vector with the wrong dimensions and marks the row FAILED', async () => {
    const client = embeddings();
    client.embed.mockResolvedValue([[0.1, 0.2]]);
    const { db, service } = buildService(client);

    await expect(service.indexMovie('m1')).rejects.toThrow(/expected 1 of length 3/);
    expect(db.movieEmbedding.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: RecommendationIndexStatus.FAILED }),
      }),
    );
  });
});
