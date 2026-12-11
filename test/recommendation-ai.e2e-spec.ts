import { INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types';
import { AppModule } from 'src/app.module';
import { configureApp } from 'src/app.setup';
import { CHAT_CLIENT, type ChatClient, type ChatRequest, type ChatResult } from 'src/infrastructure/ai/llm-client';
import { RANK_RECOMMENDATIONS_TOOL_NAME } from 'src/modules/recommendation/ai/ai-reranker.prompt';
import { type Actor, signIn } from './support/api';
import { readyEpisode, release } from './support/media';
import { registerMember } from './support/members';
import { episodesOf, projectInProduction, type ProjectDetail } from './support/projects';
import { HashingEmbeddingClient } from './support/hashing-embedding.client';
import { withTestDoubles } from './support/test-doubles';

/** A chat model that ranks the candidates it is given in the order it reads them, each with a reason. */
class RankingChat implements ChatClient {
  readonly model = 'e2e-ranker';
  calls = 0;

  chat(request: ChatRequest): Promise<ChatResult> {
    this.calls += 1;
    const prompt = JSON.parse(request.messages[1].content ?? '{}') as { candidates: { movieId: string }[] };
    const items = prompt.candidates.map((c, i) => ({
      movieId: c.movieId,
      rank: i + 1,
      reason: 'Hợp với gu xem gần đây',
    }));
    return Promise.resolve({
      content: '',
      model: this.model,
      promptTokens: 120,
      completionTokens: 40,
      toolCalls: [{ id: 'call-1', name: RANK_RECOMMENDATIONS_TOOL_NAME, arguments: JSON.stringify({ items }) }],
    });
  }
}

interface Recommendation {
  movieId: string;
  source: string;
  reason: string;
  aiMode?: string;
  aiModel?: string;
}

const restoreEnv = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 40; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
};

/**
 * The AI recommendation layer in `full` mode (embeddings + LLM re-rank), with the hashing embedding double and a
 * ranking chat double: the Admin reindexes the catalog and reads the status and runs; a member gets semantic and
 * re-ranked picks. The mode is set only while this app boots, so the other suites keep the classic ranking.
 */
describe('AI recommendations (e2e)', () => {
  let app: INestApplication<App>;
  let admin: Actor;
  let member: Actor;
  let project: ProjectDetail;
  const chat = new RankingChat();

  beforeAll(async () => {
    // The vectors carry the model of the hashing double, so the config names that model for them to count as fresh.
    const previous = { mode: process.env.RECOMMENDATION_AI_MODE, model: process.env.AI_EMBEDDING_MODEL };
    process.env.RECOMMENDATION_AI_MODE = 'full';
    process.env.AI_EMBEDDING_MODEL = new HashingEmbeddingClient(1).model;
    try {
      const moduleRef = await withTestDoubles(Test.createTestingModule({ imports: [AppModule] }))
        .overrideProvider(CHAT_CLIENT)
        .useValue(chat)
        .compile();
      app = moduleRef.createNestApplication<INestApplication<App>>();
      configureApp(app);
      await app.init();
    } finally {
      restoreEnv('RECOMMENDATION_AI_MODE', previous.mode);
      restoreEnv('AI_EMBEDDING_MODEL', previous.model);
    }
    const [reviewer, creator] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
    ]);
    admin = await signIn(app, 'admin@aicinema.com');
    // Two films: the member watches the first to the end, which shapes the taste the second is ranked against.
    const projects: ProjectDetail[] = [];
    for (const synopsis of [
      'Một thám tử trẻ lần theo dấu vết trong thành phố mưa.',
      'Hai chị em đi tìm người cha mất tích giữa mùa lũ.',
    ]) {
      const next = await projectInProduction(reviewer, 1);
      await reviewer.patch(`/projects/${next.id}`, { synopsis });
      await readyEpisode(reviewer, creator, episodesOf(next)[0].id, 10, { isFreeForMember: true });
      await release(reviewer, `/episodes/${episodesOf(next)[0].id}/publications`, {});
      projects.push(next);
    }
    [project] = projects;
    member = await registerMember(app);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    try {
      const episodeId = episodesOf(project)[0].id;
      await prisma.watchProgress.create({
        data: { userId: member.id, episodeId, positionSeconds: 600, durationSeconds: 600, completed: true },
      });
    } finally {
      await prisma.$disconnect();
    }
  }, 240000);

  afterAll(() => app.close());

  it('reindexes the listed catalog for the Admin only, and reports the index', async () => {
    await member.post('/admin/recommendations/reindex', {}, 403);
    const all = await admin.post<{ total: number; queued: number }>('/admin/recommendations/reindex', {}, 200);
    expect(all.total).toBeGreaterThan(0);
    await expect(admin.post(`/admin/recommendations/reindex/${project.id}`, {}, 200)).resolves.toMatchObject({
      movieId: project.id,
    });
    await admin.post('/admin/recommendations/reindex/not-a-uuid', {}, 400);

    let status: { mode: string; listedMovies: number } & Record<string, unknown> = { mode: '', listedMovies: 0 };
    await until(async () => {
      status = await admin.get('/admin/recommendations/ai/status');
      return (status.ready as number) > 0;
    });
    expect(status).toMatchObject({ mode: 'full' });
    expect(status.ready).toBeGreaterThan(0);
    expect(status.listedMovies).toBeGreaterThan(0);
  });

  it('ranks a member’s picks by meaning, then lets the model re-rank them with a reason', async () => {
    const first = await member.get<Recommendation[]>('/recommendations/for-you');
    expect(first.length).toBeGreaterThan(0);
    expect(first.every((r) => r.source === 'hybrid' && typeof r.reason === 'string')).toBe(true);

    let reranked: Recommendation[] = [];
    await until(async () => {
      reranked = await member.get<Recommendation[]>('/recommendations/for-you');
      return reranked.some((r) => r.aiMode === 'rerank');
    });
    expect(chat.calls).toBeGreaterThan(0);
    expect(reranked.find((r) => r.aiMode === 'rerank')).toMatchObject({
      aiModel: 'e2e-ranker',
      reason: 'Hợp với gu xem gần đây',
    });
  });

  it('serves similar and next picks from the embeddings, never the movie itself', async () => {
    const similar = await member.get<Recommendation[]>(`/recommendations/similar/${project.id}`);
    expect(similar.every((r) => r.movieId !== project.id && r.source === 'similar')).toBe(true);
    const after = await member.get<Recommendation[]>(`/recommendations/after/${project.id}`);
    expect(after.every((r) => r.movieId !== project.id && r.source === 'after')).toBe(true);
  });

  it('logs every run for the Admin, newest first, within the limit asked', async () => {
    const runs = await admin.get<{ createdAt: string }[]>('/admin/recommendations/ai/runs?limit=2');
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.length).toBeLessThanOrEqual(2);
    await admin.get('/admin/recommendations/ai/runs?limit=abc');
    await member.get('/admin/recommendations/ai/runs', 403);
  });
});
