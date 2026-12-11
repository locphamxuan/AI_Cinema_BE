import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { Actor, bootApp, Row, signIn } from './support/api';
import { readyEpisode, release } from './support/media';
import { fundWallet, registerMember } from './support/members';
import { episodesOf, HANDOFF_FEE_VND, projectInProduction, ProjectDetail, studioOf } from './support/projects';

const PRICE = 10;

interface Ledger extends Row {
  movieId: string;
  studioId: string;
  commissionPercents: number[];
  unlockCount: number;
  netVnd: number;
  commissionVnd: number;
  paidVnd: number;
  balanceVnd: number;
  outstandingVnd: number;
  episodes: (Row & { episodeId: string; commissionVnd: number })[];
  payments: Row[];
}

/**
 * Studio commissions (11/12/2026): a contract signed at the default commission, an episode it delivered unlocked by a
 * member, then the running payable per film and studio the Admin, the studio and the Content Manager read, the Admin's
 * payments (never more than owed), and a refund after a payment that leaves the studio overpaid.
 */
describe('Studio commissions (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: Actor;
  let manager: Actor;
  let otherManager: Actor;
  let studio: Actor;
  let project: ProjectDetail;
  let contractId: string;
  let purchaseId: string;

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
    [admin, manager, otherManager] = await Promise.all([
      signIn(app, 'admin@aicinema.com'),
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
    ]);
    project = await projectInProduction(manager, 1);
    studio = studioOf(project.id);
    const [episode] = episodesOf(project);
    await manager.patch(`/projects/${project.id}`, { synopsis: 'Hãng phim nhận hoa hồng mở khóa tập đầu tiên.' });
    await readyEpisode(manager, otherManager, episode.id, PRICE);
    await release(manager, `/episodes/${episode.id}/publications`, {});
    const signed = await prisma.contract.findFirstOrThrow({ where: { projectId: project.id, status: 'SIGNED' } });
    contractId = signed.id;

    const member = await registerMember(app);
    await fundWallet(app, member.id, PRICE);
    await member.post(`/episodes/${episode.id}/purchase`, {}, 201);
    const access = await prisma.episodeAccess.findFirstOrThrow({ where: { userId: member.id, episodeId: episode.id } });
    purchaseId = access.coinTransactionId!;
  }, 240000);

  afterAll(async () => {
    await prisma.studioPayment.deleteMany({ where: { OR: [{ movieId: project?.id }, { contractId }] } });
    await app.close();
  });

  const ledgerOf = async (actor: Actor, path: string) => {
    const ledgers = await actor.get<Ledger[]>(path);
    const mine = ledgers.find((l) => l.movieId === project.id && l.studioId === project.studio!.id);
    if (!mine) throw new Error('No commission for the studio of the project');
    return mine;
  };
  const adminLedger = () => ledgerOf(admin, '/admin/finance/commissions');

  it('prints the default commission on the contract, with no ceiling in the settings', async () => {
    await expect(manager.get('/contracts/default-commission')).resolves.toEqual({ defaultCommissionPercent: 20 });
    await expect(studio.get('/studio-portal/contracts/default-commission')).resolves.toEqual({
      defaultCommissionPercent: 20,
    });
    const signed = await prisma.contract.findUniqueOrThrow({ where: { id: contractId } });
    expect(signed.commissionPercent).toBe(20);
    await admin.patch('/admin/platform-settings', { defaultCommissionPercent: 101 }, 400);
  });

  it('adds the commission up from the unlock as soon as it is made, for the Admin and the studio alike', async () => {
    const ledger = await adminLedger();
    expect(ledger).toMatchObject({ commissionPercents: [20], unlockCount: 1, paidVnd: 0 });
    expect(ledger.netVnd).toBeGreaterThan(0);
    expect(ledger.commissionVnd).toBe(Math.floor((ledger.netVnd * 20) / 100));
    expect(ledger.outstandingVnd).toBe(ledger.commissionVnd);
    expect(ledger.episodes).toHaveLength(1);

    await expect(ledgerOf(studio, '/studio-portal/finance/commissions')).resolves.toMatchObject({
      commissionVnd: ledger.commissionVnd,
    });
    const summary = await studio.get<{ commission: Row; fixedFees: Row }>('/studio-portal/finance/summary');
    expect(summary.commission.commissionVnd).toBeGreaterThanOrEqual(ledger.commissionVnd);
    expect(summary.fixedFees.payableVnd).toBeGreaterThanOrEqual(HANDOFF_FEE_VND);
    await studio.get('/admin/finance/commissions', 403);
    await manager.get('/admin/finance/commissions', 403);
  });

  it('records commission transfers for a film, never more than owed nor for a studio owed nothing', async () => {
    const { commissionVnd } = await adminLedger();
    const path = `/admin/finance/commissions/${project.id}/payments`;
    const studioId = project.studio!.id;
    await admin.post(path, { ...payment(commissionVnd + 1), studioId }, 400);
    await admin.post(path, payment(1), 400);
    await admin.post(path, { ...payment(1), studioId: '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' }, 400);
    await admin.post(
      '/admin/finance/commissions/7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f/payments',
      { ...payment(1), studioId },
      404,
    );
    await admin.post(path, { ...payment(commissionVnd), studioId }, 201);

    expect(await adminLedger()).toMatchObject({ paidVnd: commissionVnd, balanceVnd: 0, outstandingVnd: 0 });
    await admin.post(path, { ...payment(1), studioId }, 400);
  });

  it('takes a refund after the payment off what the studio is owed next', async () => {
    const before = await adminLedger();
    await admin.post(`/admin/coin-transactions/${purchaseId}/refund`, {}, 201);

    const after = await adminLedger();
    expect(after.netVnd).toBe(0);
    expect(after.commissionVnd).toBe(0);
    expect(after.balanceVnd).toBe(-before.paidVnd);
    expect(after.outstandingVnd).toBe(0);
  });

  it('records the fixed fee as one payable, and shows the studio every payment', async () => {
    const fees =
      await admin.get<(Row & { costVnd: number; commissionPercent: number })[]>('/admin/finance/contract-fees');
    expect(fees.find((f) => f.id === contractId)).toMatchObject({ costVnd: HANDOFF_FEE_VND, commissionPercent: 20 });
    await admin.post(`/admin/finance/contract-fees/${contractId}/payments`, payment(HANDOFF_FEE_VND + 1), 400);
    await admin.post(`/admin/finance/contract-fees/${contractId}/payments`, payment(HANDOFF_FEE_VND / 2), 201);

    const { payments } = await studio.get<{ payments: (Row & { movie: Row | null })[] }>(
      '/studio-portal/finance/payments',
    );
    expect(payments.some((p) => p.movie?.id === project.id)).toBe(true);
  });

  it('gives the project finance to its Content Manager only, cost at the signed value', async () => {
    const finance = await manager.get<{ film: Row; commissions: Ledger[] }>(`/projects/${project.id}/finance`);
    expect(finance.commissions.map((c) => c.studioId)).toContain(project.studio!.id);
    expect(finance.film).toMatchObject({ productionCostVnd: HANDOFF_FEE_VND, costEstimated: false });
    await otherManager.get(`/projects/${project.id}/finance`, 404);

    const report = await admin.get<{ totals: Row; planMonths: Row[]; films: Row[] }>('/admin/finance/films');
    expect(report.films.find((f) => f.movieId === project.id)).toMatchObject({
      productionCostVnd: HANDOFF_FEE_VND,
      commissionVnd: 0,
    });
    expect(Array.isArray(report.planMonths)).toBe(true);
    expect(report.totals.platformProfitVnd).toBe(
      (report.totals.planRevenueVnd as number) + (report.totals.profitVnd as number),
    );
  });
});

const payment = (amountVnd: number) => ({ amountVnd, paidOn: '2026-12-15', reference: 'FT26349123456' });
