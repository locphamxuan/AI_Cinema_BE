import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ContractProposedBy, ContractStatus, ProjectStatus, type Prisma } from '@prisma/client';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { PROJECT_REF } from 'src/modules/production/project-access/project-relations';

const PERSON = { select: { id: true, fullName: true } } as const;
export const CONTRACT_DETAIL = {
  project: PROJECT_REF,
  studio: { select: { id: true, name: true } },
  handoff: { select: { id: true, milestoneStatus: true } },
  createdBy: PERSON,
  adminSignedBy: PERSON,
  // Metadata only: the storage keys of the signed PDFs never leave the server.
  documents: {
    orderBy: { side: 'asc' },
    select: { id: true, side: true, fileName: true, sizeBytes: true, checksum: true, uploadedAt: true },
  },
} satisfies Prisma.ContractInclude;

export type Detailed = Prisma.ContractGetPayload<{ include: typeof CONTRACT_DETAIL }>;

/** Rounds still being negotiated: a project has at most one at a time. */
export const OPEN_CONTRACT_STATUSES: ContractStatus[] = [
  ContractStatus.SENT,
  ContractStatus.STUDIO_SIGNED,
  ContractStatus.ADMIN_COUNTERED,
];

/** A contract is answered while the studio is being contracted (DRAFT) or changed during delivery. */
export const NEGOTIATING_PROJECT_STATUSES: ProjectStatus[] = [
  ProjectStatus.DRAFT,
  ProjectStatus.IN_PRODUCTION,
  ProjectStatus.UNDER_REVISION,
];

export const STANDARD_TERMS =
  'Hãng phim sản xuất đúng Kịch bản Final và tiến độ đã thống nhất; nền tảng có quyền yêu cầu chỉnh sửa nội dung trước khi nghiệm thu; Hãng phim không chia sẻ phim cho bên thứ ba.';

export function assertContractStatus(
  contract: Detailed,
  expected: ContractStatus | ContractStatus[],
  action: string,
): void {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(contract.status)) {
    throw new ConflictException(
      `Cannot ${action} a contract that is ${contract.status} (expected ${allowed.join(' or ')})`,
    );
  }
}

/**
 * The contract, row-locked, so a double click cannot answer the same round twice; a studio sees only its own.
 * The project row is locked first, in the order the template send, a studio change and the cost ledger take, so a
 * signature racing them waits instead of deadlocking, and the budget it reads cannot move until it commits.
 */
/**
 * Owner, 05/12/2026: the template is AI Cinema's offer at the production budget, so the Content Manager proposes
 * another price only once the studio named a price of its own on a signed round, never on the template itself nor
 * when the studio simply signed the budget printed on it.
 */
export function studioNamedPrice(
  contract: Pick<Detailed, 'status' | 'proposedBy' | 'round' | 'costVnd' | 'ceilingVnd'>,
): boolean {
  if (contract.status !== ContractStatus.STUDIO_SIGNED || contract.proposedBy !== ContractProposedBy.STUDIO) {
    return false;
  }
  // Rounds signed before 05/12/2026 marked an accepted template as the studio's: the same price is no offer.
  return !(contract.round === 1 && contract.costVnd !== null && contract.costVnd === contract.ceilingVnd);
}

export function assertStudioNamedPrice(contract: Detailed): void {
  if (studioNamedPrice(contract)) return;
  throw new ConflictException({
    message: 'Another price is proposed only after the studio proposed one of its own',
    details: { reason: 'NO_STUDIO_OFFER' },
  });
}

export async function lockedContract(tx: PrismaTx, contractId: string, studioId?: string): Promise<Detailed> {
  const found = await tx.contract.findUnique({
    where: { id: contractId },
    select: { studioId: true, projectId: true, project: { select: { status: true } } },
  });
  if (!found || (studioId && found.studioId !== studioId)) throw new NotFoundException('Contract not found');
  if (!NEGOTIATING_PROJECT_STATUSES.includes(found.project.status)) {
    throw new ConflictException(`The project is ${found.project.status}; its contract can no longer be answered`);
  }
  await tx.$queryRaw`SELECT id FROM movie_projects WHERE id = ${found.projectId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${contractId}::uuid FOR UPDATE`;
  // A round closed meanwhile (project stopped, studio changed) shows in its status, which the caller checks next.
  return tx.contract.findUniqueOrThrow({ where: { id: contractId }, include: CONTRACT_DETAIL });
}

/** A counter-offer must change the price: the same cost is answered by signing the round instead. */
export function assertNewCost(contract: Pick<Detailed, 'costVnd'>, costVnd: number): void {
  if (contract.costVnd !== null && BigInt(costVnd) === contract.costVnd) {
    throw new BadRequestException('The new cost is the same as the cost of this round; sign the round instead');
  }
}

export function reloadContract(tx: PrismaTx, contractId: string): Promise<Detailed> {
  return tx.contract.findUniqueOrThrow({ where: { id: contractId }, include: CONTRACT_DETAIL });
}

/** Closes the current round (SUPERSEDED) and opens the next one with the new proposal. */
export async function openNextRound(
  tx: PrismaTx,
  contract: Detailed,
  data: Pick<
    Prisma.ContractUncheckedCreateInput,
    | 'id'
    | 'createdAt'
    | 'costVnd'
    | 'ceilingVnd'
    | 'proposedBy'
    | 'status'
    | 'adminSignedAt'
    | 'adminSignedById'
    | 'studioSignedAt'
  >,
): Promise<Detailed> {
  await tx.contract.update({ where: { id: contract.id }, data: { status: ContractStatus.SUPERSEDED } });
  return tx.contract.create({
    data: {
      projectId: contract.projectId,
      studioId: contract.studioId,
      // A studio change links its rounds to the hand-off waiting on them from the start.
      handoffId: contract.handoffId,
      round: contract.round + 1,
      previousId: contract.id,
      terms: contract.terms,
      createdById: contract.createdById,
      ...data,
    },
    include: CONTRACT_DETAIL,
  });
}

/**
 * The next round a counter-offer opens, fixed before the signing transaction so its signed copy can be drawn first
 * and carries the same contract number as the row the transaction creates.
 */
export function nextRoundStamp(contract: Pick<Detailed, 'round'>): { id: string; round: number; createdAt: Date } {
  return { id: randomUUID(), round: contract.round + 1, createdAt: new Date() };
}

/** The copy drawn before the transaction printed this ceiling: refuse if the budget moved in between. */
export function assertSameCeiling(drawnVnd: number, nowVnd: number): void {
  if (drawnVnd === nowVnd) return;
  throw new ConflictException({
    message: 'The project budget changed while signing; sign again',
    details: { reason: 'CONTRACT_CHANGED' },
  });
}
