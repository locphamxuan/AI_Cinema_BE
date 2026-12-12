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
  episodes: (Row & { episodeId: string; commissionVnd: number })[];
}

/**
 * Studio commissions (12/12/2026): a contract signed at the default commission, an episode it delivered unlocked by a
 * member, then the commission per film and studio the Admin, the studio and the Content Manager read, a refund that
 * takes it back, and the contract value the studio earns once the film is approved. Payments are tracked outside.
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
    expect(ledger).toMatchObject({ commissionPercents: [20], unlockCount: 1 });
    expect(ledger.netVnd).toBeGreaterThan(0);
    expect(ledger.commissionVnd).toBe(Math.floor((ledger.netVnd * 20) / 100));
    expect(ledger).not.toHaveProperty('outstandingVnd');
    expect(ledger.episodes).toHaveLength(1);

    await expect(ledgerOf(studio, '/studio-portal/finance/commissions')).resolves.toMatchObject({
      commissionVnd: ledger.commissionVnd,
    });
    const summary = await studio.get<{ commission: Row; contractValue: Row }>('/studio-portal/finance/summary');
    expect(summary.commission.commissionVnd).toBeGreaterThanOrEqual(ledger.commissionVnd);
    expect(summary.contractValue.contracts).toBeGreaterThanOrEqual(1);
    await studio.get('/admin/finance/commissions', 403);
    await manager.get('/admin/finance/commissions', 403);
  });

  it('has no payment to record any more', async () => {
    await admin.post(`/admin/finance/commissions/${project.id}/payments`, { amountVnd: 1 }, 404);
    await admin.get('/admin/finance/contract-fees', 404);
    await studio.get('/studio-portal/finance/payments', 404);
  });

  it('takes the commission back when the unlock is refunded', async () => {
    await admin.post(`/admin/coin-transactions/${purchaseId}/refund`, {}, 201);

    const after = await adminLedger();
    expect(after.netVnd).toBe(0);
    expect(after.commissionVnd).toBe(0);
  });

  it('shows the studio its contract value, earned once every episode of the film is approved', async () => {
    const values = await studio.get<(Row & { valueVnd: number; earned: boolean; totalEpisodes: number })[]>(
      '/studio-portal/finance/contracts',
    );
    expect(values.find((v) => v.id === contractId)).toMatchObject({
      valueVnd: HANDOFF_FEE_VND,
      commissionPercent: 20,
      approvedEpisodes: 1,
      totalEpisodes: 1,
      earned: true,
    });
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
