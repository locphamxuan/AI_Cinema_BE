import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AdjustmentKind, DisputeStatus, SettlementPeriodStatus, StatementStatus } from '@prisma/client';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT, type ContentEvent } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { periodRange } from '../finance-period';
import { ACKNOWLEDGE_WINDOW_MS, statementNumber } from './settlement-calc';
import { refreshTotals } from './settlement.service';
import { detailView, STATEMENT_DETAIL, STATEMENT_SUMMARY, withPayment } from './statement-view';
import { assertWithinOwed, paymentData, tellPayment, type PaymentInput } from './studio-payment';

export interface AdjustmentInput {
  studioId: string;
  amountVnd: number;
  reason: string;
  sourceStatementId?: string;
}

/** Payments are taken on a statement the studio was given and is not disputing. */
const PAYABLE: StatementStatus[] = [StatementStatus.FINALIZED, StatementStatus.ACKNOWLEDGED];

/**
 * The Admin's side of the statements: reads them, adjusts a draft with a reason, answers disputes and records the
 * transfers of revenue share made outside the system (RS-12), each in the audit trail.
 */
@Injectable()
export class StatementAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogService,
  ) {}

  /** The statements of a month, each with its payment status. */
  async ofPeriod(period: string) {
    periodRange(period);
    const statements = await this.prisma.studioStatement.findMany({
      where: { period },
      orderBy: { number: 'asc' },
      include: { ...STATEMENT_SUMMARY, _count: { select: { disputes: { where: { status: DisputeStatus.OPEN } } } } },
    });
    return statements.map(withPayment);
  }

  async detail(statementId: string) {
    const statement = await this.prisma.studioStatement.findUnique({
      where: { id: statementId },
      include: STATEMENT_DETAIL,
    });
    if (!statement) throw new NotFoundException('Statement not found');
    return detailView(statement);
  }

  /** A manual adjustment on a studio's draft of a month not finalized; the draft is opened when it has none yet. */
  async addAdjustment(period: string, input: AdjustmentInput, adminId: string) {
    periodRange(period);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.settlementPeriod.findUnique({ where: { period }, select: { status: true } });
      if (!row) throw new NotFoundException('Work the month out before adjusting it');
      if (row.status === SettlementPeriodStatus.FINALIZED) throw finalizedMonth();
      await tx.studio.findUniqueOrThrow({ where: { id: input.studioId }, select: { id: true } });
      if (input.sourceStatementId) await this.assertSettled(tx, input.sourceStatementId, input.studioId);
      const statement = await tx.studioStatement.upsert({
        where: { period_studioId: { period, studioId: input.studioId } },
        create: { period, studioId: input.studioId, number: statementNumber(period, input.studioId) },
        update: {},
        select: { id: true },
      });
      const adjustment = await tx.statementAdjustment.create({
        data: {
          statementId: statement.id,
          kind: AdjustmentKind.MANUAL,
          amountVnd: BigInt(input.amountVnd),
          reason: input.reason,
          sourceStatementId: input.sourceStatementId,
          createdById: adminId,
        },
      });
      await refreshTotals(tx, statement.id);
      await this.record(tx, CONTENT_EVENT.STATEMENT_ADJUSTED, statement.id, adminId, {
        adjustmentId: adjustment.id,
        amountVnd: input.amountVnd,
      });
      return adjustment;
    });
  }

  /** Takes back a manual adjustment while its statement is still a draft. */
  async removeAdjustment(adjustmentId: string, adminId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const adjustment = await tx.statementAdjustment.findUnique({
        where: { id: adjustmentId },
        select: { kind: true, statementId: true, statement: { select: { status: true } } },
      });
      if (!adjustment || adjustment.kind !== AdjustmentKind.MANUAL) throw new NotFoundException('Adjustment not found');
      if (adjustment.statement.status !== StatementStatus.DRAFT) throw finalizedMonth();
      await tx.statementAdjustment.delete({ where: { id: adjustmentId } });
      await refreshTotals(tx, adjustment.statementId);
      await this.record(tx, CONTENT_EVENT.STATEMENT_ADJUSTED, adjustment.statementId, adminId, {
        removedAdjustmentId: adjustmentId,
      });
    });
  }

  /** A transfer of revenue share, at most what the statement still owes. */
  async recordStatementPayment(statementId: string, input: PaymentInput, adminId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM studio_statements WHERE id = ${statementId}::uuid FOR UPDATE`;
      const statement = await tx.studioStatement.findUnique({ where: { id: statementId } });
      if (!statement) throw new NotFoundException('Statement not found');
      if (!PAYABLE.includes(statement.status)) {
        throw new ConflictException({
          message: `A ${statement.status} statement takes no payment`,
          details: { reason: statement.status === StatementStatus.DISPUTED ? 'ON_HOLD' : 'NOT_FINALIZED' },
        });
      }
      assertWithinOwed(input.amountVnd, statement.totalDueVnd - statement.paidVnd);
      const payment = await tx.studioPayment.create({
        data: { ...paymentData(input, adminId), studioId: statement.studioId, statementId },
      });
      await tx.studioStatement.update({
        where: { id: statementId },
        data: { paidVnd: { increment: BigInt(input.amountVnd) } },
      });
      await tellPayment(this.notifications, tx, statement.studioId, `Bảng kê ${statement.number}`, input);
      await this.record(tx, CONTENT_EVENT.STUDIO_PAYMENT_RECORDED, payment.id, adminId, { statementId, ...input });
      return payment;
    });
  }

  /** The Admin answers a dispute: the statement is the studio's again to acknowledge, with 7 new days. */
  async resolveDispute(disputeId: string, response: string, adminId: string, now = new Date()) {
    return this.prisma.$transaction(async (tx) => {
      const dispute = await tx.statementDispute.findUnique({
        where: { id: disputeId },
        include: { statement: { select: { id: true, number: true, studioId: true } } },
      });
      if (!dispute) throw new NotFoundException('Dispute not found');
      if (dispute.status !== DisputeStatus.OPEN) throw new ConflictException('This dispute is already answered');
      const resolved = await tx.statementDispute.update({
        where: { id: disputeId },
        data: { status: DisputeStatus.RESOLVED, response, resolvedById: adminId, resolvedAt: now },
      });
      await tx.studioStatement.update({
        where: { id: dispute.statementId },
        data: { status: StatementStatus.FINALIZED, acknowledgeBy: new Date(now.getTime() + ACKNOWLEDGE_WINDOW_MS) },
      });
      await this.notifications.notify(
        await this.notifications.studioAccountIds(dispute.statement.studioId, tx),
        {
          type: NOTIFICATION_TYPE.STATEMENT_DISPUTE_RESOLVED,
          title: `AI Cinema đã trả lời khiếu nại bảng kê ${dispute.statement.number}`,
          body: `${response} — Vui lòng xác nhận hoặc khiếu nại lại trong 7 ngày.`,
          link: '/finance',
          payload: { statementId: dispute.statementId },
        },
        tx,
      );
      await this.record(tx, CONTENT_EVENT.STATEMENT_DISPUTE_RESOLVED, dispute.statementId, adminId, { disputeId });
      return resolved;
    });
  }

  /** The source of a manual correction is a finalized statement of the same studio. */
  private async assertSettled(tx: PrismaTx, statementId: string, studioId: string): Promise<void> {
    const source = await tx.studioStatement.findUnique({
      where: { id: statementId },
      select: { status: true, studioId: true },
    });
    if (!source || source.studioId !== studioId || source.status === StatementStatus.DRAFT) {
      throw new BadRequestException('The corrected statement must be a finalized statement of the same studio');
    }
  }

  private record(
    tx: PrismaTx,
    action: ContentEvent,
    entityId: string,
    actorId: string,
    payload: Record<string, unknown>,
  ) {
    const entityType = action === CONTENT_EVENT.STUDIO_PAYMENT_RECORDED ? 'StudioPayment' : 'StudioStatement';
    return this.audit.record({ action, entityType, entityId, projectId: null, actorId, payload }, tx);
  }
}

function finalizedMonth() {
  return new ConflictException({ message: 'This month is already finalized', details: { reason: 'PERIOD_FINALIZED' } });
}
