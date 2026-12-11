import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ContractDocumentSide, ContractProposedBy, ContractStatus } from '@prisma/client';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { assertLegalProfileComplete } from 'src/modules/production/studio/studio-legal-profile';
import { ContractCompletionService } from './contract-completion.service';
import { ContractHandoffService } from './contract-handoff.service';
import { recordContractEvent, tellContractUpdate } from './contract-notice';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import {
  assertContractStatus,
  assertSameCeiling,
  CONTRACT_DETAIL,
  lockedContract,
  nextRoundStamp,
  openNextRound,
  reloadContract,
  type Detailed,
} from './contract-rounds';
import {
  assertNewOffer,
  assertSharesWithinCeiling,
  describeOffer,
  sameShares,
  shareLimits,
  type ContractOffer,
} from './contract-share';
import { ContractSignatureService, type PreparedSignature } from './contract-signature.service';

/** The studio account acting: which studio it speaks for, and who is actually uploading. */
export interface StudioActor {
  studioId: string;
  userId: string;
}

/**
 * The studio side of the MF-1 negotiation: the studio signs the contract it was sent by uploading its signature
 * image (at the budget ceiling or a lower cost), then either signs the Content Manager's counter the same way — which
 * completes the round and renders the FINAL copy with both signatures — or answers with another price and its
 * signature. Signing needs a complete legal profile (22/11/2026). A studio only ever reaches its own rounds.
 */
