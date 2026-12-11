import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { removeQuietly } from 'src/infrastructure/storage/remove-quietly';
import { readSignatureImage, type SignatureImage } from './signature-image';
import { readStoredSignature, streamSignature, type SignatureView } from './signature-store';

/**
 * The signature image a Studio account keeps in its own profile (04/12/2026), drawn into the studio's block (Bên B)
 * of the contracts it signs. AI Cinema's block carries the platform's image from the settings (11/12/2026).
 */
@Injectable()
export class MySignatureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
  ) {}

  async get(userId: string): Promise<SignatureView> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { signatureStorageKey: true, signatureUpdatedAt: true },
    });
    return { hasSignature: Boolean(user.signatureStorageKey), updatedAt: user.signatureUpdatedAt };
  }

  /** Checks the image like a signing would (PNG/JPEG, legible size) and replaces the one on file. */
  async upload(userId: string, file: Express.Multer.File | undefined): Promise<SignatureView> {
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
    return streamSignature(this.storage, key);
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
    return readStoredSignature(this.storage, key);
  }

  private async keyOf(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { signatureStorageKey: true } });
    return user?.signatureStorageKey ?? null;
  }
}
