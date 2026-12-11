import { StreamableFile } from '@nestjs/common';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { readSignatureImage, type SignatureImage } from './signature-image';

/** What a settings screen or a profile shows: whether a signature is on file and since when; never the storage key. */
export interface SignatureView {
  hasSignature: boolean;
  updatedAt: Date | null;
}

const MIME_BY_EXTENSION: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg' };

/** A stored signature image, checked again so a signing never draws a picture that would not print. */
export async function readStoredSignature(storage: ObjectStorage, key: string): Promise<SignatureImage> {
  const buffer = await storage.read(key, 'private');
  return readSignatureImage({ buffer, originalname: key.slice(key.lastIndexOf('/') + 1) } as Express.Multer.File);
}

/** A stored signature image streamed for a preview. */
export async function streamSignature(storage: ObjectStorage, key: string): Promise<StreamableFile> {
  return new StreamableFile(await storage.stream(key, 'private'), {
    type: MIME_BY_EXTENSION[key.slice(key.lastIndexOf('.') + 1)] ?? 'application/octet-stream',
    disposition: 'inline',
  });
}
