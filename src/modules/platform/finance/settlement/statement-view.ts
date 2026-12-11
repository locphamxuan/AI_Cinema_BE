import type { Prisma, StatementStatus } from '@prisma/client';
import { contractNo } from 'src/modules/production/contract/template/contract-template.service';
import { paymentStatus } from './settlement-calc';

const PERSON = { select: { id: true, fullName: true } } as const;

/** A statement row as every list shows it: totals, status and the studio. */
export const STATEMENT_SUMMARY = {
  studio: { select: { id: true, name: true } },
} satisfies Prisma.StudioStatementInclude;

/**
 * A statement with everything it was worked out from (RS-09): each line's film, episode and signed contract round,
 * the adjustments, the payments recorded against it and the disputes. No member data ever is (privacy).
 */
export const STATEMENT_DETAIL = {
  ...STATEMENT_SUMMARY,
  acknowledgedBy: PERSON,
  lines: {
    orderBy: [{ movieId: 'asc' }, { source: 'asc' }, { episodeId: 'asc' }],
    include: {
      movie: { select: { id: true, title: true } },
      episode: { select: { id: true, episodeNumber: true, title: true } },
      contract: { select: { id: true, round: true, createdAt: true } },
    },
  },
  adjustments: {
    orderBy: { createdAt: 'asc' },
    include: { createdBy: PERSON, sourceStatement: { select: { id: true, number: true, period: true } } },
  },
  payments: { orderBy: { paidOn: 'asc' }, include: { recordedBy: PERSON } },
  disputes: { orderBy: { createdAt: 'asc' }, include: { raisedBy: PERSON, resolvedBy: PERSON } },
} satisfies Prisma.StudioStatementInclude;

type Summary = { status: StatementStatus; totalDueVnd: bigint; paidVnd: bigint };

/** The statement with its derived payment status and outstanding amount. */
export function withPayment<T extends Summary>(statement: T) {
  const outstanding = statement.totalDueVnd - statement.paidVnd;
  return { ...statement, outstandingVnd: outstanding > 0n ? outstanding : 0n, paymentStatus: paymentStatus(statement) };
}

/** A detailed statement, its lines naming the contract round as the contract prints it. */
export function detailView(statement: Prisma.StudioStatementGetPayload<{ include: typeof STATEMENT_DETAIL }>) {
  return withPayment({
    ...statement,
    lines: statement.lines.map(({ contract, ...line }) => ({
      ...line,
      contract: { id: contract.id, contractNo: contractNo(contract) },
    })),
  });
}
