import { VISIBLE_EPISODE } from 'src/modules/catalog/episode-visibility';
import { ViewingHistoryService } from './viewing-history.service';

describe('ViewingHistoryService.listIncomplete', () => {
  it('keeps "Đang xem dở" to episodes still on the platform or being fixed', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new ViewingHistoryService({ watchProgress: { findMany } } as never);

    await service.listIncomplete('u1', 30);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', completed: false, positionSeconds: { gt: 0 }, episode: VISIBLE_EPISODE },
        take: 30,
      }),
    );
  });
});
