import { ContentReviewService, type ReviewedAsset } from './content-review.service';

function setup() {
  const tx = {
    episode: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    contentReview: { create: jest.fn().mockResolvedValue({ id: 'r1' }) },
    studioMilestoneEvent: { create: jest.fn().mockResolvedValue({ id: 'ms1' }) },
    studioHandoff: { 
      findUnique: jest.fn().mockResolvedValue({ id: 'h1', milestoneStatus: 'DELIVERED' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const notifications = {
    notify: jest.fn().mockResolvedValue(undefined),
    studioAccountIds: jest.fn().mockResolvedValue(['studio-user']),
  };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ContentReviewService(
    {} as never,
    {} as never,
    auditLog as never,
    notifications as never,
  );
  const asset = {
    id: 'a1',
    version: 2,
    studioHandoffId: 'h1',
    episode: {
      id: 'e1',
      movieId: 'p1',
      episodeNumber: 2,
      assignedCreatorId: null,
      movie: { title: 'Phim A' },
      project: { creatorId: 'lead', managerId: 'reviewer', studioId: 's1' },
    },
  } as unknown as ReviewedAsset;
  return { service, tx, notifications, asset };
}

describe('ContentReviewService.requestChanges (BR-18, MF-1 §5)', () => {
  it("tells the studio's accounts directly, not the Creators", async () => {
    const { service, tx, notifications, asset } = setup();
    await service.requestChanges(tx as never, asset, 'rev', 'Sửa cảnh 3');
    expect(notifications.studioAccountIds).toHaveBeenCalledWith('s1', tx);
    expect(notifications.notify.mock.calls.map((call: unknown[]) => call[0])).toEqual([['studio-user']]);
    const [[, content]] = notifications.notify.mock.calls as [unknown, { title: string; body: string }][];
    expect(content.title).toContain('AI Cinema yêu cầu sửa');
    expect(`${content.title} ${content.body}`).not.toMatch(/Reviewer|Admin|Content Manager/);
  });

  it('notifies the studio with the Reviewer in charge as its contact, even when an Admin took the episode down', async () => {
    const { service, tx, notifications, asset } = setup();
    await service.requestChanges(tx as never, asset, 'admin', 'Sửa cảnh 3');
    expect(notifications.notify).toHaveBeenCalledWith(
      ['studio-user'],
      expect.objectContaining({
        title: expect.stringContaining('AI Cinema yêu cầu sửa'),
        body: expect.stringContaining('Sửa cảnh 3'),
      }),
      tx,
    );
  });

  it('clears the Final Film confirmation with the approved version', async () => {
    const { service, tx, asset } = setup();
    await service.requestChanges(tx as never, asset, 'rev', 'Sửa cảnh 3');
    expect(tx.episode.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ approvedMediaAssetId: null, finalConfirmedAt: null, finalConfirmedById: null }),
      }),
    );
  });
});
