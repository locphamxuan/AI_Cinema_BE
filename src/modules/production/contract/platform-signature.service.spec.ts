import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { PlatformSignatureService } from './platform-signature.service';
import { pngImage } from './template/template.fixtures';

describe('PlatformSignatureService', () => {
  const objects = new Map<string, Buffer>();
  const storage = {
    putBuffer: jest.fn((key: string, body: Buffer) => {
      objects.set(key, body);
      return Promise.resolve();
    }),
    read: jest.fn((key: string) => Promise.resolve(objects.get(key)!)),
    remove: jest.fn((key: string) => {
      objects.delete(key);
      return Promise.resolve();
    }),
  };
  type Row = { contractSignatureStorageKey: string | null; contractSignatureUpdatedAt: Date | null };
  let row: Row | null;
  const write = ({ data, update }: { data?: Partial<Row>; update?: Partial<Row> }) => {
    row = { contractSignatureStorageKey: null, contractSignatureUpdatedAt: null, ...row, ...(data ?? update) };
    return Promise.resolve(row);
  };
  const prisma = {
    platformSetting: {
      findUnique: jest.fn(() => Promise.resolve(row)),
      upsert: jest.fn(write),
      update: jest.fn(write),
    },
  };
  const service = new PlatformSignatureService(prisma as unknown as PrismaService, storage as unknown as ObjectStorage);
  const file = (buffer: Buffer, originalname = 'chu-ky.png') =>
    ({ buffer, originalname, size: buffer.length }) as Express.Multer.File;

  beforeEach(() => {
    jest.clearAllMocks();
    objects.clear();
    row = null;
  });

  it('keeps one AI Cinema signature image in the settings and replaces the previous one', async () => {
    await expect(service.get()).resolves.toEqual({ hasSignature: false, updatedAt: null });
    await service.upload(file(pngImage()), 'admin-1');
    const first = row!.contractSignatureStorageKey!;
    expect(first).toMatch(/^signatures\/platform\/[0-9a-f-]{36}\.png$/);

    const view = await service.upload(file(pngImage()), 'admin-2');

    expect(view.hasSignature).toBe(true);
    expect(row!.contractSignatureStorageKey).not.toBe(first);
    expect(objects.has(first)).toBe(false);
    expect(prisma.platformSetting.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ updatedById: 'admin-2' }) }),
    );
  });

  it('refuses an image that is not a signature, keeping the one on file', async () => {
    await expect(service.upload(file(Buffer.from('%PDF-1.7'), 'x.pdf'), 'admin-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.platformSetting.upsert).not.toHaveBeenCalled();
  });

  it('asks the Admin for the image before a Content Manager can sign, then gives it', async () => {
    await expect(service.forSigning()).rejects.toMatchObject({
      response: { details: { reason: 'PLATFORM_SIGNATURE_MISSING' } },
    });
    await expect(service.content()).rejects.toBeInstanceOf(NotFoundException);
    await service.upload(file(pngImage()), 'admin-1');

    await expect(service.forSigning()).resolves.toMatchObject({ mimeType: 'image/png', width: 300 });
  });

  it('removes the image from the settings and from storage, and does nothing when there is none', async () => {
    await service.remove('admin-1');
    expect(prisma.platformSetting.update).not.toHaveBeenCalled();
    await service.upload(file(pngImage()), 'admin-1');

    await service.remove('admin-1');

    expect(row!.contractSignatureStorageKey).toBeNull();
    expect(objects.size).toBe(0);
  });
});
