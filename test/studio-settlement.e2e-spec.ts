import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { previousPeriod, periodOf, periodRange } from 'src/modules/platform/finance/finance-period';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { Actor, bootApp, Row, signIn } from './support/api';
import { readyEpisode, release } from './support/media';
import { fundWallet, registerMember } from './support/members';
import { episodesOf, HANDOFF_FEE_VND, projectInProduction, ProjectDetail, studioOf } from './support/projects';

const PRICE = 10;
const MOVIE_SHARE_VND = 1_000_000n;

interface Line {
  source: 'SVOD' | 'TVOD';
  sharePercent: number;
  netVnd: number;
  studioShareVnd: number;
}
interface Statement extends Row {
  status: string;
  number: string;
  totalDueVnd: number;
  paidVnd: number;
  studio: { id: string };
  lines: Line[];
  adjustments: Row[];
  disputes: Row[];
}

/**
 * Studio revenue sharing (BR-109 → BR-113): a contract signed with shares, an episode unlocked and watched on the
 * Monthly plan in the month just over, then the Admin works the month out and finalizes it, the studio disputes and
 * acknowledges it, and the Admin records what was transferred. The month's rows are removed afterwards so the suite
 * can run again on the same database.
 */
describe('Studio revenue sharing (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: Actor;
  let manager: Actor;
  let otherManager: Actor;
  let studio: Actor;
  let project: ProjectDetail;
  let contractId: string;
  let statement: Statement;
  const period = previousPeriod(new Date());
  const midMonth = new Date(periodRange(period).from.getTime() + 10 * 24 * 3600 * 1000);

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
    [admin, manager, otherManager] = await Promise.all([
      signIn(app, 'admin@aicinema.com'),
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
    ]);
    await clearPeriod();
    project = await projectInProduction(manager, 1);
    studio = studioOf(project.id);
    const [episode] = episodesOf(project);
    await manager.patch(`/projects/${project.id}`, {
      synopsis: 'Hãng phim nhận phần chia doanh thu của tập đầu tiên.',
    });
    await readyEpisode(manager, otherManager, episode.id, PRICE);
    await release(manager, `/episodes/${episode.id}/publications`, {});
    const signed = await prisma.contract.findFirstOrThrow({ where: { projectId: project.id, status: 'SIGNED' } });
    contractId = signed.id;

    // One unlock and one Monthly-plan session of the month just over, and the film's BR-48 share of that month.
    const member = await registerMember(app);
    await fundWallet(app, member.id, PRICE);
    await member.post(`/episodes/${episode.id}/purchase`, {}, 201);
    const access = await prisma.episodeAccess.findFirstOrThrow({ where: { userId: member.id, episodeId: episode.id } });
    await prisma.coinTransaction.update({ where: { id: access.coinTransactionId! }, data: { createdAt: midMonth } });
    const approved = await prisma.episode.findUniqueOrThrow({ where: { id: episode.id } });
    await prisma.streamingSession.create({
      data: {
        userId: member.id,
        episodeId: episode.id,
        mediaAssetId: approved.approvedMediaAssetId!,
        accessType: 'SUBSCRIPTION',
        status: 'ENDED',
        totalWatchedSeconds: 600,
        startedAt: midMonth,
      },
    });
    await prisma.revenueAllocation.create({
      data: {
        period,
        movieId: project.id,
        movieWatchSeconds: 600n,
        totalWatchSeconds: 1200n,
        monthlyPoolVnd: 2n * MOVIE_SHARE_VND,
        allocatedVnd: MOVIE_SHARE_VND,
      },
    });
  }, 240000);

  afterAll(async () => {
    await clearPeriod();
    await prisma.revenueAllocation.deleteMany({ where: { period, movieId: project?.id } });
    await app.close();
  });

  /** The month's settlement rows, so a rerun finds the month open again. */
  async function clearPeriod() {
    const ids = (await prisma.studioStatement.findMany({ where: { period }, select: { id: true } })).map((s) => s.id);
    await prisma.studioPayment.deleteMany({ where: { statementId: { in: ids } } });
    await prisma.studioStatement.deleteMany({ where: { id: { in: ids } } });
    await prisma.settlementPeriod.deleteMany({ where: { period } });
  }

  const ownStatement = async () => {
    const list = await admin.get<Statement[]>(`/admin/finance/settlements/${period}/statements`);
    const mine = list.find((s) => s.studio.id === project.studio!.id);
    if (!mine) throw new Error('No statement for the studio of the project');
    return admin.get<Statement>(`/admin/finance/statements/${mine.id}`);
  };

  it('prints the shares on the contract and keeps the defaults within the ceilings', async () => {
    const limits = await manager.get<Row>('/contracts/share-limits');
    expect(limits).toMatchObject({ defaults: { svodSharePercent: 20 }, max: { svodSharePercent: 50 } });
    await studio.get('/studio-portal/contracts/share-limits');
    const signed = await prisma.contract.findUniqueOrThrow({ where: { id: contractId } });
    expect(signed).toMatchObject({ svodSharePercent: 20, tvodSharePercent: 20 });
    await admin.patch('/admin/platform-settings', { defaultSvodSharePercent: 40, maxSvodSharePercent: 30 }, 400);
  });

  it('works out the month just over, never the running one', async () => {
    await admin.post(`/admin/finance/settlements/${periodOf(new Date())}/recalculate`, {}, 409);
    await admin.post('/admin/finance/settlements/2026-13/finalize', {}, 400);
    const { statements } = await admin.post<{ statements: number }>(
      `/admin/finance/settlements/${period}/recalculate`,
      {},
      200,
    );
    expect(statements).toBeGreaterThanOrEqual(1);
    statement = await ownStatement();
    const svod = statement.lines.find((l) => l.source === 'SVOD');
    const tvod = statement.lines.find((l) => l.source === 'TVOD');
    expect(svod).toMatchObject({ sharePercent: 20, netVnd: Number(MOVIE_SHARE_VND), studioShareVnd: 200_000 });
    expect(tvod?.sharePercent).toBe(20);
    expect(tvod!.studioShareVnd).toBe(Math.floor(tvod!.netVnd / 5));
    const { periods } = await admin.get<{ periods: Row[] }>('/admin/finance/settlements');
    expect(periods.find((p) => p.period === period)).toMatchObject({ status: 'DRAFT' });
  });

  it('lets the Admin adjust a draft and take the adjustment back', async () => {
    const studioId = project.studio!.id;
    const path = `/admin/finance/settlements/${period}/adjustments`;
    await admin.post(path, { studioId, amountVnd: 0, reason: 'Không hợp lệ' }, 400);
    const added = await admin.post(path, { studioId, amountVnd: -50_000, reason: 'Trừ phần thưởng khuyến mãi' }, 201);
    expect((await ownStatement()).totalDueVnd).toBe(statement.totalDueVnd - 50_000);
    await admin.call('delete', `/admin/finance/adjustments/${added.id}`, undefined, 204);
    await admin.post(path, { studioId, amountVnd: 100_000, reason: 'Bù phần chia tháng trước' }, 201);
    statement = await ownStatement();
    expect(statement.adjustments).toHaveLength(1);
  });

  it('keeps a draft from the studio and from payments', async () => {
    await studio.get(`/studio-portal/finance/statements/${statement.id}`, 404);
    await admin.post(`/admin/finance/statements/${statement.id}/payments`, payment(1000), 409);
  });

  it('finalizes the month once, then it never changes', async () => {
    await admin.post(`/admin/finance/settlements/${period}/finalize`, {}, 200);
    await admin.post(`/admin/finance/settlements/${period}/finalize`, {}, 409);
    await admin.post(`/admin/finance/settlements/${period}/recalculate`, {}, 409);
    const path = `/admin/finance/settlements/${period}/adjustments`;
    await admin.post(path, { studioId: project.studio!.id, amountVnd: 1000, reason: 'Sau khi chốt' }, 409);
    expect((await ownStatement()).status).toBe('FINALIZED');
  });

  it('shows the studio its statement and the PDF, and takes a dispute then an acknowledgement', async () => {
    const summary = await studio.get<Row>('/studio-portal/finance/summary');
    expect(summary).toMatchObject({ awaitingAcknowledgement: expect.any(Number), disputed: expect.any(Number) });
    const list = await studio.get<Row[]>('/studio-portal/finance/statements');
    expect(list.map((s) => s.id)).toContain(statement.id);
    const pdf = await studio.download(`/studio-portal/finance/statements/${statement.id}/pdf`);
    expect(pdf.type).toContain('application/pdf');

    const disputes = `/studio-portal/finance/statements/${statement.id}/disputes`;
    await studio.post(disputes, { reason: 'ngắn' }, 400);
    const dispute = await studio.post(disputes, { reason: 'Số giây xem của tập 1 thấp hơn số liệu của hãng.' }, 201);
    await studio.post(disputes, { reason: 'Khiếu nại lần thứ hai cùng bảng kê.' }, 409);
    await admin.post(`/admin/finance/statements/${statement.id}/payments`, payment(1000), 409);

    await admin.post(
      `/admin/finance/disputes/${dispute.id}/resolve`,
      { response: 'Đã kiểm tra lại, số liệu đúng.' },
      200,
    );
    await admin.post(`/admin/finance/disputes/${dispute.id}/resolve`, { response: 'Trả lời lần hai.' }, 409);
    await studio.post(`/studio-portal/finance/statements/${statement.id}/acknowledge`, {}, 200);
    await studio.post(`/studio-portal/finance/statements/${statement.id}/acknowledge`, {}, 409);
    expect((await ownStatement()).status).toBe('ACKNOWLEDGED');
  });

  it('records transfers of revenue share and of the fixed fee, never more than owed', async () => {
    const owed = statement.totalDueVnd;
    await admin.post(`/admin/finance/statements/${statement.id}/payments`, payment(owed + 1), 400);
    await admin.post(`/admin/finance/statements/${statement.id}/payments`, payment(owed), 201);
    expect((await ownStatement()).paidVnd).toBe(owed);

    const fees = await admin.get<(Row & { costVnd: number; outstandingVnd: number })[]>('/admin/finance/contract-fees');
    expect(fees.find((f) => f.id === contractId)).toMatchObject({ costVnd: HANDOFF_FEE_VND });
    await admin.post(`/admin/finance/contract-fees/${contractId}/payments`, payment(HANDOFF_FEE_VND + 1), 400);
    await admin.post(`/admin/finance/contract-fees/${contractId}/payments`, payment(HANDOFF_FEE_VND / 2), 201);

    const { payments } = await studio.get<{ payments: Row[] }>('/studio-portal/finance/payments');
    expect(payments.length).toBeGreaterThanOrEqual(2);
    await prisma.studioPayment.deleteMany({ where: { contractId } });
  });

  it('gives the project finance to its Content Manager only and counts the share in the profit', async () => {
    const finance = await manager.get<{ months: Row[] }>(`/projects/${project.id}/finance`);
    expect(finance.months.length).toBeGreaterThanOrEqual(1);
    await otherManager.get(`/projects/${project.id}/finance`, 404);
    await studio.get('/admin/finance/settlements', 403);
    const { films } = await admin.get<{ films: (Row & { movieId: string; studioShareVnd: number })[] }>(
      '/admin/finance/films',
    );
    expect(films.find((f) => f.movieId === project.id)?.studioShareVnd).toBeGreaterThan(0);
  });
});

const payment = (amountVnd: number) => ({ amountVnd, paidOn: '2026-12-15', reference: 'FT26349123456' });
