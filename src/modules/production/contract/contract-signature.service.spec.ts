import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ContractDocumentSide } from '@prisma/client';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { ContractSignatureService } from './contract-signature.service';
import type { MySignatureService } from './my-signature.service';
import type { PlatformSignatureService } from './platform-signature.service';
import { readSignatureImage } from './signature-image';
import type { ContractTemplateService } from './template/contract-template.service';
import { pngImage } from './template/template.fixtures';

/** The signature images kept in the signers' profiles, by user id. */
const profiles = new Map<string, Express.Multer.File>();
/** Puts the image in a new signer's profile and returns that signer's id. */
const upload = (buffer: Buffer, originalname = 'chu-ky.png') => {
  const id = `signer-${profiles.size + 1}`;
  profiles.set(id, { buffer, originalname, size: buffer.length } as Express.Multer.File);
  return id;
};
const profileSignatures = { forSigning: jest.fn((id: string) => readSignatureImage(profiles.get(id))) };
/**
 * AI Cinema's image comes from the platform settings, whoever of the Content Managers signs (11/12/2026); here it is
 * the image uploaded last.
 */
const platformSignature = { forSigning: jest.fn(() => readSignatureImage([...profiles.values()].at(-1))) };

describe('ContractSignatureService', () => {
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
  const templates = {
    signer: jest.fn(),
    signedCopy: jest.fn(),
  };
  const tx = {
    contractSignature: { create: jest.fn(), findUnique: jest.fn(), findUniqueOrThrow: jest.fn() },
    contractDocument: { create: jest.fn() },
    contract: { findUniqueOrThrow: jest.fn() },
  };
  // `render` reads through the client outside the transaction; the same fake stands for both here.
  const service = new ContractSignatureService(
    tx as never,
    storage as unknown as ObjectStorage,
    templates as unknown as ContractTemplateService,
    profileSignatures as unknown as MySignatureService,
    platformSignature as unknown as PlatformSignatureService,
  );
  const documents = () => tx.contractDocument.create.mock.calls.map(([arg]) => (arg as { data: never }).data);

  beforeEach(() => {
    jest.clearAllMocks();
    objects.clear();
    profiles.clear();
    templates.signer.mockResolvedValue({ name: 'Nguyễn Thị Lan', title: 'Giám đốc' });
    templates.signedCopy.mockImplementation((_tx: unknown, _id: string, stamps: { side: string }[]) =>
      Promise.resolve(Buffer.from(`%PDF ${stamps.map((s) => s.side).join('+')}`)),
    );
    tx.contract.findUniqueOrThrow.mockResolvedValue({
      id: '9f2b4c6e-0000-4000-8000-000000000001',
      round: 2,
      createdAt: new Date('2026-11-20T03:00:00Z'),
    });
    tx.contractSignature.findUnique.mockResolvedValue(null);
  });

  it('takes the signer profile image and stores a copy under an unguessable private key before the transaction', async () => {
    const image = pngImage();
    const prepared = await service.prepare('p1', ContractDocumentSide.STUDIO, upload(image));

    expect(prepared.image.storageKey).toMatch(/^contracts\/p1\/signature-studio-[0-9a-f-]{36}\.png$/);
    expect(prepared.image).toMatchObject({ mimeType: 'image/png', width: 300, height: 100 });
    expect(prepared.image.checksum).toBe(createHash('sha256').update(image).digest('hex'));
    expect(storage.putBuffer).toHaveBeenCalledWith(prepared.image.storageKey, image, 'image/png', 'private');
    expect(prepared.written).toEqual([prepared.image.storageKey]);
  });

  it("draws the platform's image on AI Cinema's side, never the signing Content Manager's own", async () => {
    upload(pngImage());
    const prepared = await service.prepare('p1', ContractDocumentSide.ADMIN, 'content-manager-without-image');

    expect(platformSignature.forSigning).toHaveBeenCalled();
    expect(profileSignatures.forSigning).not.toHaveBeenCalled();
    expect(prepared.image.storageKey).toMatch(/^contracts\/p1\/signature-admin-[0-9a-f-]{36}\.png$/);
  });

  it('refuses a signer without a profile image or with one that is not a signature image, and stores nothing', async () => {
    await expect(service.prepare('p1', ContractDocumentSide.ADMIN, 'nobody')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.prepare('p1', ContractDocumentSide.ADMIN, upload(Buffer.from('%PDF-1.7 signed'), 'hop-dong.pdf')),
    ).rejects.toThrow(/must be one of \.png, \.jpg, \.jpeg/);
    expect(storage.putBuffer).not.toHaveBeenCalled();
  });

  it('draws and stores the copy before the transaction, then records the signature and the copy in it', async () => {
    const prepared = await service.prepare('p1', ContractDocumentSide.STUDIO, upload(pngImage()));

    await service.render('c1', prepared, 'u1', false);
    expect(tx.contractSignature.create).not.toHaveBeenCalled();
    await service.attach(tx as never, 'c1', prepared, 'u1', false);

    expect(tx.contractSignature.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractId: 'c1',
        side: 'STUDIO',
        signerName: 'Nguyễn Thị Lan',
        signerTitle: 'Giám đốc',
        uploadedById: 'u1',
        signedAt: prepared.signedAt,
      }),
    });
    expect(templates.signer).toHaveBeenCalledWith(tx, 'c1', 'STUDIO');
    expect(documents()).toEqual([
      expect.objectContaining({
        side: 'STUDIO',
        fileName: 'hop-dong-studio-da-ky-AIC-2026-9F2B4C6E-R2.pdf',
        mimeType: 'application/pdf',
        uploadedById: 'u1',
      }),
    ]);
    expect(prepared.written).toHaveLength(2);
    expect(objects.get(prepared.written[1])!.toString()).toBe('%PDF STUDIO');
  });

  it('renders the FINAL copy with both signatures when the second side signs', async () => {
    objects.set('contracts/p1/signature-studio-x.png', pngImage());
    tx.contractSignature.findUnique.mockResolvedValue({ id: 'sig-studio' });
    tx.contractSignature.findUniqueOrThrow.mockResolvedValue({
      side: 'STUDIO',
      storageKey: 'contracts/p1/signature-studio-x.png',
      signerName: 'Lan',
      signerTitle: 'Giám đốc',
      signedAt: new Date('2026-11-20T03:00:00Z'),
    });
    const prepared = await service.prepare('p1', ContractDocumentSide.ADMIN, upload(pngImage()));

    await service.render('c1', prepared, 'admin', true);
    await service.attach(tx as never, 'c1', prepared, 'admin', true);

    expect(tx.contractSignature.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { contractId_side: { contractId: 'c1', side: 'STUDIO' } },
    });
    expect(documents().map((d: { side: string; uploadedById: string | null }) => [d.side, d.uploadedById])).toEqual([
      ['ADMIN', 'admin'],
      ['FINAL', null],
    ]);
    expect(objects.get(prepared.written[2])!.toString()).toBe('%PDF ADMIN+STUDIO');
  });

  it('refuses to complete a round the other side has not signed', async () => {
    const prepared = await service.prepare('p1', ContractDocumentSide.ADMIN, upload(pngImage()));
    await expect(service.render('c1', prepared, 'admin', true)).rejects.toBeInstanceOf(ConflictException);
  });

  it('draws the next round a counter-offer opens, with the cost proposed', async () => {
    const prepared = await service.prepare('p1', ContractDocumentSide.ADMIN, upload(pngImage()));
    const next = { id: 'c2', round: 3, createdAt: new Date('2026-12-03T03:00:00Z'), costVnd: 90n };

    await service.render('c1', prepared, 'admin', false, next);

    expect(templates.signedCopy).toHaveBeenCalledWith(tx, 'c1', expect.any(Array), next);
  });

  it('records nothing for a signature whose copies were never drawn', async () => {
    const prepared = await service.prepare('p1', ContractDocumentSide.ADMIN, upload(pngImage()));
    await expect(service.attach(tx as never, 'c1', prepared, 'admin', false)).rejects.toThrow(/rendered before/);
    expect(tx.contractSignature.create).not.toHaveBeenCalled();
  });

  it('names a round whose earlier signature has no image, before anything is uploaded', async () => {
    await expect(service.assertCounterpartSigned(tx as never, 'c1', ContractDocumentSide.STUDIO)).rejects.toMatchObject(
      {
        response: {
          message: "The other side's signature image of this round is missing; the round must be sent again",
          details: { reason: 'COUNTERPART_SIGNATURE_MISSING', contractId: 'c1' },
        },
      },
    );
    expect(tx.contractSignature.findUnique).toHaveBeenCalledWith({
      where: { contractId_side: { contractId: 'c1', side: 'ADMIN' } },
      select: { id: true },
    });
    tx.contractSignature.findUnique.mockResolvedValue({ id: 'sig-admin' });
    await expect(
      service.assertCounterpartSigned(tx as never, 'c1', ContractDocumentSide.STUDIO),
    ).resolves.toBeUndefined();
  });

  it('takes back every object it wrote when the signing transaction failed', async () => {
    const prepared = await service.prepare('p1', ContractDocumentSide.STUDIO, upload(pngImage()));
    await service.render('c1', prepared, 'u1', false);
    expect(objects.size).toBe(2);

    await service.discard(prepared);

    expect(objects.size).toBe(0);
  });
});
