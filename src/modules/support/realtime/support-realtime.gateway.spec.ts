import type { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { SUPPORT_DESK_ROOM, SUPPORT_UPDATED_EVENT, SupportRealtimeGateway } from './support-realtime.gateway';

describe('SupportRealtimeGateway (staff desk, real time)', () => {
  const emit = jest.fn();
  const to = jest.fn(() => ({ emit }));
  const gateway = new SupportRealtimeGateway(
    {} as PrismaService,
    {} as JwtService,
    { jwt: { issuer: 'i', audience: 'a' } } as AppConfig,
  );
  gateway.server = { to } as never;

  beforeEach(() => jest.clearAllMocks());

  it('puts every admitted desk socket in the desk room and drops one without an account', () => {
    const join = jest.fn();
    const disconnect = jest.fn();
    gateway.handleConnection({ data: { userId: 'staff-1' }, join, disconnect } as unknown as Socket);
    expect(join).toHaveBeenCalledWith(SUPPORT_DESK_ROOM);
    gateway.handleConnection({ data: {}, join, disconnect } as unknown as Socket);
    expect(disconnect).toHaveBeenCalledWith(true);
  });

  it('tells the desk a case changed once the request succeeded, with the case id only', async () => {
    await expect(gateway.after('c1', Promise.resolve({ ok: true }))).resolves.toEqual({ ok: true });
    expect(to).toHaveBeenCalledWith(SUPPORT_DESK_ROOM);
    expect(emit).toHaveBeenCalledWith(SUPPORT_UPDATED_EVENT, expect.objectContaining({ conversationId: 'c1' }));

    await gateway.after((r: { id: string }) => r.id, Promise.resolve({ id: 'c2' }));
    expect(emit).toHaveBeenLastCalledWith(SUPPORT_UPDATED_EVENT, expect.objectContaining({ conversationId: 'c2' }));
  });

  it('sends nothing when the request failed', async () => {
    await expect(gateway.after('c1', Promise.reject(new Error('409')))).rejects.toThrow('409');
    expect(emit).not.toHaveBeenCalled();
  });
});
