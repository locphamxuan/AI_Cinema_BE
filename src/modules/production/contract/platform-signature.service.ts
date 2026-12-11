import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { removeQuietly } from 'src/infrastructure/storage/remove-quietly';
import { readSignatureImage, type SignatureImage } from './signature-image';
import { readStoredSignature, streamSignature, type SignatureView } from './signature-store';

const SETTING_ID = 'default';

/**
 * AI Cinema's signature image (11/12/2026): kept in the platform settings, on the contract tab, rather than in one
 * Admin's profile, so every contract is sent and signed by the platform itself. It is drawn into Bên A of every
 * contract a Content Manager signs; only an Admin may change it.
 */
@Injectable()
export class PlatformSignatureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
  ) {}

  async get(): Promise<SignatureView> {
    const row = await this.row();
    return {
      hasSignature: Boolean(row?.contractSignatureStorageKey),
      updatedAt: row?.contractSignatureUpdatedAt ?? null,
    };
  }

  /** Checks the image like a signing would (PNG/JPEG, legible size) and replaces the one on file. */
  async upload(file: Express.Multer.File | undefined, updatedById: string): Promise<SignatureView> {
    const image = await readSignatureImage(file);
    const storageKey = `signatures/platform/${randomUUID()}.${image.extension}`;
    await this.storage.putBuffer(storageKey, image.buffer, image.mimeType, 'private');
    const previous = await this.row();
    const data = { contractSignatureStorageKey: storageKey, contractSignatureUpdatedAt: new Date(), updatedById };
    const updated = await this.prisma.platformSetting.upsert({
      where: { id: SETTING_ID },
      create: { id: SETTING_ID, ...data },
      update: data,
      select: { contractSignatureUpdatedAt: true },
    });
    if (previous?.contractSignatureStorageKey) {
      await removeQuietly(this.storage, previous.contractSignatureStorageKey, 'private');
    }
    return { hasSignature: true, updatedAt: updated.contractSignatureUpdatedAt };
  }

  async remove(updatedById: string): Promise<void> {
    const key = (await this.row())?.contractSignatureStorageKey;
    if (!key) return;
    await this.prisma.platformSetting.update({
      where: { id: SETTING_ID },
      data: { contractSignatureStorageKey: null, contractSignatureUpdatedAt: null, updatedById },
    });
    await removeQuietly(this.storage, key, 'private');
  }

  /** The image itself, for the settings preview. */
  async content(): Promise<StreamableFile> {
    const key = (await this.row())?.contractSignatureStorageKey;
    if (!key) throw new NotFoundException('No AI Cinema signature image on file');
    return streamSignature(this.storage, key);
  }

  /** The image a Content Manager signs with; 400 when the Admin has not put one in the settings yet. */
  async forSigning(): Promise<SignatureImage> {
    const key = (await this.row())?.contractSignatureStorageKey;
    if (!key) {
      throw new BadRequestException({
        message: 'The Admin has not uploaded the AI Cinema signature image in the platform settings yet',
        details: { reason: 'PLATFORM_SIGNATURE_MISSING' },
      });
    }
    return readStoredSignature(this.storage, key);
  }

  private row() {
    return this.prisma.platformSetting.findUnique({
      where: { id: SETTING_ID },
      select: { contractSignatureStorageKey: true, contractSignatureUpdatedAt: true },
    });
  }
}
