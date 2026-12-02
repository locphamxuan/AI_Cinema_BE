import { paginate, type PaginateQuery } from '@nestarc/pagination';
import { MovieProjectType } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { CatalogService, LISTED_MOVIE, episodeView } from './catalog.service';
import { REVISION_NOTICE, VISIBLE_EPISODE } from './episode-visibility';

jest.mock('@nestarc/pagination', () => ({ paginate: jest.fn() }));

const base = {
  id: 'e1',
  movieId: 'm1',
  seasonId: 's1',
  episodeNumber: 3,
  title: 'Tập 3',
  script: null,
  thumbnailUrl: null,
  status: 'PUBLISHED',
  targetDurationSeconds: 900,
  dueDate: null,
  approvedMediaAssetId: 'a1',
  coinPrice: 12,
  isFreeForMember: true,
  revisionStartedAt: null as Date | null,
  createdAt: new Date(),
  updatedAt: new Date(),
  season: { seasonNumber: 1, title: null, episodes: [{ episodeNumber: 1 }, { episodeNumber: 2 }] },
  approvedMediaAsset: {
    durationSeconds: 600,
    qualities: ['360p', '720p'],
    aiContentLabel: { labelType: 'AI_GENERATED', labelText: 'Phim AI', displayLocation: 'TOP_RIGHT' },
  },
  publications: [{ publishedAt: new Date('2026-10-01') }],
} as unknown as Parameters<typeof episodeView>[0];

describe('Catalog episode view', () => {
  it('shows only the Member free flag', () => {
    expect(episodeView(base)).toMatchObject({ isFreeForMember: true });
    const locked = { ...base, isFreeForMember: false } as typeof base;
    expect(episodeView(locked)).toMatchObject({ isFreeForMember: false });
    expect(episodeView(locked)).not.toHaveProperty('isFreeForGuest');
    expect(episodeView(locked)).not.toHaveProperty('isFreeStarter');
  });

  it('shows a released episode with its label and length', () => {
    expect(episodeView(base)).toMatchObject({
      availability: 'AVAILABLE',
      notice: null,
      durationSeconds: 600,
      aiLabel: { labelType: 'AI_GENERATED' },
    });
  });

  it('shows an episode under revision with the notice, without the old version (BR-56)', () => {
    const view = episodeView({ ...base, revisionStartedAt: new Date() });
    expect(view).toMatchObject({
      availability: 'UNDER_REVISION',
      notice: REVISION_NOTICE,
      durationSeconds: null,
      qualities: [],
      aiLabel: null,
    });
  });
});

describe('Catalog ranking', () => {
  const movie = (id: string, views: number[]) => ({
    id,
    title: id,
    genres: [],
    episodes: views.map((count) => ({ _count: { views: count } })),
  });
  const prisma = { movie: { findMany: jest.fn() } };
  const catalog = new CatalogService(prisma as unknown as PrismaService, {} as PlatformSettingService);

  it('ranks listed movies by the plays of all their episodes, most first', async () => {
    // findMany hands them newest first; a tie keeps that order.
    prisma.movie.findMany.mockResolvedValue([movie('new', [1]), movie('hit', [40, 25]), movie('old', [0, 1])]);

    const ranked = await catalog.ranking();

    expect(ranked.map((m) => [m.id, m.viewCount])).toEqual([
      ['hit', 65],
      ['new', 1],
      ['old', 1],
    ]);
    expect(prisma.movie.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { createdAt: 'desc' } }));
  });

  it('counts hearts as well as plays, each scaled to the top movie', async () => {
    const liked = (id: string, views: number[], likes: number) => ({ ...movie(id, views), _count: { likes } });
    // 'loved' has fewer plays than 'played' but far more hearts: 0.7·0.8 + 0.3·1 > 0.7·1 + 0.3·0.
    prisma.movie.findMany.mockResolvedValue([liked('played', [10], 0), liked('loved', [8], 50)]);

    const ranked = await catalog.ranking();

    expect(ranked.map((m) => [m.id, m.viewCount, m.likeCount])).toEqual([
      ['loved', 8, 50],
      ['played', 10, 0],
    ]);
  });

  it('keeps only the top of the list', async () => {
    prisma.movie.findMany.mockResolvedValue([movie('a', [3]), movie('b', [2]), movie('c', [1])]);
    expect((await catalog.ranking(2)).map((m) => m.id)).toEqual(['a', 'b']);
  });
});