@Injectable()
export class StudioContractService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signatures: ContractSignatureService,
    private readonly completion: ContractCompletionService,
    private readonly notifications: NotificationService,
    private readonly auditLog: AuditLogService,
    private readonly handoffs: ContractHandoffService,
    private readonly settings: PlatformSettingService,
  ) {}

  /** The shares a new contract prints and the most the studio may propose, for its signing form. */
  async shareLimits() {
    return shareLimits(await this.settings.get());
  }

  /**
   * Every round sent to one studio, newest first (the studio's own view), each with its budget: the ceiling the
   * studio may quote up to while the round is open, the signed cost once it is closed.
   */
  async forStudio(studioId: string) {
    const rounds = await this.prisma.contract.findMany({
      where: { studioId },
      orderBy: [{ updatedAt: 'desc' }],
      include: CONTRACT_DETAIL,
    });
    return Promise.all(
      rounds.map(async (round) => ({ ...round, budgetVnd: await this.handoffs.budgetOf(this.prisma, round) })),
    );
  }

  /**
   * Studio: signs the contract it was sent with its signature image. What it leaves out it signs as printed: the
   * project budget and the default revenue shares, which stay AI Cinema's offer; what it fills in is its own offer, a
   * price higher or lower (owner, 2026-12-01) and shares up to the Admin's ceilings (11/12/2026). The Content Manager
   * then countersigns, or counter-proposes only an offer the studio named (owner, 05/12/2026); a higher signed price
   * raises the budget.
   */
  async propose(contractId: string, proposal: Partial<ContractOffer>, actor: StudioActor): Promise<Detailed> {
    const round = await this.own(contractId, actor.studioId);
    assertContractStatus(round, ContractStatus.SENT, 'sign');
    const settings = await this.settings.get();
    const { defaults } = shareLimits(settings);
    const shares = {
      svodSharePercent: proposal.svodSharePercent ?? defaults.svodSharePercent,
      tvodSharePercent: proposal.tvodSharePercent ?? defaults.tvodSharePercent,
    };
    assertSharesWithinCeiling(shares, settings);
    const prepared = await this.prepare(round, actor.userId);
    const drawnCeiling = await this.handoffs.ceiling(this.prisma, round.projectId, round.handoffId);
    const costVnd = proposal.costVnd ?? drawnCeiling;
    const offer = { costVnd, ...shares };
    const accepted = costVnd === drawnCeiling && sameShares(shares, defaults);
    const draw = () => {
      assertBudgetLeft(costVnd);
      return this.signatures.render(contractId, prepared, actor.userId, false, {
        costVnd: BigInt(costVnd),
        ceilingVnd: BigInt(drawnCeiling),
        ...shares,
      });
    };
    return this.signing(prepared, draw, async (tx) => {
      const contract = await lockedContract(tx, contractId, actor.studioId);
      assertContractStatus(contract, ContractStatus.SENT, 'sign');
      // The project row is locked: the ceiling must still be the one the signed copy printed.
      const ceiling = await this.handoffs.ceiling(tx, contract.projectId, contract.handoffId);
      assertSameCeiling(drawnCeiling, ceiling);
      await tx.contract.update({
        where: { id: contractId },
        data: {
          costVnd: BigInt(costVnd),
          ceilingVnd: BigInt(ceiling),
          ...shares,
          proposedBy: accepted ? ContractProposedBy.ADMIN : ContractProposedBy.STUDIO,
          studioSignedAt: prepared.signedAt,
          status: ContractStatus.STUDIO_SIGNED,
        },
      });
      await this.signatures.attach(tx, contractId, prepared, actor.userId, false);
      const proposed = await reloadContract(tx, contractId);
      await recordContractEvent(this.auditLog, tx, proposed, CONTENT_EVENT.CONTRACT_PROPOSED, null, offer);
      await tellContractUpdate(
        this.notifications,
        tx,
        proposed,
        accepted
          ? `Hãng phim "${proposed.studio.name}" đã ký hợp đồng như AI Cinema đề nghị (${describeOffer(offer)}), chờ bạn ký xác nhận.`
          : `Hãng phim "${proposed.studio.name}" đề xuất ${describeOffer(offer)} và đã ký hợp đồng, chờ bạn ký hoặc đề xuất khác.`,
        accepted
          ? `Bạn đã ký hợp đồng như AI Cinema đề nghị (${describeOffer(offer)}), chờ AI Cinema ký xác nhận.`
          : `Bạn đã đề xuất ${describeOffer(offer)} và ký hợp đồng, chờ AI Cinema ký xác nhận.`,
      );
      return proposed;
    });
  }

  /** Studio: agrees with the Content Manager's countered offer and signs with its signature image, completing the contract. */
  async studioSign(contractId: string, actor: StudioActor): Promise<Detailed> {
    const round = await this.own(contractId, actor.studioId);
    assertContractStatus(round, ContractStatus.ADMIN_COUNTERED, 'sign');
    await this.signatures.assertCounterpartSigned(this.prisma, contractId, ContractDocumentSide.STUDIO);
    const prepared = await this.prepare(round, actor.userId);
    // Drawn while the round is still open, so the FINAL copy prints the same ceiling as AI Cinema's copy.
    const draw = () => this.signatures.render(contractId, prepared, actor.userId, true);
    return this.signing(prepared, draw, async (tx) => {
      const contract = await lockedContract(tx, contractId, actor.studioId);
      assertContractStatus(contract, ContractStatus.ADMIN_COUNTERED, 'sign');
      await this.signatures.attach(tx, contractId, prepared, actor.userId, true);
      await tx.contract.update({
        where: { id: contractId },
        data: { status: ContractStatus.SIGNED, studioSignedAt: prepared.signedAt },
      });
      return this.completion.complete(tx, contractId, null);
    });
  }

  /** Studio: disagrees with the Content Manager's countered offer, proposes another and signs it with its signature image. */
  async studioCounter(contractId: string, offer: ContractOffer, actor: StudioActor): Promise<Detailed> {
    const { costVnd, svodSharePercent, tvodSharePercent } = offer;
    const round = await this.own(contractId, actor.studioId);
    assertContractStatus(round, ContractStatus.ADMIN_COUNTERED, 'answer with another offer');
    assertNewOffer(round, offer);
    assertSharesWithinCeiling(offer, await this.settings.get());
    const prepared = await this.prepare(round, actor.userId);
    const next = nextRoundStamp(round);
    const drawnCeiling = await this.handoffs.ceiling(this.prisma, round.projectId, round.handoffId);
    const draw = () =>
      this.signatures.render(contractId, prepared, actor.userId, false, {
        ...next,
        costVnd: BigInt(costVnd),
        ceilingVnd: BigInt(drawnCeiling),
        svodSharePercent,
        tvodSharePercent,
      });
    return this.signing(prepared, draw, async (tx) => {
      const contract = await lockedContract(tx, contractId, actor.studioId);
      assertContractStatus(contract, ContractStatus.ADMIN_COUNTERED, 'answer with another offer');
      assertNewOffer(contract, offer);
      const ceiling = await this.handoffs.ceiling(tx, contract.projectId, contract.handoffId);
      assertSameCeiling(drawnCeiling, ceiling);
      const opened = await openNextRound(tx, contract, {
        id: next.id,
        createdAt: next.createdAt,
        costVnd: BigInt(costVnd),
        ceilingVnd: BigInt(ceiling),
        svodSharePercent,
        tvodSharePercent,
        proposedBy: ContractProposedBy.STUDIO,
        status: ContractStatus.STUDIO_SIGNED,
        studioSignedAt: prepared.signedAt,
      });
      await this.signatures.attach(tx, opened.id, prepared, actor.userId, false);
      const countered = await reloadContract(tx, opened.id);
      await recordContractEvent(this.auditLog, tx, countered, CONTENT_EVENT.CONTRACT_COUNTERED, null, {
        costVnd,
        svodSharePercent,
        tvodSharePercent,
      });
      await tellContractUpdate(
        this.notifications,
        tx,
        countered,
        `Hãng phim "${countered.studio.name}" đề xuất lại ${describeOffer(offer)} và đã ký hợp đồng, chờ bạn ký hoặc đề xuất khác.`,
        `Bạn đã đề xuất ${describeOffer(offer)} và ký hợp đồng, chờ AI Cinema ký xác nhận.`,
      );
      return countered;
    });
  }

  /** The studio's own round, or 404: ids of other studios' contracts reveal nothing. */
  private async own(contractId: string, studioId: string): Promise<Detailed> {
    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, studioId },
      include: CONTRACT_DETAIL,
    });
    if (!contract) throw new NotFoundException('Contract not found');
    return contract;
  }

  /** The studio signs only with a complete legal profile; its profile signature is stored before the transaction. */
  private async prepare(contract: Detailed, signerId: string): Promise<PreparedSignature> {
    await assertLegalProfileComplete(this.prisma, contract.studioId);
    return this.signatures.prepare(contract.projectId, ContractDocumentSide.STUDIO, signerId);
  }

  private async signing<T>(
    prepared: PreparedSignature,
    draw: () => Promise<void>,
    work: (tx: PrismaTx) => Promise<T>,
  ): Promise<T> {
    try {
      await draw();
      return await this.prisma.$transaction((tx) => work(tx));
    } catch (error) {
      await this.signatures.discard(prepared);
      throw error;
    }
  }
}

/** Signing at the ceiling needs one: an unfunded or fully committed budget leaves nothing to sign for. */
function assertBudgetLeft(costVnd: number): void {
  if (costVnd > 0) return;
  throw new ConflictException({
    message: 'The project has no production budget left to sign this contract for; contact AI Cinema',
    details: { reason: 'NO_BUDGET_LEFT' },
  });
}
