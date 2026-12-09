import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { EpisodeStatus, MediaIngestStatus, PlaybackAccessType, SubscriptionStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { PlaybackAccessService } from './playback-access.service';

describe('PlaybackAccessService.verify', () => {
  const prisma = {
    episode: { findFirst: jest.fn() },
    subscription: { findFirst: jest.fn() },
    episodeAccess: { findFirst: jest.fn() },
    membershipPlan: { findFirst: jest.fn() },
    user: { findUnique: jest.fn() },
  };
  const settings = {
    get: jest.fn().mockResolvedValue({ episodeCoinPriceMin: 1 }),
  };
  const service = new PlaybackAccessService(
    prisma as unknown as PrismaService,
    settings as unknown as PlatformSettingService,
  );

  const media = (overrides: Record<string, unknown> = {}) => ({
    id: 'asset-1',
    streamUrl: 'https://cdn.example/hls/asset-1/master.m3u8',
    ingestStatus: MediaIngestStatus.READY,
    qualities: ['360p', '720p'],
    durationSeconds: 1200,
    subtitles: [],
    aiContentLabel: { labelType: 'AI_GENERATED', labelText: 'Phim do AI tạo', displayLocation: 'TOP_RIGHT' },
    ...overrides,
  });

  const episode = (overrides: Record<string, unknown> = {}) => ({
    id: 'ep-1',
    movieId: 'm-1',
    episodeNumber: 5,
    coinPrice: 25,
    revisionStartedAt: null,
    isFreeForMember: false,
    movie: { ageRating: null },
    approvedMediaAsset: media(),
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    settings.get.mockResolvedValue({ episodeCoinPriceMin: 1 });
    prisma.episode.findFirst.mockResolvedValue(episode());
    prisma.subscription.findFirst.mockResolvedValue(null);
    prisma.episodeAccess.findFirst.mockResolvedValue(null);
  });

  it("reads the Admin's active Free plan for members with no running plan (BR-34)", async () => {
    prisma.membershipPlan.findFirst.mockResolvedValue({ code: 'free', features: { maxConcurrentStreams: 1 } });
    await expect(service.freePlanOf()).resolves.toEqual({ code: 'free', features: { maxConcurrentStreams: 1 } });
    expect(prisma.membershipPlan.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isFree: true, isActive: true } }),
    );
  });

  it('answers 404 when the episode is not listed', async () => {
    prisma.episode.findFirst.mockResolvedValue(null);
    await expect(service.verify('missing', 'u-1')).rejects.toThrow(NotFoundException);
    expect(prisma.episode.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'missing', OR: [{ status: EpisodeStatus.PUBLISHED }, { revisionStartedAt: { not: null } }] },
      }),
    );
  });

  it('refuses an episode under revision with its reason, not a 404 (step 7, BR-56)', async () => {
    prisma.episode.findFirst.mockResolvedValue(episode({ revisionStartedAt: new Date() }));
    await expect(service.verify('ep-1', 'u-1')).rejects.toMatchObject({
      name: 'ConflictException',
      response: expect.objectContaining({ details: expect.objectContaining({ reason: 'EPISODE_UNDER_REVISION' }) }),
    });
  });

  it('refuses an episode with no playable stream', async () => {
    prisma.episode.findFirst.mockResolvedValue(episode({ approvedMediaAsset: media({ streamUrl: null }) }));
    await expect(service.verify('ep-1', 'u-1')).rejects.toMatchObject({
      response: expect.objectContaining({ details: expect.objectContaining({ reason: 'MEDIA_NOT_READY' }) }),
    });
  });

  it('refuses an episode with no AI label and hands the label out with its legal basis (BR-10)', async () => {
    prisma.episode.findFirst.mockResolvedValue(episode({ approvedMediaAsset: media({ aiContentLabel: null }) }));
    await expect(service.verify('ep-1', 'u-1')).rejects.toMatchObject({
      response: expect.objectContaining({ details: expect.objectContaining({ reason: 'AI_LABEL_MISSING' }) }),
    });
    prisma.episode.findFirst.mockResolvedValue(episode({ isFreeForMember: true }));
    await expect(service.verify('ep-1', 'u-1')).resolves.toMatchObject({
      aiLabel: {
        type: 'AI_GENERATED',
        text: 'Phim do AI tạo',
        displayLocation: 'TOP_RIGHT',
        legalBasis: expect.stringContaining('Điều 44 Luật số 134/2025/QH15'),
      },
    });
  });

  it('opens a Member-free episode without requiring a plan', async () => {
    prisma.episode.findFirst.mockResolvedValue(episode({ isFreeForMember: true }));
    await expect(service.verify('ep-1', 'u-1')).resolves.toMatchObject({
      episodeId: 'ep-1',
      accessType: PlaybackAccessType.FREE_STARTER,
      planCode: null,
    });
    expect(prisma.subscription.findFirst).not.toHaveBeenCalled();
  });

  it("follows the Admin's per-episode flags like Main Flow 2, not the episode number (BR-03)", async () => {
    // Episode 1 is paid unless the Admin freed it.
    prisma.episode.findFirst.mockResolvedValue(episode({ episodeNumber: 1 }));
    await expect(service.verify('ep-1', 'u-1')).rejects.toThrow(ForbiddenException);

    // The explicit Member flag grants access without inferring from episode order.
    prisma.episode.findFirst.mockResolvedValue(episode({ isFreeForMember: true }));
    await expect(service.verify('ep-1', 'u-1')).resolves.toMatchObject({ accessType: PlaybackAccessType.FREE_STARTER });
  });

  it('hands out no stream URL at all when access is refused (nothing to sign)', async () => {
    // The signed CDN URL is built from what verify() returns, so a refusal here is what
    // keeps a member without entitlement from ever holding a playable link.
    await expect(service.verify('ep-1', 'u-1')).rejects.not.toHaveProperty('streamUrl');
    await expect(service.verify('ep-1', 'u-1')).rejects.toThrow(ForbiddenException);
  });

  it('sends a Member without free access, a plan or an unlock back to Main Flow 2', async () => {
    await expect(service.verify('ep-1', 'u-1')).rejects.toThrow(ForbiddenException);
    await expect(service.verify('ep-1', 'u-1')).rejects.toMatchObject({
      response: expect.objectContaining({ details: expect.objectContaining({ reason: 'PLAYBACK_ACCESS_REQUIRED' }) }),
    });
    expect(prisma.subscription.findFirst).toHaveBeenCalled();
  });

  it('hands a running plan straight to playback (steps 5-7)', async () => {
    prisma.subscription.findFirst.mockResolvedValue({ plan: { code: 'MONTHLY' } });
    await expect(service.verify('ep-1', 'u-1')).resolves.toMatchObject({
      accessType: PlaybackAccessType.SUBSCRIPTION,
      planCode: 'MONTHLY',
    });
  });

  it('honours a bought episode', async () => {
    prisma.episodeAccess.findFirst.mockResolvedValue({ source: 'EPISODE_PURCHASE' });
    await expect(service.verify('ep-1', 'u-1')).resolves.toMatchObject({
      accessType: PlaybackAccessType.COIN_UNLOCK,
    });
  });

  it('reads the running plan once, with code and features in the same row (P4-5)', async () => {
    const features = { maxDevices: 3 };
    prisma.subscription.findFirst.mockResolvedValue({ plan: { code: 'PREMIUM', features } });

    await expect(service.runningPlanOf('u-1')).resolves.toEqual({ code: 'PREMIUM', features });
    expect(prisma.subscription.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ userId: 'u-1' }),
      orderBy: { currentPeriodEnd: 'desc' },
      select: { plan: { select: { code: true, features: true } } },
    });
  });

  it('uses the supplied plan snapshot instead of reading the subscription again (P4-5)', async () => {
    const plan = { code: 'YEARLY', features: { maxDevices: 4 } };

    await expect(service.verify('ep-1', 'u-1', plan)).resolves.toMatchObject({
      accessType: PlaybackAccessType.SUBSCRIPTION,
      planCode: 'YEARLY',
    });
    // The snapshot answers access, so neither the plan nor an unlock is read again.
    expect(prisma.subscription.findFirst).not.toHaveBeenCalled();
    expect(prisma.episodeAccess.findFirst).not.toHaveBeenCalled();
  });

  it('treats an explicit null snapshot as "no plan" without a second read (P4-5)', async () => {
    prisma.episodeAccess.findFirst.mockResolvedValue({ source: 'EPISODE_PURCHASE' });

    await expect(service.verify('ep-1', 'u-1', null)).resolves.toMatchObject({
      accessType: PlaybackAccessType.COIN_UNLOCK,
    });
    expect(prisma.subscription.findFirst).not.toHaveBeenCalled();
  });

  it('denies a member with nothing (step 3, back to Main Flow 2)', async () => {
    await expect(service.verify('ep-1', 'u-1')).rejects.toMatchObject({
      response: expect.objectContaining({ details: expect.objectContaining({ reason: 'PLAYBACK_ACCESS_REQUIRED' }) }),
    });
  });

  it('asks for only the media columns the answer is built from (hardening #14)', async () => {
    prisma.subscription.findFirst.mockResolvedValue({ plan: { code: 'MONTHLY' } });

    await service.verify('ep-1', 'u-1');

    // The studio-only media columns (ai_disclosure JSON, storage_key, failure_reason) no longer
    // ride back on a query that runs on every session creation.
    expect(prisma.episode.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: {
          movie: { select: { ageRating: true } },
          approvedMediaAsset: {
            select: {
              id: true,
              isSelfHosted: true,
              streamUrl: true,
              qualities: true,
              durationSeconds: true,
              ingestStatus: true,
              subtitles: { select: { language: true, fileUrl: true, isDefault: true } },
              aiContentLabel: { select: { labelType: true, labelText: true, displayLocation: true } },
            },
          },
        },
      }),
    );
  });
  it('refuses T18 without an adult birth date and opens it for an adult (BR-68)', async () => {
    prisma.episode.findFirst.mockResolvedValue(episode({ isFreeForMember: true, movie: { ageRating: 'T18' } }));
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: null });
    await expect(service.verify('ep-1', 'u-1')).rejects.toBeInstanceOf(ForbiddenException);
    prisma.user.findUnique.mockResolvedValue({ dateOfBirth: new Date('1990-01-01') });
    await expect(service.verify('ep-1', 'u-1')).resolves.toBeDefined();
  });
});

