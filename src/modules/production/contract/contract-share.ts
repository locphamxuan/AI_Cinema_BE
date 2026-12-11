import { BadRequestException } from '@nestjs/common';
import type { PlatformSetting } from '@prisma/client';
import { vnd } from './contract-completion.service';

/** Studio revenue share of a contract round, whole percent (11/12/2026). */
export interface ShareTerms {
  svodSharePercent: number;
  tvodSharePercent: number;
}

/** What a side signs for on a round: the production cost and the two revenue shares, negotiated together. */
export interface ContractOffer extends ShareTerms {
  costVnd: number;
}

type ShareSettings = Pick<
  PlatformSetting,
  'defaultSvodSharePercent' | 'defaultTvodSharePercent' | 'maxSvodSharePercent' | 'maxTvodSharePercent'
>;

/** The shares a new contract prints, and the ceilings either side may propose up to (Admin settings). */
export function shareLimits(settings: ShareSettings): { defaults: ShareTerms; max: ShareTerms } {
  return {
    defaults: {
      svodSharePercent: settings.defaultSvodSharePercent,
      tvodSharePercent: settings.defaultTvodSharePercent,
    },
    max: { svodSharePercent: settings.maxSvodSharePercent, tvodSharePercent: settings.maxTvodSharePercent },
  };
}

/** The shares of a round, or the defaults while it has none yet (a template the studio has not signed). */
export function sharesOf(
  contract: { svodSharePercent: number | null; tvodSharePercent: number | null },
  settings: ShareSettings,
): ShareTerms {
  const { defaults } = shareLimits(settings);
  return {
    svodSharePercent: contract.svodSharePercent ?? defaults.svodSharePercent,
    tvodSharePercent: contract.tvodSharePercent ?? defaults.tvodSharePercent,
  };
}

export function sameShares(a: ShareTerms, b: ShareTerms): boolean {
  return a.svodSharePercent === b.svodSharePercent && a.tvodSharePercent === b.tvodSharePercent;
}

/** A proposed share above the Admin's ceiling is refused (whole percent from 0 is checked by the DTO). */
export function assertSharesWithinCeiling(shares: ShareTerms, settings: ShareSettings): void {
  const { max } = shareLimits(settings);
  if (shares.svodSharePercent <= max.svodSharePercent && shares.tvodSharePercent <= max.tvodSharePercent) return;
  throw new BadRequestException({
    message: `The studio share may be at most ${max.svodSharePercent}% of the Monthly plan and ${max.tvodSharePercent}% of episode unlocks`,
    details: { reason: 'SHARE_ABOVE_CEILING', max },
  });
}

/** A counter-offer must change the cost or a share: the same offer is answered by signing the round instead. */
export function assertNewOffer(
  contract: { costVnd: bigint | null; svodSharePercent: number | null; tvodSharePercent: number | null },
  offer: ContractOffer,
): void {
  const sameCost = contract.costVnd !== null && BigInt(offer.costVnd) === contract.costVnd;
  const same =
    sameCost &&
    contract.svodSharePercent === offer.svodSharePercent &&
    contract.tvodSharePercent === offer.tvodSharePercent;
  if (same) throw new BadRequestException('The offer is the same as this round; sign the round instead');
}

/** "150.000.000 VND, chia 20% gói Tháng và 25% mở khóa tập", as the notifications word an offer. */
export function describeOffer(offer: ContractOffer): string {
  return `${vnd(offer.costVnd)}, chia ${offer.svodSharePercent}% gói Tháng và ${offer.tvodSharePercent}% mở khóa tập`;
}