describe('Catalog movie list', () => {
  const paginateMock = paginate as jest.MockedFunction<typeof paginate>;
  const prisma = { movie: {} };
  const service = new CatalogService(prisma as unknown as PrismaService, {} as unknown as PlatformSettingService);
  const QUERY = { path: '', page: 1, limit: 20 } as PaginateQuery;

  it('adds the visible episode count to each card in the one paginated query', async () => {
    paginateMock.mockResolvedValueOnce({
      data: [{ id: 'm1', title: 'Phim', genres: [{ genre: { id: 'g1', name: 'Kinh dị' } }], _count: { episodes: 3 } }],
      meta: { totalItems: 1 },
    } as never);

    const page = await service.listMovies(QUERY);

    expect(page.meta).toEqual({ totalItems: 1 });
    expect(page.data[0]).toMatchObject({ id: 'm1', title: 'Phim', genres: [{ id: 'g1' }], episodeCount: 3 });
    expect(page.data[0]).not.toHaveProperty('_count');
    expect(paginateMock).toHaveBeenCalledTimes(1);
    expect(paginateMock).toHaveBeenCalledWith(
      QUERY,
      prisma.movie,
      expect.objectContaining({
        relations: expect.objectContaining({ _count: { select: { episodes: { where: VISIBLE_EPISODE } } } }),
      }),
    );
  });
});

describe('Catalog movie list filters', () => {
  const paginateMock = paginate as jest.MockedFunction<typeof paginate>;
  const prisma = { movie: {} };
  const service = new CatalogService(prisma as unknown as PrismaService, {} as unknown as PlatformSettingService);
  const QUERY = { path: '', page: 1, limit: 20 } as PaginateQuery;
  const whereOfLastCall = () => (paginateMock.mock.calls.at(-1)?.[2] as { where: unknown }).where;

  beforeEach(() => paginateMock.mockResolvedValue({ data: [], meta: {} } as never));

  it('lists every listed movie when nothing narrows it', async () => {
    await service.listMovies(QUERY);
    expect(whereOfLastCall()).toBe(LISTED_MOVIE);
  });

  it('narrows to one format and one genre while keeping the listing rule', async () => {
    await service.listMovies(QUERY, 'g1', MovieProjectType.MULTI_SEASON);
    expect(whereOfLastCall()).toEqual({
      AND: [
        LISTED_MOVIE,
        { genres: { some: { genreId: 'g1' } } },
        { project: { projectType: MovieProjectType.MULTI_SEASON } },
      ],
    });
  });
});

describe('Catalog episodes of a season', () => {
  const prisma = { movie: { findFirst: jest.fn() }, episode: { findMany: jest.fn() } };
  const service = new CatalogService(prisma as unknown as PrismaService, {} as unknown as PlatformSettingService);

  it.each([0, -1, 2_147_483_648])('refuses ?season=%s with 400 SEASON_NUMBER_INVALID before any query', async (n) => {
    await expect(service.episodes('m1', n)).rejects.toMatchObject({
      response: { details: { reason: 'SEASON_NUMBER_INVALID' } },
    });
    expect(prisma.movie.findFirst).not.toHaveBeenCalled();
  });

  it('filters by a valid season number', async () => {
    prisma.movie.findFirst.mockResolvedValue({ id: 'm1' });
    prisma.episode.findMany.mockResolvedValue([]);
    await service.episodes('m1', 2);
    expect(prisma.episode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ season: { seasonNumber: 2 } }) }),
    );
  });
});
