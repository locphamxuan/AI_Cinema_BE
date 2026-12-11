import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, Injectable } from '@nestjs/common';
import { ContractDocumentSide } from '@prisma/client';
import { FILE_KINDS } from 'src/common/validation/uploaded-file';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { removeQuietly } from 'src/infrastructure/storage/remove-quietly';
import { MySignatureService } from './my-signature.service';
import { PlatformSignatureService } from './platform-signature.service';
import type { SignatureImage } from './signature-image';
import type { ContractSide, SignatureStamp } from './template/contract-template-pdf';
import { contractNo, ContractTemplateService, type RoundOverrides } from './template/contract-template.service';

/** One party of a contract: ADMIN = AI Cinema (Bên A, signed by the Content Manager) or STUDIO (Bên B); FINAL is the system's copy, never a signer. */
export type SigningSide = typeof ContractDocumentSide.ADMIN | typeof ContractDocumentSide.STUDIO;

/** A signature image validated and written to private storage, waiting for the signing transaction. */
export interface PreparedSignature {
  projectId: string;
  side: SigningSide;
  signedAt: Date;
  image: SignatureImage & { storageKey: string; checksum: string };
  /** Every object written for this signing, taken back by `discard` if the transaction fails. */
  written: string[];
  /** Set by `render`: who signs for the side, as the copy prints it. */
  signer?: { name: string; title: string };
  /** Set by `render`: the signed copies already stored, recorded by `attach`. */
  copies?: RenderedCopy[];
}

/** A signed copy rendered and stored before the signing transaction. */
interface RenderedCopy {
  side: ContractDocumentSide;
  storageKey: string;
  sizeBytes: number;
  checksum: string;
  uploadedById: string | null;
}

const COPY_NAMES: Record<ContractDocumentSide, string> = {
  ADMIN: 'hop-dong-ai-cinema-da-ky',
  STUDIO: 'hop-dong-studio-da-ky',
  FINAL: 'hop-dong-du-chu-ky',
};

const sha256 = (body: Buffer) => createHash('sha256').update(body).digest('hex');
const otherSide = (side: SigningSide): SigningSide =>
  side === ContractDocumentSide.ADMIN ? ContractDocumentSide.STUDIO : ContractDocumentSide.ADMIN;

/**
 * MF-1 signing by signature image (22/11/2026): each side has a picture of its signature on file (AI Cinema's is
 * kept in the platform settings, 11/12/2026); the system draws it
 * into that side's block of the very contract template the unsigned copy is rendered from, so the studio-signed
 * and the FINAL copies have exactly its layout. `prepare` checks and stores the image, then `render` draws and stores
 * the signed copies, both before the signing transaction: drawing a PDF and writing to storage are slow while the
 * server is busy processing films, and the transaction must stay short (03/12/2026). `attach` only records rows
 * inside it; `discard` takes back every object a failed signing left, so the database never points at an object
 * that is not there and vice versa.
 */
