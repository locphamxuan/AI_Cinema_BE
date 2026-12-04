import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AiAnswerLogService } from './ai-answer-log.service';

function build() {
  const prisma = { $queryRaw: jest.fn() };
  const service = new AiAnswerLogService(prisma as unknown as PrismaService);
  return { service, prisma };
}

describe('AiAnswerLogService.summary', () => {
  it('turns the SQL counters into numbers, with no rating counts (04/12/2026)', async () => {
    const { service, prisma } = build();
    prisma.$queryRaw.mockResolvedValue([{ total: 10n, handed_off: 3n, avg_rating: 4.5 }]);
    await expect(service.summary()).resolves.toEqual({
      totalAnswers: 10,
      handedOffToStaff: 3,
      averageSatisfaction: 4.5,
    });
  });
});
