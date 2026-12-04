import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { type Actor, bootApp, signIn } from './support/api';
import { HANDOFF_FEE_VND, PROJECT_BUDGET_VND, type ProjectDetail, projectInProduction } from './support/projects';

interface Ledger {
  budgetVnd: number;
  committedVnd: number;
  remainingVnd: number;
  entries: { entryType: string; amountVnd: number; reason: string | null; request: { id: string } | null }[];
}

describe('Production cost in VND (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let otherReviewer: Actor;
  let admin: Actor;
  let project: ProjectDetail;

  beforeAll(async () => {
    app = await bootApp();
    [reviewer, otherReviewer, admin] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'reviewer02@aicinema.com'),
      signIn(app, 'admin@aicinema.com'),
    ]);
    project = await projectInProduction(reviewer, 1);
  });

  afterAll(() => app.close());

  const ledger = () => reviewer.get<Ledger>(`/projects/${project.id}/costs`);

  it('commits the offered fee of the hand-off against the budget', async () => {
    expect(await ledger()).toMatchObject({
      budgetVnd: PROJECT_BUDGET_VND,
      committedVnd: HANDOFF_FEE_VND,
      remainingVnd: PROJECT_BUDGET_VND - HANDOFF_FEE_VND,
    });
  });

  it('locks the budget once the contract is signed (04/12/2026): no new budget nor correction', async () => {
    const entries = `/projects/${project.id}/costs/entries`;
    const before = await ledger();
    await reviewer.post(entries, { entryType: 'ADDITIONAL', amountVnd: 1000, reason: 'x' }, 400);
    await admin.post(entries, { entryType: 'CORRECTION', amountVnd: 1000, reason: 'x' }, 403);
    await otherReviewer.post(entries, { entryType: 'CORRECTION', amountVnd: 1000, reason: 'x' }, 404);
    await reviewer.post(entries, { entryType: 'BUDGET', amountVnd: 1000 }, 409);
    await reviewer.post(entries, { entryType: 'CORRECTION', amountVnd: -10_000_000, reason: 'Bỏ một tập.' }, 409);
    expect(await ledger()).toMatchObject({ budgetVnd: before.budgetVnd, remainingVnd: before.remainingVnd });
  });

  it('records the budget event on the project timeline', async () => {
    const events = await reviewer.get<{ action: string }[]>(`/projects/${project.id}/events`);
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(['COST_BUDGET_SET']));
  });
});
