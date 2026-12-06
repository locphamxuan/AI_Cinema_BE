import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { removeQuietly } from 'src/infrastructure/storage/remove-quietly';
import { readSignatureImage, type SignatureImage } from './signature-image';

/** What the profile shows: whether a signature is on file and since when; never the storage key. */
export interface MySignatureView {
  hasSignature: boolean;
  updatedAt: Date | null;
}

const MIME_BY_EXTENSION: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg' };

/**
 * The signature image an Admin or a Studio account keeps in its own profile (04/12/2026). Since 06/12/2026 the
 * Content Manager keeps none: AI Cinema's block (Bên A) carries the image an Admin uploaded, whoever of the Content
 * Managers signs, and the studio's block carries the image of the studio account that signs.
 */
@Injectable()
export class MySignatureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
  ) {}

  async get(userId: string): Promise<MySignatureView> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { signatureStorageKey: true, signatureUpdatedAt: true },
    });
    return { hasSignature: Boolean(user.signatureStorageKey), updatedAt: user.signatureUpdatedAt };
  }

  /** Checks the image like a signing would (PNG/JPEG, legible size) and replaces the one on file. */
  async upload(userId: string, file: Express.Multer.File | undefined): Promise<MySignatureView> {
    const image = await readSignatureImage(file);
    const storageKey = `signatures/${userId}/${randomUUID()}.${image.extension}`;
    await this.storage.putBuffer(storageKey, image.buffer, image.mimeType, 'private');
    const previous = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { signatureStorageKey: true },
    });
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { signatureStorageKey: storageKey, signatureUpdatedAt: new Date() },
      select: { signatureUpdatedAt: true },
    });
    if (previous.signatureStorageKey) await removeQuietly(this.storage, previous.signatureStorageKey, 'private');
    return { hasSignature: true, updatedAt: updated.signatureUpdatedAt };
  }

  async remove(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { signatureStorageKey: true },
    });
    if (!user.signatureStorageKey) return;
    await this.prisma.user.update({
      where: { id: userId },
      data: { signatureStorageKey: null, signatureUpdatedAt: null },
    });
    await removeQuietly(this.storage, user.signatureStorageKey, 'private');
  }

  /** The image itself, for the profile preview. */
  async content(userId: string): Promise<StreamableFile> {
    const key = await this.keyOf(userId);
    if (!key) throw new NotFoundException('No signature image on file');
    return new StreamableFile(await this.storage.stream(key, 'private'), {
      type: MIME_BY_EXTENSION[key.slice(key.lastIndexOf('.') + 1)] ?? 'application/octet-stream',
      disposition: 'inline',
    });
  }

  /** The studio signer's own image for a signing; 400 when its profile holds none yet. */
  async forSigning(userId: string): Promise<SignatureImage> {
    const key = await this.keyOf(userId);
    if (!key) {
      throw new BadRequestException({
        message: 'Upload your signature image in your profile before signing a contract',
        details: { reason: 'SIGNATURE_IMAGE_MISSING' },
      });
    }
    return this.image(key);
  }

  /**
   * AI Cinema's image for a signing by a Content Manager: the one an active Admin uploaded most recently.
   * 400 when no Admin has uploaded one yet, so the Content Manager knows to ask the Admin.
   */
  async forPlatformSigning(): Promise<SignatureImage> {
    const admin = await this.prisma.user.findFirst({
      where: { role: UserRole.ADMIN, isActive: true, signatureStorageKey: { not: null } },
      orderBy: { signatureUpdatedAt: 'desc' },
      select: { signatureStorageKey: true },
    });
    if (!admin?.signatureStorageKey) {
      throw new BadRequestException({
        message: 'The Admin has not uploaded the AI Cinema signature image yet',
        details: { reason: 'PLATFORM_SIGNATURE_MISSING' },
      });
    }
    return this.image(admin.signatureStorageKey);
  }

  private async image(key: string): Promise<SignatureImage> {
    const buffer = await this.storage.read(key, 'private');
    return readSignatureImage({ buffer, originalname: key.slice(key.lastIndexOf('/') + 1) } as Express.Multer.File);
  }

  private async keyOf(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { signatureStorageKey: true } });
    return user?.signatureStorageKey ?? null;
  }
}
