import { Injectable } from '@nestjs/common';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { ContractHandoffService } from './contract-handoff.service';
import { recordContractEvent, tellContractUpdate } from './contract-notice';
import { reloadContract, type Detailed } from './contract-rounds';

export const vnd = (amount: number | bigint) => `${new Intl.NumberFormat('vi-VN').format(amount)} VND`;

/**
 * The end of a negotiation: the round carries both signatures and the FINAL copy rendered with them, so the project
 * is handed off to the studio, the event is recorded and both sides are told. Split out of ContractService so
 * the AI Cinema (Content Manager) and studio sides of the flow share exactly one completion path.
 */
@Injectable()
export class ContractCompletionService {
  constructor(
    private readonly handoffs: ContractHandoffService,
    private readonly notifications: NotificationService,
    private readonly auditLog: AuditLogService,
  ) {}

  async complete(tx: PrismaTx, contractId: string, actorId: string | null): Promise<Detailed> {
    const signed = await reloadContract(tx, contractId);
    await this.handoffs.open(tx, signed);
    await recordContractEvent(this.auditLog, tx, signed, CONTENT_EVENT.CONTRACT_SIGNED, actorId, {
      costVnd: Number(signed.costVnd),
    });
    await tellContractUpdate(
      this.notifications,
      tx,
      signed,
      `Hợp đồng với hãng phim "${signed.studio.name}" đã đủ chữ ký hai bên (${vnd(signed.costVnd!)}); bản hợp đồng đủ hai chữ ký đã sẵn sàng, Hãng phim bắt đầu sản xuất.`,
      `Hợp đồng đã đủ chữ ký của bạn và AI Cinema (${vnd(signed.costVnd!)}); tải bản đủ hai chữ ký trên Cổng hãng phim và bắt đầu sản xuất.`,
    );
    const title = signed.project.movie.title;
    // Oversight: the Admins hear of every signed contract.
    await this.notifications.notify(
      await this.notifications.adminIds(tx),
      {
        type: NOTIFICATION_TYPE.CONTRACT_UPDATED,
        title: `Đã ký hợp đồng phim "${title}"`,
        body: `Hãng phim "${signed.studio.name}", giá ${vnd(signed.costVnd!)}.`,
        link: `/projects/${signed.projectId}/contract`,
        payload: { projectId: signed.projectId, contractId: signed.id },
      },
      tx,
    );
    return reloadContract(tx, contractId);
  }
}
