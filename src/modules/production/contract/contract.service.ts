import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ContractDocumentSide, ContractProposedBy, ContractStatus, ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { assertLegalProfileComplete } from 'src/modules/production/studio/studio-legal-profile';
import { ContractCompletionService } from './contract-completion.service';
import { ContractHandoffService } from './contract-handoff.service';
import { assertStudioCanSign } from './studio-login';
import { recordContractEvent, tellContractUpdate } from './contract-notice';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import {
  assertContractStatus,
  assertStudioNamedPrice,
  assertSameCeiling,
  CONTRACT_DETAIL,
  lockedContract,
  nextRoundStamp,
  OPEN_CONTRACT_STATUSES,
  openNextRound,
  reloadContract,
  STANDARD_TERMS,
  type Detailed,
} from './contract-rounds';
import {
  assertNewOffer,
  assertSharesWithinCeiling,
  describeOffer,
  shareLimits,
  type ContractOffer,
} from './contract-share';
import { ContractSignatureService, type PreparedSignature } from './contract-signature.service';

/**
 * MF-1 §3–4 contract negotiation: once the Content Manager completes the scripts the system sends the project's studio
 * the unsigned contract (round 1), AI Cinema's offer at the production budget. The studio signs it at that price or
 * signs it with another price of its own; the Content Manager in charge then signs to agree (`sign`) and, only when
 * the studio named its own price (owner, 05/12/2026), may counter-propose a new cost instead (`counter`), which opens
 * a new round. Each signature is drawn into the same contract template (since
 * 22/11/2026); a round is complete once both are in and the FINAL copy carrying them is rendered, which hands
 * the project off to the studio.
 * The studio side of the same negotiation lives in StudioContractService.
 */
