import { ConflictException, Inject, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { StatementStatus } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { unicodeFontPath } from 'src/infrastructure/pdf/unicode-font';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT, type ContentEvent } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { ContractFeeService } from './contract-fee.service';
import { renderStatementPdf } from './statement-pdf';
import { detailView, STATEMENT_DETAIL, withPayment } from './statement-view';

/** A studio sees its statements once the Admin finalized them, never a draft. */
const GIVEN = { status: { not: StatementStatus.DRAFT } };

/** The account answering for the studio. */
export interface StudioAccount {
  studioId: string;
  userId: string;
}

/**
 * The studio's side (RS-11, RS-13): its own finalized statements, its fees and payments, read-only, and its answer to
 * a statement within the 7 days: acknowledge, or dispute with a reason (payment is then on hold).
 */
@Injectable()
export class StatementStudioService {
  private readonly fontPath: string | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fees: ContractFeeService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.fontPath = unicodeFontPath(config.briefFontPath);
  }

  /** The financial overview: revenue share accrued, paid and owed, fixed fees, statements waiting on the studio. */
  async summary(studioId: string) {
    const [shares, waiting, disputed, fees] = await Promise.all([
      this.prisma.studioStatement.aggregate({
        where: { studioId, ...GIVEN },
        _sum: { svodShareVnd: true, tvodShareVnd: true, adjustmentVnd: true, totalDueVnd: true, paidVnd: true },
      }),
      this.prisma.studioStatement.count({ where: { studioId, status: StatementStatus.FINALIZED } }),
      this.prisma.studioStatement.count({ where: { studioId, status: StatementStatus.DISPUTED } }),
      this.fees.fees(studioId),
    ]);
    const sum = shares._sum;
    const owed = (sum.totalDueVnd ?? 0n) - (sum.paidVnd ?? 0n);
    return {
      revenueShare: {
        svodShareVnd: sum.svodShareVnd ?? 0n,
        tvodShareVnd: sum.tvodShareVnd ?? 0n,
        adjustmentVnd: sum.adjustmentVnd ?? 0n,
        totalDueVnd: sum.totalDueVnd ?? 0n,
        paidVnd: sum.paidVnd ?? 0n,
        outstandingVnd: owed > 0n ? owed : 0n,
      },
      fixedFees: {
        costVnd: fees.reduce((total, f) => total + f.costVnd, 0n),
        paidVnd: fees.reduce((total, f) => total + f.paidVnd, 0n),
        outstandingVnd: fees.reduce((total, f) => total + f.outstandingVnd, 0n),
      },
      awaitingAcknowledgement: waiting,
      disputed,
    };
  }

  async list(studioId: string) {
    const statements = await this.prisma.studioStatement.findMany({
      where: { studioId, ...GIVEN },
      orderBy: { period: 'desc' },
    });
    return statements.map(withPayment);
  }

  async detail(studioId: string, statementId: string) {
    const statement = await this.prisma.studioStatement.findFirst({
      where: { id: statementId, studioId, ...GIVEN },
      include: STATEMENT_DETAIL,
    });
    if (!statement) throw new NotFoundException('Statement not found');
    return detailView(statement);
  }

  /** The statement as a PDF to keep (contract clause 3.7). */
  async pdf(studioId: string, statementId: string): Promise<StreamableFile> {
    const statement = await this.detail(studioId, statementId);
    const pdf = await renderStatementPdf(statement, this.fontPath);
    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: `attachment; filename="bang-ke-${statement.number}.pdf"`,
      length: pdf.length,
    });
  }

  /** The fixed fees of its signed contracts with their payments, and every payment recorded for it. */
  async payments(studioId: string) {
    const [fees, payments] = await Promise.all([
      this.fees.fees(studioId),
      this.prisma.studioPayment.findMany({
        where: { studioId },
        orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          amountVnd: true,
          paidOn: true,
          reference: true,
          method: true,
          note: true,
          statement: { select: { id: true, number: true, period: true } },
          contract: { select: { id: true, project: { select: { movie: { select: { title: true } } } } } },
        },
      }),
    ]);
    return { fees, payments };
  }

  async acknowledge(account: StudioAccount, statementId: string, now = new Date()) {
    const statement = await this.answerable(account.studioId, statementId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.studioStatement.updateMany({
        where: { id: statement.id, status: StatementStatus.FINALIZED },
        data: { status: StatementStatus.ACKNOWLEDGED, acknowledgedAt: now, acknowledgedById: account.userId },
      });
      if (!count) throw notAnswerable();
      await this.record(tx, CONTENT_EVENT.STATEMENT_ACKNOWLEDGED, statement.id, account.userId);
      return tx.studioStatement.findUniqueOrThrow({ where: { id: statement.id } });
    });
    return withPayment(updated);
  }

  async dispute(account: StudioAccount, statementId: string, reason: string) {
    const statement = await this.answerable(account.studioId, statementId);
    const dispute = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.studioStatement.updateMany({
        where: { id: statement.id, status: StatementStatus.FINALIZED },
        data: { status: StatementStatus.DISPUTED },
      });
      if (!count) throw notAnswerable();
      const created = await tx.statementDispute.create({
        data: { statementId: statement.id, raisedById: account.userId, reason },
      });
      await this.notifications.notify(
        await this.notifications.adminIds(tx),
        {
          type: NOTIFICATION_TYPE.STATEMENT_DISPUTED,
          title: `Hãng phim khiếu nại bảng kê ${statement.number}`,
          body: reason,
          link: '/admin/finance',
          payload: { statementId: statement.id, disputeId: created.id },
        },
        tx,
      );
      await this.record(tx, CONTENT_EVENT.STATEMENT_DISPUTED, statement.id, account.userId, { disputeId: created.id });
      return created;
    });
    return dispute;
  }

  /** The studio's own finalized statement still inside its 7 days, or a refusal saying why. */
  private async answerable(studioId: string, statementId: string) {
    const statement = await this.prisma.studioStatement.findFirst({
      where: { id: statementId, studioId, ...GIVEN },
      select: { id: true, number: true, status: true },
    });
    if (!statement) throw new NotFoundException('Statement not found');
    if (statement.status !== StatementStatus.FINALIZED) throw notAnswerable();
    return statement;
  }

  private record(
    tx: PrismaTx,
    action: ContentEvent,
    statementId: string,
    actorId: string,
    payload?: Record<string, unknown>,
  ) {
    return this.audit.record(
      { action, entityType: 'StudioStatement', entityId: statementId, projectId: null, actorId, payload },
      tx,
    );
  }
}

function notAnswerable() {
  return new ConflictException({
    message: 'This statement was already acknowledged or disputed',
    details: { reason: 'STATEMENT_ANSWERED' },
  });
}
