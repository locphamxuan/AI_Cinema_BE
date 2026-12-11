import { Injectable, NotFoundException } from '@nestjs/common';
import { ProjectStatus } from '@prisma/client';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { commissionTotals, filmCommissions, type CommissionPayment, type FilmCommission } from './commission-calc';
import { CommissionSource, type CommissionScope } from './commission-source';
import { ContractFeeService } from './contract-fee.service';
import { assertWithinOwed, paymentData, tellPayment, type PaymentInput } from './studio-payment';

const PAYMENT = {
  id: true,
  movieId: true,
  studioId: true,
  amountVnd: true,
  paidOn: true,
  reference: true,
  method: true,
  note: true,
  movie: { select: { title: true } },
  studio: { select: { name: true } },
} as const;

/** Owner, 11/12/2026: a film taken off the platform for good, or deleted, leaves every finance screen. */
const LEFT_FINANCE = [ProjectStatus.REMOVED, ProjectStatus.DELETED];

/**
 * The studio commissions on episode unlocks (11/12/2026): a running payable per film and studio, never a statement.
 * The commission adds up from the Coin ledger as members unlock and refunds take it back; the Admin records the
 * transfers made outside the system, at most what is still owed, and the studio sees the same figures.
 */
@Injectable()
export class CommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly source: CommissionSource,
    private readonly fees: ContractFeeService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogService,
  ) {}

  /** Every payable in the scope: all of them for the Admin, one studio's, one film's. */
  async ledgers(scope: CommissionScope = {}, db: PrismaService | PrismaTx = this.prisma): Promise<FilmCommission[]> {
    const [sales, payments] = await Promise.all([
      this.source.episodes(scope, db),
      db.studioPayment.findMany({
        where: {
          movieId: scope.movieId ?? { not: null },
          movie: { project: { status: { notIn: LEFT_FINANCE } } },
          ...(scope.studioId ? { studioId: scope.studioId } : {}),
        },
        orderBy: [{ paidOn: 'asc' }, { createdAt: 'asc' }],
        select: PAYMENT,
      }),
    ]);
    return filmCommissions(sales, payments as CommissionPayment[]);
  }

  /**
   * The studio's overview: commissions earned, paid and owed, and the fixed fees of its signed contracts, each at what
   * is owed on it (a replaced studio only what was forfeited to it).
   */
  async summary(studioId: string) {
    const [films, fees] = await Promise.all([this.ledgers({ studioId }), this.fees.fees(studioId)]);
    return {
      commission: commissionTotals(films),
      fixedFees: {
        payableVnd: fees.reduce((total, f) => total + f.payableVnd, 0n),
        paidVnd: fees.reduce((total, f) => total + f.paidVnd, 0n),
        outstandingVnd: fees.reduce((total, f) => total + f.outstandingVnd, 0n),
      },
    };
  }

  /** The studio's fixed fees with their payments, and every payment recorded for it, newest first. */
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
          movie: { select: { id: true, title: true } },
          contract: { select: { id: true, project: { select: { movie: { select: { title: true } } } } } },
        },
      }),
    ]);
    return { fees, payments };
  }

  /** A commission transfer to the studio for one film, at most what is still owed on it. */
  async recordPayment(movieId: string, input: PaymentInput & { studioId: string }, adminId: string) {
    const { studioId, ...payment } = input;
    return this.prisma.$transaction(async (tx) => {
      // One payment of a film at a time, so two Admins cannot both pay what is owed.
      const [movie] = await tx.$queryRaw<{ title: string }[]>`
        SELECT m.title FROM movies m JOIN movie_projects mp ON mp.id = m.id
        WHERE m.id = ${movieId}::uuid AND mp.status NOT IN ('REMOVED', 'DELETED') FOR UPDATE OF m`;
      if (!movie) throw new NotFoundException('Movie not found');
      const [film] = await this.ledgers({ movieId, studioId }, tx);
      assertWithinOwed(payment.amountVnd, film?.balanceVnd ?? 0n);
      const created = await tx.studioPayment.create({
        data: { ...paymentData(payment, adminId), studioId, movieId },
      });
      await tellPayment(this.notifications, tx, studioId, `Hoa hồng phim "${movie.title}"`, payment);
      await this.audit.record(
        {
          action: CONTENT_EVENT.STUDIO_PAYMENT_RECORDED,
          entityType: 'StudioPayment',
          entityId: created.id,
          projectId: null,
          actorId: adminId,
          payload: { movieId, studioId, ...payment },
        },
        tx,
      );
      return created;
    });
  }
}
