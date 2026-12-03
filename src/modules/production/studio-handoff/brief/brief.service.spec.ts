import { BriefService } from './brief.service';

const admin = { fullName: 'Admin Test', email: 'admin@gmail.com' };

function setup() {
  const prisma = {
    user: { findUniqueOrThrow: jest.fn().mockResolvedValue(admin) },
    movieProject: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        ideaDescription: 'Ý tưởng',
        ideaFiles: [],
        movie: {
          title: 'Phim A',
          genres: [],
          episodes: [1, 2].map((episodeNumber) => ({
            episodeNumber,
            title: `Tập ${episodeNumber}`,
            targetDurationSeconds: 60,
            deliveryDeadline: null,
            season: { seasonNumber: 1 },
          })),
        },
      }),
    },
  };
  const storage = { putBuffer: jest.fn().mockResolvedValue(undefined) };
  const service = new BriefService(prisma as never, storage as never, { briefFontPath: null } as never);
  return { service, prisma };
}

describe('BriefService.prepare', () => {
  const context = { senderId: 'admin', offeredFeeVnd: 150_000_000 };

  it('names the Admin changing the studio in the PDF, and leaves the Creators out', async () => {
    const { service, prisma } = setup();
    await service.prepare('p1', { name: 'Studio X', contactName: null }, null, context);
    expect(prisma.user.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'admin' } }));
    const [query] = prisma.movieProject.findUniqueOrThrow.mock.calls[0] as unknown[];
    expect(JSON.stringify(query)).not.toContain('assignedCreator');
  });

  it('stores the brief PDF privately and keeps the fee offered in VND', async () => {
    const { service } = setup();
    const brief = await service.prepare('p1', { name: 'Studio X', contactName: null }, null, context);
    expect(brief.offeredFeeVnd).toBe(150_000_000);
    expect(brief.briefKey).toMatch(/^movies\/p1\/briefs\/.+\.pdf$/);
  });
});
