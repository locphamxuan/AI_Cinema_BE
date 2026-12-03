import { Inject, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { type OnGatewayConnection, type OnGatewayInit, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { accountOfToken, socketAuth } from 'src/common/realtime/member-socket-auth';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

/** Room every Staff and Admin socket joins: the support desk. */
export const SUPPORT_DESK_ROOM = 'support:desk';
/** Sent to the desk when a case changes (a member wrote, asked for Staff, closed it, or a Staff member acted). */
export const SUPPORT_UPDATED_EVENT = 'SUPPORT_UPDATED';
const DESK_ROLES = ['STAFF', 'ADMIN'] as const;

/**
 * Real-time feed of the support desk: an invalidation only ({ conversationId }); the web portal then reads the case
 * and the queue from the API, so the socket never carries a message a Staff member may not see.
 */
@WebSocketGateway({ namespace: 'support', cors: { origin: '*', credentials: true }, transports: ['websocket'] })
export class SupportRealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly logger = new Logger(SupportRealtimeGateway.name);
  @WebSocketServer() server!: Namespace;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  afterInit(server: Namespace): void {
    server.use(socketAuth((token) => accountOfToken(this.jwt, this.config.jwt, this.prisma, token, DESK_ROLES)));
  }

  handleConnection(client: Socket): void {
    if (!(client.data as { userId?: string }).userId) {
      client.disconnect(true);
      return;
    }
    void client.join(SUPPORT_DESK_ROOM);
  }

  /** Tells the desk a case changed; never fails the request that changed it. */
  changed(conversationId: string): void {
    try {
      this.server?.to(SUPPORT_DESK_ROOM).emit(SUPPORT_UPDATED_EVENT, { conversationId, at: Date.now() });
    } catch (error) {
      this.logger.warn(`Support desk update not sent: ${(error as Error).message}`);
    }
  }

  /** Passes a request's answer through and, once it succeeded, tells the desk the case changed. */
  async after<T>(conversationId: string | ((result: T) => string | undefined), work: Promise<T>): Promise<T> {
    const result = await work;
    const id = typeof conversationId === 'function' ? conversationId(result) : conversationId;
    if (id) this.changed(id);
    return result;
  }
}
