import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Actor, bootApp, signIn } from './support/api';

let registered = 0;

/** MF-5, Admin only: profit per movie (BR-48 plan share included). */
describe('Finance (e2e)', () => {
  let app: INestApplication<App>;
  let admin: Actor;

  beforeAll(async () => {
    app = await bootApp();
    admin = await signIn(app, 'admin@aicinema.com');
  }, 120000);

  afterAll(() => app.close());

  it('reads the profit of every movie and the Monthly plan as the platform revenue, with no BR-48 split', async () => {
    const body = await admin.get<{
      totals: {
        productionCostVnd: number;
        revenueVnd: number;
        planRevenueVnd: number;
        platformProfitVnd: number;
        profitVnd: number;
      };
      planMonths: { period: string; revenueVnd: number }[];
      films: { profitVnd: number }[];
    }>('/admin/finance/films');
    expect(body.totals.productionCostVnd).toEqual(expect.any(Number));
    expect(body.totals.revenueVnd).toEqual(expect.any(Number));
    expect(body.totals.platformProfitVnd).toBe(body.totals.planRevenueVnd + body.totals.profitVnd);
    expect(body.planMonths.every((m) => /^\d{4}-\d{2}$/.test(m.period))).toBe(true);
    expect(Array.isArray(body.films)).toBe(true);
    await admin.post('/admin/finance/revenue-allocations/2026-01/run', {}, 404);
  });

  it('keeps finance routes away from a Member', async () => {
    const { actor } = await newMember(app);
    await actor.get('/admin/finance/films', 403);
  });
});

async function newMember(app: INestApplication<App>) {
  registered += 1;
  const email = `finance-${Date.now()}-${registered}@aicinema.test`;
  const password = 'Member@123';
  const server = app.getHttpServer();
  await request(server)
    .post('/api/auth/register')
    .send({ email, password, fullName: 'Thành viên e2e', dateOfBirth: '2000-01-01', acceptedTerms: true })
    .expect(201);
  const login = await request(server).post('/api/auth/login').send({ email, password }).expect(200);
  const body = login.body as { accessToken: string; refreshToken: string; user: { id: string } };
  return { actor: new Actor(app, body.accessToken, body.user.id), refreshToken: body.refreshToken, email, password };
}