@Injectable()
export class ContractService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly handoffs: ContractHandoffService,
    private readonly signatures: ContractSignatureService,
    private readonly completion: ContractCompletionService,
    private readonly notifications: NotificationService,
    private readonly auditLog: AuditLogService,
    private readonly settings: PlatformSettingService,
  ) {}

  /** The system sends the project's studio its template contract (no cost yet); also the Content Manager's resend. */
  async sendTemplate(tx: PrismaTx, projectId: string, actorId: string, terms?: string): Promise<Detailed> {
    // Two sends at once (a double click on resend) would each count no contract and open two rounds.
    await tx.$queryRaw`SELECT id FROM movie_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
    const project = await tx.movieProject.findUniqueOrThrow({ where: { id: projectId } });
    if (!project.studioId) throw new ConflictException('Pick the studio of the project before sending its contract');
    if (project.status !== ProjectStatus.DRAFT) {
      throw new ConflictException(`A contract is only sent while the project is DRAFT, not ${project.status}`);
    }
    const open = await tx.contract.count({
      where: { projectId, status: { in: [...OPEN_CONTRACT_STATUSES, ContractStatus.SIGNED] } },
    });
    if (open) throw new ConflictException('This project already has a contract');
    return this.openRound(tx, { projectId, studioId: project.studioId, actorId, terms });
  }

  /**
   * BR-59 studio change: the rounds still being negotiated are SUPERSEDED (a SIGNED one stays as history) and
   * the new studio gets a template for the hand-off waiting on it. The studio reads the brief on Studio Web.
   */
  async sendForStudioChange(
    tx: PrismaTx,
    change: { projectId: string; studioId: string; handoffId: string; actorId: string },
  ): Promise<Detailed> {
    const { projectId, studioId, handoffId, actorId } = change;
    await tx.contract.updateMany({
      where: { projectId, status: { in: OPEN_CONTRACT_STATUSES } },
      data: { status: ContractStatus.SUPERSEDED },
    });
    return this.openRound(tx, { projectId, studioId, actorId, handoffId });
  }

  /** Round 1 of a negotiation: a template with no cost, as both the first contract and a studio change send it. */
  private async openRound(
    tx: PrismaTx,
    round: { projectId: string; studioId: string; actorId: string; terms?: string; handoffId?: string },
  ): Promise<Detailed> {
    const { projectId, studioId, actorId, terms, handoffId } = round;
    const studio = await tx.studio.findUniqueOrThrow({ where: { id: studioId }, select: { name: true } });
    await assertStudioCanSign(tx, studioId, studio.name);
    const contract = await tx.contract.create({
      data: { projectId, studioId, handoffId, terms: terms?.trim() || STANDARD_TERMS, createdById: actorId },
      include: CONTRACT_DETAIL,
    });
    await recordContractEvent(this.auditLog, tx, contract, CONTENT_EVENT.CONTRACT_SENT, actorId, { studioId });
    const body = `Hợp đồng đã gửi cho hãng phim "${contract.studio.name}" với giá bằng ngân sách sản xuất và tỷ lệ chia doanh thu mặc định, chờ Hãng phim ký hoặc đề xuất khác.`;
    const studioBody =
      'AI Cinema đã gửi hợp đồng với giá bằng ngân sách sản xuất và tỷ lệ chia doanh thu mặc định; vui lòng ký hoặc đề xuất khác trên Cổng hãng phim.';
    await tellContractUpdate(this.notifications, tx, contract, body, studioBody);
    return contract;
  }

  /** Content Manager: send the template again, e.g. once the project's studio changed. */
  async resend(projectId: string, terms: string | undefined, manager: AuthenticatedUser): Promise<Detailed> {
    await this.access.project(projectId, manager, 'read');
    return this.prisma.$transaction((tx) => this.sendTemplate(tx, projectId, manager.id, terms));
  }

  /** Every negotiation round of a project, oldest first. */
  async list(projectId: string, user: AuthenticatedUser) {
    await this.access.project(projectId, user, 'read');
    // After a studio change two studios each have a round 1: order by time first so the list is stable.
    return this.prisma.contract.findMany({
      where: { projectId },
      orderBy: [{ createdAt: 'asc' }, { round: 'asc' }],
      include: CONTRACT_DETAIL,
    });
  }

  /**
   * The Content Manager agrees with the cost the studio proposed and signs with AI Cinema's signature image from the platform settings: the round now holds
   * both signatures, the system renders the FINAL copy with them and the project is handed off.
   */
  async sign(contractId: string, manager: AuthenticatedUser): Promise<Detailed> {
    const round = await this.readable(contractId, manager);
    assertContractStatus(round, ContractStatus.STUDIO_SIGNED, 'countersign');
    // The FINAL copy prints Bên B as it is now, and it needs the studio's signature image to draw beside AI Cinema's.
    await assertLegalProfileComplete(this.prisma, round.studioId);
    await this.signatures.assertCounterpartSigned(this.prisma, contractId, ContractDocumentSide.ADMIN);
    const prepared = await this.signatures.prepare(round.projectId, ContractDocumentSide.ADMIN, manager.id);
    // Drawn while the round is still open, so the FINAL copy prints the same ceiling as the studio's copy.
    const draw = () => this.signatures.render(contractId, prepared, manager.id, true);
    return this.signing(prepared, draw, async (tx) => {
      const contract = await lockedContract(tx, contractId);
      assertContractStatus(contract, ContractStatus.STUDIO_SIGNED, 'countersign');
      await this.signatures.attach(tx, contractId, prepared, manager.id, true);
      await tx.contract.update({
        where: { id: contractId },
        data: { status: ContractStatus.SIGNED, adminSignedAt: prepared.signedAt, adminSignedById: manager.id },
      });
      return this.completion.complete(tx, contractId, manager.id);
    });
  }

  /**
   * The Content Manager signs the contract for a new offer (cost and revenue shares) with AI Cinema's signature image
   * from the platform settings, which opens a new round the studio answers with its own signature. Only an answer to an offer
   * the studio named itself: the template already is AI Cinema's offer at the budget and the default shares, and a
   * studio that signed it as printed is simply countersigned.
   */
  async counter(contractId: string, offer: ContractOffer, manager: AuthenticatedUser): Promise<Detailed> {
    const { costVnd, svodSharePercent, tvodSharePercent } = offer;
    const round = await this.readable(contractId, manager);
    assertContractStatus(round, ContractStatus.STUDIO_SIGNED, 'counter');
    assertStudioNamedPrice(round);
    assertNewOffer(round, offer);
    assertSharesWithinCeiling(offer, await this.settings.get());
    // The copy the Content Manager signs prints Bên B: it must be complete before anyone signs.
    await assertLegalProfileComplete(this.prisma, round.studioId);
    const prepared = await this.signatures.prepare(round.projectId, ContractDocumentSide.ADMIN, manager.id);
    const next = nextRoundStamp(round);
    const drawnCeiling = await this.handoffs.ceiling(this.prisma, round.projectId, round.handoffId);
    const draw = () =>
      this.signatures.render(contractId, prepared, manager.id, false, {
        ...next,
        costVnd: BigInt(costVnd),
        ceilingVnd: BigInt(drawnCeiling),
        svodSharePercent,
        tvodSharePercent,
      });
    return this.signing(prepared, draw, async (tx) => {
      const contract = await lockedContract(tx, contractId);
      assertContractStatus(contract, ContractStatus.STUDIO_SIGNED, 'counter');
      assertStudioNamedPrice(contract);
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
        proposedBy: ContractProposedBy.ADMIN,
        status: ContractStatus.ADMIN_COUNTERED,
        adminSignedAt: prepared.signedAt,
        adminSignedById: manager.id,
      });
      await this.signatures.attach(tx, opened.id, prepared, manager.id, false);
      const countered = await reloadContract(tx, opened.id);
      await recordContractEvent(this.auditLog, tx, countered, CONTENT_EVENT.CONTRACT_COUNTERED, manager.id, {
        costVnd,
        svodSharePercent,
        tvodSharePercent,
      });
      await tellContractUpdate(
        this.notifications,
        tx,
        countered,
        `Đã đề xuất ${describeOffer(offer)} và ký hợp đồng, chờ hãng phim "${countered.studio.name}".`,
        `AI Cinema đề xuất ${describeOffer(offer)} và đã ký hợp đồng; vui lòng ký hoặc đề xuất lại trên Cổng hãng phim.`,
      );
      return countered;
    });
  }

  /** The shares a new contract prints and the most either side may propose, for the counter-offer form. */
  async shareLimits() {
    return shareLimits(await this.settings.get());
  }

  /** Whether the hand-off has a fully signed round — the gate before it may move to IN_PROGRESS. */
  async isSigned(handoffId: string, tx?: PrismaTx): Promise<boolean> {
    const signed = await (tx ?? this.prisma).contract.count({ where: { handoffId, status: ContractStatus.SIGNED } });
    return signed > 0;
  }

  /** The round as the Content Manager sees it, before anything is stored: 404 unless the caller may read the project. */
  private async readable(contractId: string, user: AuthenticatedUser): Promise<Detailed> {
    const contract = await this.prisma.contract.findUnique({ where: { id: contractId }, include: CONTRACT_DETAIL });
    if (!contract) throw new NotFoundException('Contract not found');
    await this.access.project(contract.projectId, user, 'read');
    return contract;
  }

  /**
   * Draws the signed copies, then runs the short signing transaction; a failure of either takes back the signature
   * image and the copies already written to storage, so no object is ever left without its row.
   */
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
