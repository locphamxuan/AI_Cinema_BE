import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ContractStatus, StudioMilestoneStatus } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { assertWithinOwed, paymentData, tellPayment, type PaymentInput } from './studio-payment';

const PERSON = { select: { id: true, fullName: true } } as const;
const HANDOFF = { select: { milestoneStatus: true, forfeitedVnd: true } } as const;

/**
 * What is owed on a signed contract (owner, 12/12/2026): its value, or, once its studio was replaced (BR-59), only
 * what the Admin entered as spent on that studio when replacing it; the rest went back to the budget.
 */
export function payableOf(contract: {
  costVnd: bigint | null;
  handoff: { milestoneStatus: StudioMilestoneStatus; forfeitedVnd: bigint } | null;
}): bigint {
  if (contract.handoff?.milestoneStatus === StudioMilestoneStatus.SUPERSEDED) return contract.handoff.forfeitedVnd;
  return contract.costVnd ?? 0n;
}

/**
 * The fixed production fee of each signed contract, tracked as one payable (RS-04): what was agreed, what the Admin
 * recorded as paid outside the system, what is still owed. The contract PDF prints its instalments as a legal clause; a replaced studio is owed only what was
 * forfeited to it.
 */
@Injectable()
export class ContractFeeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogService,
  ) {}

  /** Every signed contract, or one studio's, with its fee and the payments against it. */
  async fees(studioId?: string) {
    const contracts = await this.prisma.contract.findMany({
      where: { status: ContractStatus.SIGNED, ...(studioId ? { studioId } : {}) },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        round: true,
        createdAt: true,
        costVnd: true,
        commissionPercent: true,
        handoff: HANDOFF,
        studio: { select: { id: true, name: true } },
        project: { select: { id: true, movie: { select: { title: true } } } },
        payments: { orderBy: { paidOn: 'asc' }, include: { recordedBy: PERSON } },
      },
    });
    return contracts.map((c) => {
      const paidVnd = c.payments.reduce((sum, p) => sum + p.amountVnd, 0n);
      const payableVnd = payableOf(c);
      const { handoff, ...contract } = c;
      return {
        ...contract,
        costVnd: c.costVnd ?? 0n,
        replaced: handoff?.milestoneStatus === StudioMilestoneStatus.SUPERSEDED,
        payableVnd,
        paidVnd,
        outstandingVnd: payableVnd > paidVnd ? payableVnd - paidVnd : 0n,
      };
    });
  }

  /** A transfer of the fee of a signed contract, at most what is still owed on it. */
  async recordPayment(contractId: string, input: PaymentInput, adminId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${contractId}::uuid FOR UPDATE`;
      const contract = await tx.contract.findUnique({
        where: { id: contractId },
        select: {
          status: true,
          costVnd: true,
          handoff: HANDOFF,
          studioId: true,
          project: { select: { movie: { select: { title: true } } } },
        },
      });
      if (!contract) throw new NotFoundException('Contract not found');
      if (contract.status !== ContractStatus.SIGNED) {
        throw new ConflictException('Only a signed contract has a production fee to pay');
      }
      const paid = await tx.studioPayment.aggregate({ where: { contractId }, _sum: { amountVnd: true } });
      assertWithinOwed(input.amountVnd, payableOf(contract) - (paid._sum.amountVnd ?? 0n));
      const payment = await tx.studioPayment.create({
        data: { ...paymentData(input, adminId), studioId: contract.studioId, contractId },
      });
      await tellPayment(
        this.notifications,
        tx,
        contract.studioId,
        `Phí sản xuất phim "${contract.project.movie.title}"`,
        input,
      );
      await this.audit.record(
        {
          action: CONTENT_EVENT.STUDIO_PAYMENT_RECORDED,
          entityType: 'StudioPayment',
          entityId: payment.id,
          projectId: null,
          actorId: adminId,
          payload: { contractId, ...input },
        },
        tx,
      );
      return payment;
    });
  }
}
