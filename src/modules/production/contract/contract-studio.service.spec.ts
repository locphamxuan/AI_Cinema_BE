import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ContractDocumentSide, ContractProposedBy, ContractStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import type { ContractCompletionService } from './contract-completion.service';
import type { ContractHandoffService } from './contract-handoff.service';
import type { ContractSignatureService, PreparedSignature } from './contract-signature.service';
import { StudioContractService } from './contract-studio.service';

const ACTOR = { studioId: 's1', userId: 'studio-user' };
const SHARES = { svodSharePercent: 20, tvodSharePercent: 20 };
const SETTINGS = {
  defaultSvodSharePercent: 20,
  defaultTvodSharePercent: 20,
  maxSvodSharePercent: 50,
  maxTvodSharePercent: 50,
};
const SIGNED_AT = new Date('2026-11-10T06:00:00.000Z');
const PREPARED: PreparedSignature = {
  projectId: 'p1',
  side: ContractDocumentSide.STUDIO,
  signedAt: SIGNED_AT,
  image: {
    buffer: Buffer.from('png'),
    mimeType: 'image/png',
    extension: 'png',
    width: 300,
    height: 100,
    storageKey: 'contracts/p1/signature-studio-k.png',
    checksum: 'b'.repeat(64),
  },
  written: ['contracts/p1/signature-studio-k.png'],
};

const PROFILE = {
  contactName: 'Lan',
  phone: '028 3822 1234',
  address: '12 Nguyễn Huệ, Quận 1',
  taxCode: '0312345678-001',
  bankAccount: '0123456789',
  bankName: 'ACB',
  representativeTitle: 'Giám đốc',
};

const contract = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  projectId: 'p1',
  studioId: 's1',
  handoffId: null,
  round: 1,
  costVnd: null,
  svodSharePercent: null,
  tvodSharePercent: null,
  status: ContractStatus.SENT,
  terms: 'Điều khoản',
  adminSignedAt: null,
  adminSignedById: null,
  studioSignedAt: null,
  createdById: 'admin',
  project: { id: 'p1', status: 'DRAFT', managerId: 'rev', creatorId: 'cre', movie: { title: 'Phim' } },
  studio: { id: 's1', name: 'Studio A' },
  handoff: null,
  createdBy: { id: 'admin', fullName: 'Admin' },
  adminSignedBy: null,
  documents: [],
  ...overrides,
});

