import { NotFoundException } from '@nestjs/common';
import { EpisodeStatus, MediaIngestStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { EPISODE_AVAILABILITY, REVISION_NOTICE } from 'src/modules/catalog/episode-visibility';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import type { WalletService } from '../coin-wallet/wallet.service';
import { AccessDecisionService } from './access-decision.service';
import { ACCESS_METHOD, ACCESS_SOURCE, ACTOR_TYPE, NEXT_ACTION } from './constants/access.constants';

describe('AccessDecisionService.decide', () => {
  const prisma = {
    episode: { findFirst: jest.fn(), findUnique: jest.fn() },
    subscription: { findFirst: jest.fn() },
    episodeAccess: { findFirst: jest.fn() },
    membershipPlanPrice: { findFirst: jest.fn() },
  };
  const settings = { get: jest.fn().mockResolvedValue({ episodeCoinPriceMin: 1 }) };
  const wallets = { affordability: jest.fn() };
  const service = new AccessDecisionService(
    prisma as unknown as PrismaService,
    settings as unknown as PlatformSettingService,
    wallets as unknown as WalletService,
  );

  const episode = (overrides: Record<string, unknown> = {}) => ({
    id: 'ep-1',
    movieId: 'm1',
    episodeNumber: 5,
    coinPrice: 25,
    revisionStartedAt: null,
    approvedMediaAsset: {
      ingestStatus: MediaIngestStatus.READY,
      streamUrl: 'https://cdn.example/hls/ep-1/master.m3u8',
    },
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    settings.get.mockResolvedValue({ episodeCoinPriceMin: 1 });
    prisma.episode.findFirst.mockResolvedValue(episode());
    prisma.subscription.findFirst.mockResolvedValue(null);
    prisma.episodeAccess.findFirst.mockResolvedValue(null);
    prisma.membershipPlanPrice.findFirst.mockResolvedValue({ priceCoins: 900 });
    wallets.affordability.mockResolvedValue({
      mainBalance: 10,
      bonusBalance: 0,
      enoughCoins: false,
      missingCoins: 15,
    });
  });

  it('answers 404 when the episode is not listed', async () => {
    prisma.episode.findFirst.mockResolvedValue(null);
    await expect(service.decide('missing', 'u1')).rejects.toThrow(NotFoundException);
    expect(prisma.episode.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'missing', OR: [{ status: EpisodeStatus.PUBLISHED }, { revisionStartedAt: { not: null } }] },
        include: {
          approvedMediaAsset: { select: { ingestStatus: true, streamUrl: true } },
        },
      }),
    );
  });

  it('answers UNDER_REVISION for an episode under maintenance, without handoff or prices (BR-49)', async () => {
    prisma.episode.findFirst.mockResolvedValue(episode({ revisionStartedAt: new Date(), approvedMediaAsset: null }));

    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      accessGranted: false,
      availability: EPISODE_AVAILABILITY.UNDER_REVISION,
      notice: REVISION_NOTICE,
      source: ACCESS_SOURCE.NONE,
      actorType: ACTOR_TYPE.MEMBER,
      accessMethods: [],
      nextAction: NEXT_ACTION.NOT_PLAYABLE,
    });
    // Nothing about the membership is read: the caller cannot watch, so there is nothing to price.
    expect(prisma.subscription.findFirst).not.toHaveBeenCalled();
    expect(prisma.membershipPlanPrice.findFirst).not.toHaveBeenCalled();
    expect(wallets.affordability).not.toHaveBeenCalled();
  });

  it('answers MEDIA_NOT_READY when no approved version streams yet', async () => {
    prisma.episode.findFirst.mockResolvedValue(
      episode({ approvedMediaAsset: { ingestStatus: MediaIngestStatus.FAILED, streamUrl: null } }),
    );

    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      accessGranted: false,
      availability: EPISODE_AVAILABILITY.MEDIA_NOT_READY,
      nextAction: NEXT_ACTION.NOT_PLAYABLE,
    });

    prisma.episode.findFirst.mockResolvedValue(episode({ approvedMediaAsset: null }));
    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      availability: EPISODE_AVAILABILITY.MEDIA_NOT_READY,
    });
  });

  it('never hands out the origin stream URL, granted or not', async () => {
    prisma.episodeAccess.findFirst.mockResolvedValue({ source: 'EPISODE_PURCHASE' });
    const granted = await service.decide('ep-1', 'u1');
    expect(granted.accessGranted).toBe(true);
    expect(granted).not.toHaveProperty('streamUrl');

    prisma.episodeAccess.findFirst.mockResolvedValue(null);
    const refused = await service.decide('ep-1', 'u1');
    expect(refused.accessGranted).toBe(false);
    expect(refused).not.toHaveProperty('streamUrl');
  });

  it('opens no episode for free: a zero price falls back to the lowest price (14/12/2026)', async () => {
    prisma.episode.findFirst.mockResolvedValue(episode({ coinPrice: 0, episodeNumber: 1 }));

    const decision = await service.decide('ep-1', 'u1');
    expect(decision.accessGranted).toBe(false);
    expect(decision.required.coinPrice).toBeGreaterThan(0);
  });

  it('offers only Member unlock options for a paid episode without access', async () => {
    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      accessGranted: false,
      availability: EPISODE_AVAILABILITY.AVAILABLE,
      notice: null,
      actorType: ACTOR_TYPE.MEMBER,
      accessMethods: [ACCESS_METHOD.MONTHLY_PLAN, ACCESS_METHOD.UNLOCK_EPISODE, ACCESS_METHOD.OBTAIN_COIN],
      nextAction: NEXT_ACTION.OBTAIN_COIN,
    });
  });

  it('hands a running plan straight to playback (steps 6-7)', async () => {
    prisma.subscription.findFirst.mockResolvedValue({ plan: { code: 'MONTHLY', isActive: true } });

    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      accessGranted: true,
      source: ACCESS_SOURCE.PLAN,
      actorType: ACTOR_TYPE.MEMBER,
      planCode: 'MONTHLY',
      nextAction: NEXT_ACTION.HANDOFF_TO_PLAYBACK,
    });
  });

  it('only counts a plan whose paid period has not ended (BR-09)', async () => {
    await service.decide('ep-1', 'u1');

    expect(prisma.subscription.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', currentPeriodEnd: { gt: expect.any(Date) } }),
      }),
    );
  });

  it('honours a bought episode', async () => {
    prisma.episodeAccess.findFirst.mockResolvedValue({ source: 'EPISODE_PURCHASE' });

    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      accessGranted: true,
      source: ACCESS_SOURCE.EPISODE_PURCHASE,
      nextAction: NEXT_ACTION.HANDOFF_TO_PLAYBACK,
    });
  });

  it('reads a legacy free-starter entitlement row as an unlock', async () => {
    prisma.episodeAccess.findFirst.mockResolvedValue({ source: 'FREE_STARTER' });
    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      accessGranted: true,
      source: ACCESS_SOURCE.EPISODE_PURCHASE,
    });
  });

  it('tells a short member to obtain Coins first (steps 11, 14)', async () => {
    const decision = await service.decide('ep-1', 'u1');

    expect(decision).toMatchObject({
      accessGranted: false,
      actorType: ACTOR_TYPE.MEMBER,
      nextAction: NEXT_ACTION.OBTAIN_COIN,
    });
    expect(decision.accessMethods).toEqual(
      expect.arrayContaining([ACCESS_METHOD.MONTHLY_PLAN, ACCESS_METHOD.UNLOCK_EPISODE, ACCESS_METHOD.OBTAIN_COIN]),
    );
    expect(decision.required).toMatchObject({
      coinPrice: 25,
      monthlyPlanCoinPrice: 900,
      missingCoins: 15,
      enoughForPlan: false,
    });
  });

  it('points a member who can pay at the episode unlock', async () => {
    wallets.affordability.mockResolvedValue({ mainBalance: 200, bonusBalance: 0, enoughCoins: true, missingCoins: 0 });

    await expect(service.decide('ep-1', 'u1')).resolves.toMatchObject({
      nextAction: NEXT_ACTION.UNLOCK_EPISODE,
    });
  });

  it('drops the plan method when no monthly plan is on sale', async () => {
    prisma.membershipPlanPrice.findFirst.mockResolvedValue(null);

    const decision = await service.decide('ep-1', 'u1');
    expect(decision.accessMethods).not.toContain(ACCESS_METHOD.MONTHLY_PLAN);
    expect(decision.required).toMatchObject({ monthlyPlanCoinPrice: null });
  });
});
