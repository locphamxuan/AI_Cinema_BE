import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { WatchRoomStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { WatchEntitlementService } from 'src/modules/episode-access/access-decision/watch-entitlement.service';
import type { RoomJoinGuard } from './room-join.guard';
import { WatchRoomService } from './watch-room.service';
import { WatchRoomResponseDto } from './dto/watch-room.dto';

describe('WatchRoomService', () => {
  const prisma = {
    episode: { findUnique: jest.fn(), findFirst: jest.fn() },
    watchRoom: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    roomParticipant: { create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), upsert: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((work: unknown) =>
    typeof work === 'function'
      ? (work as (tx: typeof prisma) => Promise<unknown>)(prisma)
      : Promise.all(work as Promise<unknown>[]),
  );
  const guard = { assertMayJoin: jest.fn(), assertActiveMonthlyPlan: jest.fn() };
  const entitlement = { canWatch: jest.fn() };
  const newService = () =>
    new WatchRoomService(
      prisma as unknown as PrismaService,
      guard as unknown as RoomJoinGuard,
      entitlement as unknown as WatchEntitlementService,
    );

  const host = { id: 'p1', roomId: 'r1', userId: 'u1', role: 'HOST', leftAt: null, joinedAt: new Date(1000) };
  const member = { id: 'p2', roomId: 'r1', userId: 'u2', role: 'PARTICIPANT', leftAt: null, joinedAt: new Date(2000) };
  const room = (overrides: Record<string, unknown> = {}) => ({
    id: 'r1',
    roomCode: 'ABCDEG',
    episodeId: 'ep-1',
    hostUserId: 'u1',
    status: WatchRoomStatus.CREATED,
    currentPositionSeconds: 0,
    lastHostPingAt: null,
    expiresAt: null,
    participants: [host],
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    guard.assertMayJoin.mockResolvedValue(undefined);
    guard.assertActiveMonthlyPlan.mockResolvedValue(undefined);
  });

  it('creates a room with a unique code once the Host passes the paywall gate', async () => {
    prisma.episode.findUnique.mockResolvedValue({ id: 'ep-1', movieId: 'm1' });
    prisma.watchRoom.findUnique.mockResolvedValue(null);
    prisma.watchRoom.create.mockResolvedValue(room());
    prisma.roomParticipant.create.mockResolvedValue({});
    const res = await newService().create('u1', { episodeId: 'ep-1' });
    expect(guard.assertMayJoin).toHaveBeenCalledWith('u1', 'ep-1', undefined, undefined);
    expect(res).toBeInstanceOf(WatchRoomResponseDto);
    expect(res.participantCount).toBe(1);
  });

  it('returns 404 for a missing episode', async () => {
    prisma.episode.findUnique.mockResolvedValue(null);
    await expect(newService().create('u1', { episodeId: 'missing' })).rejects.toThrow(NotFoundException);
  });

  it('lets a member join through the door checks and counts active participants', async () => {
    prisma.watchRoom.findUnique.mockResolvedValueOnce(room());
    prisma.watchRoom.findUnique.mockResolvedValueOnce(room({ participants: [host, member] }));
    prisma.roomParticipant.create.mockResolvedValue({});
    const res = await newService().join('u2', 'r1');
    expect(guard.assertMayJoin).toHaveBeenCalledWith('u2', 'ep-1', expect.objectContaining({ id: 'r1' }), undefined);
    expect(prisma.roomParticipant.upsert).toHaveBeenCalledWith({
      where: { roomId_userId: { roomId: 'r1', userId: 'u2' } },
      create: { roomId: 'r1', userId: 'u2', role: 'PARTICIPANT' },
      update: { leftAt: null },
    });
    expect(res.participantCount).toBe(2);
    expect(res.serverTimestamp).toEqual(expect.any(Number));
  });

  it('refuses the join when a door check refuses (edge 1.1)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room());
    guard.assertMayJoin.mockRejectedValue(new ForbiddenException({ details: { reason: 'ENTITLEMENT_REQUIRED' } }));
    await expect(newService().join('u2', 'r1')).rejects.toThrow(ForbiddenException);
    expect(prisma.roomParticipant.upsert).not.toHaveBeenCalled();
  });

  it('lets a member already seated join again over the socket without the door checks', async () => {
    // The app joins over HTTP and over the socket at once; by the second join the member's own stream may be playing.
    prisma.watchRoom.findUnique.mockResolvedValue(
      room({ status: WatchRoomStatus.PLAYING, participants: [host, member] }),
    );
    guard.assertMayJoin.mockRejectedValue(new ConflictException({ details: { reason: 'DEVICE_LIMIT_EXCEEDED' } }));
    const res = await newService().join('u2', 'r1');
    expect(guard.assertMayJoin).not.toHaveBeenCalled();
    expect(res.participantCount).toBe(2);
  });

  it('refuses to join a closed room', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ status: WatchRoomStatus.ENDED }));
    await expect(newService().join('u2', 'r1')).rejects.toThrow(ConflictException);
  });

  it('joins by code, dashes and case ignored (edge 4.1)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValueOnce(room());
    prisma.watchRoom.findUnique.mockResolvedValueOnce(room({ participants: [host, member] }));
    prisma.roomParticipant.create.mockResolvedValue({});
    await newService().joinByCode('u2', 'abc-deg');
    expect(prisma.watchRoom.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { roomCode: 'ABCDEG' } }),
    );
  });

  it('locks a member out after five wrong codes (edge 4.1)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(null);
    const service = newService();
    for (let i = 0; i < 5; i++) {
      await expect(service.joinByCode('u2', `WRONG${i}`)).rejects.toThrow(NotFoundException);
    }
    await expect(service.joinByCode('u2', 'ABCDEG')).rejects.toThrow(ForbiddenException);
  });

  it('refuses a non-participant from reading the room', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room());
    await expect(newService().detail('u3', 'r1')).rejects.toThrow(ForbiddenException);
  });

  it('lets the Host sync the clock and extrapolates the snapshot while playing (edge 2.1)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room());
    prisma.watchRoom.update.mockResolvedValue(
      room({
        status: WatchRoomStatus.PLAYING,
        currentPositionSeconds: 120,
        lastHostPingAt: new Date(Date.now() - 10_000),
      }),
    );
    const res = await newService().hostSync('u1', 'r1', { state: 'PLAYING', positionSeconds: 120 });
    expect(res.status).toBe('PLAYING');
    expect(res.currentPositionSeconds).toBeGreaterThanOrEqual(129);
  });

  it('pushes the expiry 15 min past every Host sync so a room in play never expires (BR-69)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ expiresAt: new Date(Date.now() - 1000) }));
    prisma.watchRoom.update.mockResolvedValue(room({ status: WatchRoomStatus.PAUSED }));
    const before = Date.now();
    await newService().hostSync('u1', 'r1', { state: 'PAUSED', positionSeconds: 900 });
    const [[{ data }]] = prisma.watchRoom.update.mock.calls as [[{ data: { expiresAt: Date } }]];
    const { expiresAt } = data;
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 15 * 60 * 1000);
  });

  it('refuses a non-Host from syncing (edge 2.4)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    await expect(newService().hostSync('u2', 'r1', { state: 'PLAYING', positionSeconds: 0 })).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('never brings a closed room back through a late Host sync', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ status: WatchRoomStatus.DISBANDED }));
    await expect(newService().hostSync('u1', 'r1', { state: 'PLAYING', positionSeconds: 5 })).rejects.toMatchObject({
      response: { details: { reason: 'ROOM_CLOSED' } },
    });
    // A Host who already left is not the Host any more.
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [{ ...host, leftAt: new Date() }] }));
    await expect(newService().hostSync('u1', 'r1', { state: 'PLAYING', positionSeconds: 5 })).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.watchRoom.update).not.toHaveBeenCalled();
  });

  it('stores the Host clock in whole seconds (the column is an integer)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room());
    prisma.watchRoom.update.mockResolvedValue(room({ status: WatchRoomStatus.PAUSED }));
    await newService().hostSync('u1', 'r1', { state: 'PAUSED', positionSeconds: 930.7 });
    expect(prisma.watchRoom.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ currentPositionSeconds: 930 }) }),
    );
  });

  it('refuses a hand-over to someone not in the room before the Host steps out', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    await expect(
      newService().leave('u1', 'r1', { action: 'TRANSFER', newHostUserId: 'stranger' }),
    ).rejects.toMatchObject({ response: { details: { reason: 'NEW_HOST_NOT_IN_ROOM' } } });
    expect(prisma.roomParticipant.updateMany).not.toHaveBeenCalled();
    expect(prisma.watchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('requires an explicit successor for a voluntary transfer when other members are present', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    await expect(newService().leave('u1', 'r1', { action: 'TRANSFER' })).rejects.toMatchObject({
      response: { details: { reason: 'NEW_HOST_REQUIRED' } },
    });
    expect(prisma.roomParticipant.updateMany).not.toHaveBeenCalled();
  });

  it('atomically promotes the selected active member and updates the room host', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    prisma.roomParticipant.updateMany.mockResolvedValue({ count: 1 });
    prisma.watchRoom.updateMany.mockResolvedValue({ count: 1 });

    await expect(newService().leave('u1', 'r1', { action: 'TRANSFER', newHostUserId: 'u2' })).resolves.toEqual({
      closed: false,
      newHostUserId: 'u2',
    });

    expect(prisma.roomParticipant.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: { id: 'p1', role: 'HOST', leftAt: null } }),
    );
    expect(prisma.roomParticipant.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: 'p2', roomId: 'r1', role: 'PARTICIPANT', leftAt: null },
        data: { role: 'HOST' },
      }),
    );
    expect(prisma.watchRoom.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1', hostUserId: 'u1', status: { not: 'DISBANDED' } },
        data: { hostUserId: 'u2' },
      }),
    );
  });

  it('lets the Host replay or go on to the next episode after the episode has ended', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(
      room({ status: WatchRoomStatus.ENDED, participants: [host, member] }),
    );
    prisma.watchRoom.update.mockResolvedValue(room({ status: WatchRoomStatus.PLAYING }));
    await newService().hostSync('u1', 'r1', { state: 'PLAYING', positionSeconds: 0 });
    prisma.episode.findUnique.mockResolvedValue({ movieId: 'm1', episodeNumber: 1 });
    prisma.episode.findFirst.mockResolvedValue({ id: 'ep-2', episodeNumber: 2 });
    entitlement.canWatch.mockResolvedValue({ allowed: true });
    await expect(newService().nextEpisode('u1', 'r1')).resolves.toMatchObject({ blockedUserIds: [] });
    expect(prisma.watchRoom.update).toHaveBeenCalledTimes(2);
  });

  it('refuses to move a closed room to the next episode', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ status: WatchRoomStatus.DISBANDED }));
    await expect(newService().nextEpisode('u1', 'r1')).rejects.toMatchObject({
      response: { details: { reason: 'ROOM_CLOSED' } },
    });
    expect(prisma.watchRoom.update).not.toHaveBeenCalled();
  });

  it('disbands the room when the Host leaves alone', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room());
    prisma.roomParticipant.updateMany.mockResolvedValue({ count: 1 });
    prisma.watchRoom.updateMany.mockResolvedValue({ count: 1 });
    const res = await newService().leave('u1', 'r1');
    expect(res.closed).toBe(true);
    expect(prisma.watchRoom.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'DISBANDED' }) }),
    );
  });

  it('hands the seat to the earliest member when the Host leaves without a choice (edge 3.2)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    prisma.roomParticipant.updateMany.mockResolvedValue({ count: 1 });
    prisma.watchRoom.updateMany.mockResolvedValue({ count: 1 });
    const res = await newService().leave('u1', 'r1');
    expect(res).toEqual({ closed: false, newHostUserId: 'u2' });
  });

  it('disbands for everyone when the Host chooses so (edge 3.2)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    prisma.roomParticipant.updateMany.mockResolvedValue({ count: 1 });
    prisma.watchRoom.updateMany.mockResolvedValue({ count: 1 });
    const res = await newService().leave('u1', 'r1', { action: 'DISBAND' });
    expect(res.closed).toBe(true);
  });

  it('moves the room to the next episode and lets the unentitled go (edges 1.2, 3.5)', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    prisma.episode.findUnique.mockResolvedValue({ movieId: 'm1', episodeNumber: 1 });
    prisma.episode.findFirst.mockResolvedValue({ id: 'ep-2', episodeNumber: 2 });
    entitlement.canWatch.mockImplementation((episodeId: string, userId: string) =>
      Promise.resolve(userId === 'u1' ? { allowed: true } : { allowed: false, required: { coinPrice: 10 } }),
    );
    prisma.roomParticipant.update.mockResolvedValue({});
    prisma.watchRoom.update.mockResolvedValue(room({ episodeId: 'ep-2', status: WatchRoomStatus.PAUSED }));
    const res = await newService().nextEpisode('u1', 'r1');
    expect(res.blockedUserIds).toEqual(['u2']);
    expect(res.room.episodeId).toBe('ep-2');
  });

  it('refuses the next episode when the Host is not entitled to it', async () => {
    prisma.watchRoom.findUnique.mockResolvedValue(room({ participants: [host, member] }));
    prisma.episode.findUnique.mockResolvedValue({ movieId: 'm1', episodeNumber: 1 });
    prisma.episode.findFirst.mockResolvedValue({ id: 'ep-2', episodeNumber: 2 });
    entitlement.canWatch.mockResolvedValue({ allowed: false, required: { coinPrice: 10 } });
    await expect(newService().nextEpisode('u1', 'r1')).rejects.toThrow(ForbiddenException);
    expect(prisma.watchRoom.update).not.toHaveBeenCalled();
    // A refused move never sends a member out of the room.
    expect(prisma.roomParticipant.update).not.toHaveBeenCalled();
  });

  it('terminates every open room of a taken-down episode (edge 1.4)', async () => {
    prisma.watchRoom.findMany.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }]);
    prisma.watchRoom.updateMany.mockResolvedValue({ count: 2 });
    const ids = await newService().terminateByEpisode('ep-1');
    expect(ids).toEqual(['r1', 'r2']);
    expect(prisma.watchRoom.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'DISBANDED' }) }),
    );
  });
});
