import { Injectable } from '@nestjs/common';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { commissionTotals, filmCommissions, type FilmCommission } from './commission-calc';
import { CommissionSource, type CommissionScope } from './commission-source';
import { ContractValueService } from './contract-value.service';

/**
 * What the studios earn (owner, 12/12/2026): the commission on episode unlocks per film and studio, adding up from the
 * Coin ledger as members unlock and refunds take it back, and the value of each signed contract once the Content
 * Manager approved the film. Payments are reconciled outside the system; nothing here records one.
 */
@Injectable()
export class CommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly source: CommissionSource,
    private readonly contracts: ContractValueService,
  ) {}

  /** Every film's commission in the scope: all of them for the Admin, one studio's, one film's. */
  async ledgers(scope: CommissionScope = {}, db: PrismaService | PrismaTx = this.prisma): Promise<FilmCommission[]> {
    return filmCommissions(await this.source.episodes(scope, db));
  }

  /** The studio's overview: commission earned so far, and its contract values, earned or still awaiting approval. */
  async summary(studioId: string) {
    const [films, contracts] = await Promise.all([this.ledgers({ studioId }), this.contracts.values(studioId)]);
    const sum = (earned: boolean) =>
      contracts.filter((c) => c.earned === earned).reduce((total, c) => total + c.valueVnd, 0n);
    return {
      commission: commissionTotals(films),
      contractValue: { earnedVnd: sum(true), pendingVnd: sum(false), contracts: contracts.length },
    };
  }
}
