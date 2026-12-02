import type { JwtService } from '@nestjs/jwt';
import type { Server } from 'socket.io';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { RoomCluster } from './room-cluster';
import { ROOM_EVENT } from './room-events';
import { handleHostGraceExpired, memberOfToken } from './room-socket-utils';

describe('memberOfToken (socket handshake)', () => {
  const options = { issuer: 'ai-cinema-api', audience: 'ai-cinema' };
  const prismaOf = (account: { isActive: boolean; role: string } | null) => ({
    user: { findUnique: jest.fn().mockResolvedValue(account) },
  });
  const jwtWith = (payload: object) => ({ verifyAsync: jest.fn().mockResolvedValue(payload) }) as unknown as JwtService;

  it('admits an active Member with an access token', async () => {
    const verifyAsync = jest.fn().mockResolvedValue({ sub: 'u1', type: 'access' });
    const jwt = { verifyAsync } as unknown as JwtService;
    await expect(memberOfToken(jwt, options, prismaOf({ isActive: true, role: 'MEMBER' }), 't')).resolves.toBe('u1');
    expect(verifyAsync).toHaveBeenCalledWith('t', expect.objectContaining(options));
  });

  it('refuses a token that is not an access token, a locked account and a staff account', async () => {
    const member = prismaOf({ isActive: true, role: 'MEMBER' });
    await expect(memberOfToken(jwtWith({ sub: 'u1', type: 'refresh' }), options, member, 't')).rejects.toThrow();
    const access = jwtWith({ sub: 'u1', type: 'access' });
    await expect(memberOfToken(access, options, prismaOf({ isActive: false, role: 'MEMBER' }), 't')).rejects.toThrow();
    await expect(memberOfToken(access, options, prismaOf({ isActive: true, role: 'ADMIN' }), 't')).rejects.toThrow();
  });
});

function setup() {
  const roomEmit = jest.fn();
  const server = { to: jest.fn(() => ({ emit: roomEmit })) } as unknown as Server;
  const cluster = new RoomCluster({ redisUrl: null } as unknown as AppConfig);
  jest.spyOn(cluster, 'isSeated').mockResolvedValue(false);
  const rooms = { promoteNextHost: jest.fn(), close: jest.fn() };
  const prisma = { roomParticipant: { updateMany: jest.fn(), count: jest.fn().mockResolvedValue(2) } };
  return { server, cluster, rooms, prisma, roomEmit };
}

describe('handleHostGraceExpired', () => {
  it('hands the seat on and takes the Host who never came back off the list', async () => {
    const { server, cluster, rooms, prisma, roomEmit } = setup();
    rooms.promoteNextHost.mockResolvedValue('u2');

    await handleHostGraceExpired(server, cluster, rooms, prisma as unknown as PrismaService, 'r1', 'u1');

    expect(prisma.roomParticipant.updateMany).toHaveBeenCalledWith({
      where: { roomId: 'r1', userId: 'u1', leftAt: null },
      data: { leftAt: expect.any(Date) as unknown },
    });
    expect(roomEmit).toHaveBeenCalledWith(ROOM_EVENT.HOST_CHANGED, { newHostUserId: 'u2', reason: 'HOST_TIMEOUT' });
    expect(roomEmit).toHaveBeenCalledWith(ROOM_EVENT.PARTICIPANT_LEFT, { userId: 'u1', count: 2 });
  });

  it('closes the room when nobody is left to take the seat', async () => {
    const { server, cluster, rooms, prisma, roomEmit } = setup();
    rooms.promoteNextHost.mockResolvedValue(null);

    await handleHostGraceExpired(server, cluster, rooms, prisma as unknown as PrismaService, 'r1', 'u1');

    expect(rooms.close).toHaveBeenCalledWith('r1');
    expect(roomEmit).toHaveBeenCalledWith(ROOM_EVENT.TERMINATED, { roomId: 'r1', reason: 'HOST_LEFT' });
  });

  it('does nothing when the Host came back on another instance', async () => {
    const { server, cluster, rooms, prisma } = setup();
    jest.spyOn(cluster, 'isSeated').mockResolvedValue(true);

    await handleHostGraceExpired(server, cluster, rooms, prisma as unknown as PrismaService, 'r1', 'u1');

    expect(rooms.promoteNextHost).not.toHaveBeenCalled();
  });
});