@Injectable()
export class ContractSignatureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
    private readonly templates: ContractTemplateService,
    private readonly profileSignatures: MySignatureService,
    private readonly platformSignature: PlatformSignatureService,
  ) {}

  /**
   * Takes the signature image (400 when there is none) and stores a copy for this round, so changing the profile
   * image later never changes a signed contract. AI Cinema's side (ADMIN) always carries the platform's image from the
   * settings, whoever of the Content Managers signs (11/12/2026); the studio's side carries the signing account's own.
   */
  async prepare(projectId: string, side: SigningSide, signerId: string) {
    const image =
      side === ContractDocumentSide.ADMIN
        ? await this.platformSignature.forSigning()
        : await this.profileSignatures.forSigning(signerId);
    const storageKey = `contracts/${projectId}/signature-${side.toLowerCase()}-${randomUUID()}.${image.extension}`;
    await this.storage.putBuffer(storageKey, image.buffer, image.mimeType, 'private');
    const prepared: PreparedSignature = {
      projectId,
      side,
      signedAt: new Date(),
      image: { ...image, storageKey, checksum: sha256(image.buffer) },
      written: [storageKey],
    };
    return prepared;
  }

  /**
   * Before a side completes a round: the other side's signature image must be on record, or there is nothing to draw
   * beside it. Only a round signed before signature images (22/11/2026) lacks it; such rounds are re-opened by the
   * migration 20261124100000, so this is the clear 409 left for any that slipped through.
   */
  async assertCounterpartSigned(db: PrismaTx, contractId: string, side: SigningSide): Promise<void> {
    const other = await db.contractSignature.findUnique({
      where: { contractId_side: { contractId, side: otherSide(side) } },
      select: { id: true },
    });
    if (other) return;
    throw new ConflictException({
      message: "The other side's signature image of this round is missing; the round must be sent again",
      details: { reason: 'COUNTERPART_SIGNATURE_MISSING', contractId },
    });
  }

  /**
   * Before the signing transaction: draws the copy carrying the signature and, when it is the second signature of
   * the round, the FINAL copy with both, and stores them. `overrides` is what the signing is about to change on the
   * round (the cost proposed, or the next round a counter-offer opens), so the copies print it.
   */
  async render(
    contractId: string,
    prepared: PreparedSignature,
    uploadedById: string,
    completes: boolean,
    overrides: RoundOverrides = {},
  ): Promise<void> {
    const { side, signedAt, image } = prepared;
    const signer = await this.templates.signer(this.prisma, contractId, side);
    const mine: SignatureStamp = {
      side,
      image: image.buffer,
      signerName: signer.name,
      signerTitle: signer.title,
      signedAt,
    };
    const copies = [await this.storeCopy(contractId, prepared, side, [mine], uploadedById, overrides)];
    if (completes) {
      await this.assertCounterpartSigned(this.prisma, contractId, side);
      const other = await this.prisma.contractSignature.findUniqueOrThrow({
        where: { contractId_side: { contractId, side: otherSide(side) } },
      });
      const theirs: SignatureStamp = {
        side: other.side as ContractSide,
        image: await this.storage.read(other.storageKey, 'private'),
        signerName: other.signerName,
        signerTitle: other.signerTitle,
        signedAt: other.signedAt,
      };
      copies.push(
        await this.storeCopy(contractId, prepared, ContractDocumentSide.FINAL, [mine, theirs], null, overrides),
      );
    }
    prepared.signer = signer;
    prepared.copies = copies;
  }

  /**
   * Inside the signing transaction, once the round the signature belongs to exists: records the signature and the
   * copies `render` stored. Only rows are written here, so the transaction never waits on a PDF or on storage.
   */
  async attach(
    tx: PrismaTx,
    contractId: string,
    prepared: PreparedSignature,
    uploadedById: string,
    completes: boolean,
  ): Promise<void> {
    const { side, signedAt, image, signer, copies } = prepared;
    if (!signer || !copies) throw new Error('Signed copies must be rendered before the signing transaction');
    if (completes) await this.assertCounterpartSigned(tx, contractId, side);
    await tx.contractSignature.create({
      data: {
        contractId,
        side,
        storageKey: image.storageKey,
        mimeType: image.mimeType,
        sizeBytes: image.buffer.length,
        width: image.width,
        height: image.height,
        checksum: image.checksum,
        signerName: signer.name,
        signerTitle: signer.title,
        signedAt,
        uploadedById,
      },
    });
    const contract = await tx.contract.findUniqueOrThrow({
      where: { id: contractId },
      select: { id: true, round: true, createdAt: true },
    });
    for (const copy of copies) {
      await tx.contractDocument.create({
        data: {
          contractId,
          side: copy.side,
          storageKey: copy.storageKey,
          fileName: `${COPY_NAMES[copy.side]}-${contractNo(contract)}.pdf`,
          mimeType: FILE_KINDS.pdf.mimeType,
          sizeBytes: BigInt(copy.sizeBytes),
          checksum: copy.checksum,
          uploadedById: copy.uploadedById,
          uploadedAt: signedAt,
        },
      });
    }
  }

  /** Takes back the objects a failed signing left behind. */
  async discard(prepared: PreparedSignature): Promise<void> {
    for (const key of prepared.written) await removeQuietly(this.storage, key, 'private');
  }

  /** Renders the contract with the given signatures and stores it under an unguessable key. */
  private async storeCopy(
    contractId: string,
    prepared: PreparedSignature,
    side: ContractDocumentSide,
    stamps: SignatureStamp[],
    uploadedById: string | null,
    overrides: RoundOverrides,
  ): Promise<RenderedCopy> {
    const body = await this.templates.signedCopy(this.prisma, contractId, stamps, overrides);
    const storageKey = `contracts/${prepared.projectId}/${side.toLowerCase()}-${randomUUID()}.pdf`;
    await this.storage.putBuffer(storageKey, body, FILE_KINDS.pdf.mimeType, 'private');
    prepared.written.push(storageKey);
    return { side, storageKey, sizeBytes: body.length, checksum: sha256(body), uploadedById };
  }
}
