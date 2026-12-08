import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { PUBLIC_URL_COLUMNS, RebasePublicUrlService, baseOf, likeUnder } from './rebase-public-url.service';

const FROM = 'https://pub-abc.r2.dev';
const TO = 'https://cdn.example.workers.dev';

describe('RebasePublicUrlService', () => {
  const tx = { $executeRawUnsafe: jest.fn().mockResolvedValue(1) };
  const prisma = {
    $queryRawUnsafe: jest.fn(),
    $transaction: jest.fn(async (run: (client: typeof tx) => Promise<void>) => run(tx)),
  };
  const service = new RebasePublicUrlService(prisma as unknown as PrismaService);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$queryRawUnsafe.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('poster_url')
          ? [{ url: `${FROM}/ai-film/posters/a.jpg` }, { url: `${FROM}/ai-film/ep1.mp4` }]
          : [{ url: `${FROM}/public/hls/a/master.m3u8` }],
      ),
    );
  });

  it('only counts on a dry run and flags what the Worker would not serve', async () => {
    const report = await service.run({ from: `${FROM}/`, to: TO, apply: false });

    expect(report.applied).toBe(false);
    expect(report.columns).toHaveLength(PUBLIC_URL_COLUMNS.length);
    expect(report.columns.find((c) => c.column === 'movies.poster_url')).toEqual({
      column: 'movies.poster_url',
      rows: 2,
      unserved: ['ai-film/ep1.mp4'],
    });
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('LIKE $1'), `${FROM}/%`);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rewrites every column in one transaction with bound values', async () => {
    await service.run({ from: FROM, to: `${TO}/`, apply: true });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$executeRawUnsafe).toHaveBeenCalledTimes(PUBLIC_URL_COLUMNS.length);
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith(
      'UPDATE media_assets SET stream_url = $1 || substr(stream_url, $2) WHERE stream_url LIKE $3',
      TO,
      FROM.length + 1,
      `${FROM}/%`,
    );
  });

  it('refuses bad or identical hosts before touching the database', async () => {
    await expect(service.run({ from: 'http://pub-abc.r2.dev', to: TO, apply: true })).rejects.toThrow('--from');
    await expect(service.run({ from: FROM, to: undefined, apply: true })).rejects.toThrow('--to');
    await expect(service.run({ from: FROM, to: `${FROM}/`, apply: true })).rejects.toThrow('the same URL');
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('baseOf / likeUnder', () => {
  it('normalises the base and escapes LIKE wildcards', () => {
    expect(baseOf('https://a.dev/x/', '--from')).toBe('https://a.dev/x');
    expect(() => baseOf('https://a.dev/?q=1', '--from')).toThrow('without query');
    expect(likeUnder('https://a_b.dev/50%')).toBe('https://a\\_b.dev/50\\%/%');
  });
});