describe('PlaybackAccessService.stillEntitled', () => {
  const prisma = {
    subscription: { findFirst: jest.fn() },
    episodeAccess: { findFirst: jest.fn() },
  };
  const settings = { get: jest.fn() };
  const service = new PlaybackAccessService(
    prisma as unknown as PrismaService,
    settings as unknown as PlatformSettingService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.subscription.findFirst.mockResolvedValue(null);
    prisma.episodeAccess.findFirst.mockResolvedValue(null);
  });

  it('does not re-check entitlement for a Member-free session', async () => {
    await expect(
      service.stillEntitled({ userId: 'u-1', episodeId: 'ep-1', accessType: PlaybackAccessType.FREE_STARTER }),
    ).resolves.toBe(true);
    expect(prisma.subscription.findFirst).not.toHaveBeenCalled();
    expect(prisma.episodeAccess.findFirst).not.toHaveBeenCalled();
  });

  it('keeps a plan session alive while the plan runs, with one read', async () => {
    prisma.subscription.findFirst.mockResolvedValue({ id: 'sub-1' });
    await expect(
      service.stillEntitled({ userId: 'u-1', episodeId: 'ep-1', accessType: PlaybackAccessType.SUBSCRIPTION }),
    ).resolves.toBe(true);
    expect(prisma.subscription.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'u-1',
          status: { in: ['ACTIVE', 'PAST_DUE'] },
          currentPeriodEnd: { gt: expect.any(Date) },
        }),
      }),
    );
    // The running plan answers the beat: no second read.
    expect(prisma.episodeAccess.findFirst).not.toHaveBeenCalled();
  });

  it('ends a plan session once the plan lapsed and nothing else covers the episode', async () => {
    await expect(
      service.stillEntitled({ userId: 'u-1', episodeId: 'ep-1', accessType: PlaybackAccessType.SUBSCRIPTION }),
    ).resolves.toBe(false);
    // Before calling access lost, the unlock is checked: verify() would still grant it.
    expect(prisma.episodeAccess.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u-1', episodeId: 'ep-1', revokedAt: null } }),
    );
  });

  it('keeps a plan session whose lapsed plan is backed by an owned episode', async () => {
    prisma.episodeAccess.findFirst.mockResolvedValue({ id: 'acc-1' });
    await expect(
      service.stillEntitled({ userId: 'u-1', episodeId: 'ep-1', accessType: PlaybackAccessType.SUBSCRIPTION }),
    ).resolves.toBe(true);
  });

  it('lets a session finish the episode when its plan lapsed after it opened (Grace Session, edge 1.2)', async () => {
    const startedAt = new Date('2026-11-12T10:00:00Z');
    prisma.subscription.findFirst.mockResolvedValue({ id: 'sub-1' });
    await expect(
      service.stillEntitled({
        userId: 'u-1',
        episodeId: 'ep-1',
        accessType: PlaybackAccessType.SUBSCRIPTION,
        startedAt,
      }),
    ).resolves.toBe(true);
    const calls = prisma.subscription.findFirst.mock.calls as [{ where: { OR: unknown[] } }][];
    const { where } = calls[0][0];
    // Either a plan running now, or one that lapsed on its own (never CANCELLED) and covered the start.
    expect(where.OR[1]).toEqual({
      userId: 'u-1',
      status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE, SubscriptionStatus.EXPIRED] },
      currentPeriodStart: { lte: startedAt },
      currentPeriodEnd: { gt: startedAt },
    });
  });

  it('keeps a purchased session while the unlock stands, without reading plans', async () => {
    prisma.episodeAccess.findFirst.mockResolvedValue({ id: 'acc-1' });
    await expect(
      service.stillEntitled({ userId: 'u-1', episodeId: 'ep-1', accessType: PlaybackAccessType.COIN_UNLOCK }),
    ).resolves.toBe(true);
    expect(prisma.subscription.findFirst).not.toHaveBeenCalled();
  });

  it('ends a purchased session once the take-down revoked the unlock (REMOVAL + refund)', async () => {
    await expect(
      service.stillEntitled({ userId: 'u-1', episodeId: 'ep-1', accessType: PlaybackAccessType.COIN_UNLOCK }),
    ).resolves.toBe(false);
    expect(prisma.episodeAccess.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u-1', episodeId: 'ep-1', revokedAt: null } }),
    );
  });
});
