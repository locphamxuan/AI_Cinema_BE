import { BadRequestException } from '@nestjs/common';
import type { PlatformSetting } from '@prisma/client';
import { vnd } from './contract-completion.service';

/** What a side signs for on a round: the production cost and the studio's commission on episode unlocks (%). */
export interface ContractOffer {
  costVnd: number;
  commissionPercent: number;
}

type CommissionSettings = Pick<PlatformSetting, 'defaultCommissionPercent'>;

/** The commission a new contract prints, for the signing and counter-offer forms (Admin settings). */
export function defaultCommission(settings: CommissionSettings): { defaultCommissionPercent: number } {
  return { defaultCommissionPercent: settings.defaultCommissionPercent };
}

/** The commission of a round, or the default while it has none yet (a template the studio has not signed). */
export function commissionOf(contract: { commissionPercent: number | null }, settings: CommissionSettings): number {
  return contract.commissionPercent ?? settings.defaultCommissionPercent;
}

/** A counter-offer must change the cost or the commission: the same offer is answered by signing the round instead. */
export function assertNewOffer(
  contract: { costVnd: bigint | null; commissionPercent: number | null },
  offer: ContractOffer,
): void {
  const sameCost = contract.costVnd !== null && BigInt(offer.costVnd) === contract.costVnd;
  if (sameCost && contract.commissionPercent === offer.commissionPercent) {
    throw new BadRequestException('The offer is the same as this round; sign the round instead');
  }
}

/** "150.000.000 VND, hoa hồng 25% doanh thu mở khóa tập", as the notifications word an offer. */
export function describeOffer(offer: ContractOffer): string {
  return `${vnd(offer.costVnd)}, hoa hồng ${offer.commissionPercent}% doanh thu mở khóa tập`;
}
