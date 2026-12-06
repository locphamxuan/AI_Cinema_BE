import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { MySignatureService } from './my-signature.service';
import { pngImage } from './template/template.fixtures';

describe('MySignatureService', () => {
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
  let row: { signatureStorageKey: string | null; signatureUpdatedAt: Date | null };
  const prisma = {
    user: {
      findUnique: jest.fn(() => Promise.resolve(row)),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(row)),
      findFirst: jest.fn(() => Promise.resolve(row.signatureStorageKey ? row : null)),
      update: jest.fn(({ data }: { data: typeof row }) => {
        row = { ...row, ...data };
        return Promise.resolve(row);
      }),
    },
  };
  const service = new MySignatureService(prisma as unknown as PrismaService, storage as unknown as ObjectStorage);
  const file = (buffer: Buffer, originalname = 'chu-ky.png') =>
    ({ buffer, originalname, size: buffer.length }) as Express.Multer.File;

  beforeEach(() => {
    jest.clearAllMocks();
    objects.clear();
    row = { signatureStorageKey: null, signatureUpdatedAt: null };
  });

  it('keeps one signature image per account and replaces the previous one', async () => {
    await expect(service.get('u1')).resolves.toEqual({ hasSignature: false, updatedAt: null });
    await service.upload('u1', file(pngImage()));
    const first = row.signatureStorageKey!;
    expect(first).toMatch(/^signatures\/u1\/[0-9a-f-]{36}\.png$/);

    const view = await service.upload('u1', file(pngImage()));

    expect(view.hasSignature).toBe(true);
    expect(row.signatureStorageKey).not.toBe(first);
    expect(objects.has(first)).toBe(false);
    expect(objects.size).toBe(1);
  });

  it('refuses an image that is not a signature, keeping the one on file', async () => {
    await expect(service.upload('u1', file(Buffer.from('%PDF-1.7'), 'x.pdf'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('gives the image for signing, and asks for one in the profile when there is none', async () => {
    await expect(service.forSigning('u1')).rejects.toMatchObject({
      response: { details: { reason: 'SIGNATURE_IMAGE_MISSING' } },
    });
    await expect(service.content('u1')).rejects.toBeInstanceOf(NotFoundException);
    await service.upload('u1', file(pngImage()));

    await expect(service.forSigning('u1')).resolves.toMatchObject({ mimeType: 'image/png', width: 300 });
  });

  it("gives AI Cinema's image from the latest active Admin upload, and names the Admin when there is none", async () => {
    await expect(service.forPlatformSigning()).rejects.toMatchObject({
      response: { details: { reason: 'PLATFORM_SIGNATURE_MISSING' } },
    });
    await service.upload('admin-1', file(pngImage()));

    await expect(service.forPlatformSigning()).resolves.toMatchObject({ mimeType: 'image/png', width: 300 });
    expect(prisma.user.findFirst).toHaveBeenLastCalledWith({
      where: { role: 'ADMIN', isActive: true, signatureStorageKey: { not: null } },
      orderBy: { signatureUpdatedAt: 'desc' },
      select: { signatureStorageKey: true },
    });
  });

  it('removes the image from the profile and from storage', async () => {
    await service.upload('u1', file(pngImage()));
    await service.remove('u1');
    expect(row.signatureStorageKey).toBeNull();
    expect(objects.size).toBe(0);
  });
});
