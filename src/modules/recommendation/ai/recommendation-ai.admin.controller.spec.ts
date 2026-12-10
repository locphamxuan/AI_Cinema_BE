import { PERMISSION } from 'src/common/auth/permissions';
import { PERMISSIONS_KEY } from 'src/common/decorators/require-permission.decorator';
import type { MovieEmbeddingJob, MovieEmbeddingStatus } from './movie-embedding.job';
import { RecommendationAiAdminController } from './recommendation-ai.admin.controller';

describe('RecommendationAiAdminController', () => {
  const status = {
    mode: 'off',
    embeddingModel: 'embed-model',
    dimensions: 768,
    listedMovies: 2,
    tasteProfiles: 0,
    ready: 1,
    pending: 0,
    failed: 0,
    missing: 1,
    stale: 0,
  } as MovieEmbeddingStatus;
  const job = {
    reindexAll: jest.fn().mockResolvedValue({ total: 2, queued: 2 }),
    reindexOne: jest.fn().mockResolvedValue({ movieId: 'm1', queued: true }),
    status: jest.fn().mockResolvedValue(status),
  };
  const controller = new RecommendationAiAdminController(job as unknown as MovieEmbeddingJob);

  it('requires the recommendation:manage permission', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, RecommendationAiAdminController)).toEqual([
      PERMISSION.RECOMMENDATION_MANAGE,
    ]);
  });

  it('delegates reindex-all, reindex-one and status to the embedding job', async () => {
    await expect(controller.reindexAll()).resolves.toEqual({ total: 2, queued: 2 });
    await expect(controller.reindexOne('m1')).resolves.toEqual({ movieId: 'm1', queued: true });
    await expect(controller.status()).resolves.toBe(status);
    expect(job.reindexOne).toHaveBeenCalledWith('m1');
  });
});