describe('StudioContractService', () => {
  const db = {
    contract: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    studio: { findUniqueOrThrow: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)) };
  const signatures = {
    prepare: jest.fn(),
    render: jest.fn(),
    attach: jest.fn(),
    discard: jest.fn(),
    assertCounterpartSigned: jest.fn(),
  };
  const completion = { complete: jest.fn() };
  const notifications = { notify: jest.fn(), adminIds: jest.fn(), studioAccountIds: jest.fn() };
  const auditLog = { record: jest.fn() };
  const handoffs = { budgetOf: jest.fn(), ceiling: jest.fn() };
  const settings = { get: jest.fn() };
  const service = new StudioContractService(
    prisma as unknown as PrismaService,
    signatures as unknown as ContractSignatureService,
    completion as unknown as ContractCompletionService,
    notifications as unknown as NotificationService,
    auditLog as unknown as AuditLogService,
    handoffs as unknown as ContractHandoffService,
    settings as unknown as PlatformSettingService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    settings.get.mockResolvedValue(SETTINGS);
    notifications.adminIds.mockResolvedValue(['admin']);
    notifications.studioAccountIds.mockResolvedValue(['studio-user']);
    db.contract.findUnique.mockResolvedValue({ id: 'c1', studioId: 's1', project: { status: 'DRAFT' } });
    signatures.prepare.mockResolvedValue(PREPARED);
    db.studio.findUniqueOrThrow.mockResolvedValue(PROFILE);
    completion.complete.mockImplementation((_tx, id: string) => Promise.resolve(contract({ id, status: 'SIGNED' })));
  });

  it('lists the rounds of the studio, each with its budget', async () => {
    db.contract.findMany.mockResolvedValue([contract(), contract({ id: 'c2', status: ContractStatus.SIGNED })]);
    handoffs.budgetOf.mockResolvedValueOnce(200_000_000).mockResolvedValueOnce(170_000_000);

    const rounds = await service.forStudio('s1');

    expect(db.contract.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { studioId: 's1' } }));
    expect(rounds.map((r) => [r.id, r.budgetVnd])).toEqual([
      ['c1', 200_000_000],
      ['c2', 170_000_000],
    ]);
    expect(handoffs.budgetOf).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: 'c1' }));
  });

  it('takes a quote above the offered value: the studio proposes another price (owner, 2026-12-01)', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.contract.findUniqueOrThrow
      .mockResolvedValueOnce(contract())
      .mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED }));
    handoffs.ceiling.mockResolvedValue(200_000_000);

    await service.propose('c1', { costVnd: 250_000_000 }, ACTOR);

    expect(db.contract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          costVnd: 250_000_000n,
          ceilingVnd: 200_000_000n,
          proposedBy: ContractProposedBy.STUDIO,
        }),
      }),
    );
  });

  it('signs at the budget ceiling printed on the contract when the studio sends no cost', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.contract.findUniqueOrThrow
      .mockResolvedValueOnce(contract())
      .mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED }));
    handoffs.ceiling.mockResolvedValue(200_000_000);

    await service.propose('c1', {}, ACTOR);

    expect(signatures.prepare).toHaveBeenCalledWith('p1', ContractDocumentSide.STUDIO, ACTOR.userId);
    expect(handoffs.ceiling).toHaveBeenCalledWith(db, 'p1', null);
    expect(db.contract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          costVnd: 200_000_000n,
          ceilingVnd: 200_000_000n,
          ...SHARES,
          // The budget and shares printed on the template stay AI Cinema's offer (owner, 05/12/2026).
          proposedBy: ContractProposedBy.ADMIN,
        }),
      }),
    );
  });

  it('takes other revenue shares at the budget as the studio offer, drawn into its signed copy', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.contract.findUniqueOrThrow
      .mockResolvedValueOnce(contract())
      .mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED }));
    handoffs.ceiling.mockResolvedValue(200_000_000);

    await service.propose('c1', { tvodSharePercent: 35 }, ACTOR);

    expect(signatures.render).toHaveBeenCalledWith(
      'c1',
      PREPARED,
      ACTOR.userId,
      false,
      expect.objectContaining({ svodSharePercent: 20, tvodSharePercent: 35 }),
    );
    expect(db.contract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          costVnd: 200_000_000n,
          svodSharePercent: 20,
          tvodSharePercent: 35,
          proposedBy: ContractProposedBy.STUDIO,
        }),
      }),
    );
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { costVnd: 200_000_000, svodSharePercent: 20, tvodSharePercent: 35 } }),
      db,
    );
  });

  it('refuses a share above the ceiling before storing the signature', async () => {
    db.contract.findFirst.mockResolvedValue(contract());

    await expect(service.propose('c1', { svodSharePercent: 51 }, ACTOR)).rejects.toMatchObject({
      response: { details: { reason: 'SHARE_ABOVE_CEILING' } },
    });
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('serves the share defaults and ceilings to the signing form', async () => {
    await expect(service.shareLimits()).resolves.toEqual({
      defaults: SHARES,
      max: { svodSharePercent: 50, tvodSharePercent: 50 },
    });
  });

  it('records the ceiling of the day next to a lower cost, so every copy of the round prints it', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.contract.findUniqueOrThrow
      .mockResolvedValueOnce(contract())
      .mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED }));
    handoffs.ceiling.mockResolvedValue(200_000_000);

    await service.propose('c1', { costVnd: 150_000_000 }, ACTOR);

    expect(db.contract.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ costVnd: 150_000_000n, ceilingVnd: 200_000_000n }) }),
    );
  });

  it('refuses to sign at the ceiling when no budget is left, keeping nothing it stored', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.contract.findUniqueOrThrow.mockResolvedValue(contract());
    handoffs.ceiling.mockResolvedValue(0);

    await expect(service.propose('c1', {}, ACTOR)).rejects.toMatchObject({
      response: { details: { reason: 'NO_BUDGET_LEFT' } },
    });

    expect(db.contract.update).not.toHaveBeenCalled();
    expect(signatures.discard).toHaveBeenCalledWith(PREPARED);
  });

  it('blocks signing until the studio legal profile is complete, storing nothing', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.studio.findUniqueOrThrow.mockResolvedValue({ ...PROFILE, address: null, representativeTitle: '' });

    await expect(service.propose('c1', {}, ACTOR)).rejects.toMatchObject({
      response: { details: { reason: 'STUDIO_PROFILE_INCOMPLETE', missing: ['address', 'representativeTitle'] } },
    });
    expect(db.studio.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 's1' } }));
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('fills in the cost and records the studio signature on the template', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.contract.findUniqueOrThrow
      .mockResolvedValueOnce(contract())
      .mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED, costVnd: 150_000_000n }));

    const proposed = await service.propose('c1', { costVnd: 150_000_000 }, ACTOR);

    expect(signatures.prepare).toHaveBeenCalledWith('p1', ContractDocumentSide.STUDIO, ACTOR.userId);
    expect(db.contract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: ContractStatus.STUDIO_SIGNED, studioSignedAt: SIGNED_AT }),
      }),
    );
    expect(signatures.attach).toHaveBeenCalledWith(db, 'c1', PREPARED, 'studio-user', false);
    expect(proposed.status).toBe(ContractStatus.STUDIO_SIGNED);
    expect(completion.complete).not.toHaveBeenCalled();
  });

  it('never touches a round belonging to another studio', async () => {
    db.contract.findFirst.mockResolvedValue(null);
    await expect(service.propose('c1', { costVnd: 1_000 }, { studioId: 'other', userId: 'u' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it("completes the contract when the studio signs the Admin's counter with its signature", async () => {
    const countered = contract({ status: ContractStatus.ADMIN_COUNTERED, costVnd: 160_000_000n });
    db.contract.findFirst.mockResolvedValue(countered);
    db.contract.findUniqueOrThrow.mockResolvedValue(countered);

    await service.studioSign('c1', ACTOR);

    expect(signatures.attach).toHaveBeenCalledWith(db, 'c1', PREPARED, 'studio-user', true);
    expect(signatures.attach.mock.invocationCallOrder[0]).toBeLessThan(db.contract.update.mock.invocationCallOrder[0]);
    expect(db.contract.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { status: ContractStatus.SIGNED, studioSignedAt: SIGNED_AT },
    });
    expect(completion.complete).toHaveBeenCalledWith(db, 'c1', null);
  });

  it('refuses to sign a round the Admin has not countered, and only one side may answer a round', async () => {
    db.contract.findFirst.mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED }));
    await expect(service.studioSign('c1', ACTOR)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.propose('c1', { costVnd: 1_000 }, ACTOR)).rejects.toBeInstanceOf(ConflictException);
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it("answers the Admin's counter with another price in a new round the studio signed", async () => {
    const countered = contract({ status: ContractStatus.ADMIN_COUNTERED, costVnd: 160_000_000n });
    db.contract.findFirst.mockResolvedValue(countered);
    db.contract.findUniqueOrThrow
      .mockResolvedValueOnce(countered)
      .mockResolvedValue(contract({ id: 'c3', round: 2, status: ContractStatus.STUDIO_SIGNED }));
    db.contract.create.mockResolvedValue(contract({ id: 'c3', round: 2, status: ContractStatus.STUDIO_SIGNED }));
    handoffs.ceiling.mockResolvedValue(190_000_000);

    const next = await service.studioCounter('c1', { costVnd: 180_000_000, ...SHARES }, ACTOR);

    expect(db.contract.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ studioSignedAt: SIGNED_AT, round: 2, ceilingVnd: 190_000_000n, ...SHARES }),
      }),
    );
    expect(signatures.attach).toHaveBeenCalledWith(db, 'c3', PREPARED, 'studio-user', false);
    expect(next.status).toBe(ContractStatus.STUDIO_SIGNED);
    expect(completion.complete).not.toHaveBeenCalled();
    // The studio just acted: the Admin hears about it in the app, nothing is mailed back to the studio.
  });

  it('refuses to sign an Admin counter that has no Admin signature image, storing nothing', async () => {
    db.contract.findFirst.mockResolvedValue(contract({ status: ContractStatus.ADMIN_COUNTERED, costVnd: 1_000n }));
    signatures.assertCounterpartSigned.mockRejectedValueOnce(new ConflictException('missing'));

    await expect(service.studioSign('c1', ACTOR)).rejects.toThrow('missing');
    expect(signatures.assertCounterpartSigned).toHaveBeenCalledWith(prisma, 'c1', ContractDocumentSide.STUDIO);
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it("refuses a counter at the Admin's own offer, storing nothing", async () => {
    db.contract.findFirst.mockResolvedValue(
      contract({ status: ContractStatus.ADMIN_COUNTERED, costVnd: 160_000_000n, ...SHARES }),
    );

    await expect(service.studioCounter('c1', { costVnd: 160_000_000, ...SHARES }, ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('takes the stored objects back when the transaction fails', async () => {
    db.contract.findFirst.mockResolvedValue(contract());
    db.contract.findUniqueOrThrow.mockResolvedValue(contract({ status: ContractStatus.SIGNED }));
    await expect(service.propose('c1', { costVnd: 1_000 }, ACTOR)).rejects.toBeInstanceOf(ConflictException);
    expect(signatures.discard).toHaveBeenCalledWith(PREPARED);
  });
});
