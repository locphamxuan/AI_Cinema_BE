import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ContractDocumentSide, ContractProposedBy, ContractStatus, ProjectStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import type { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import type { ContractCompletionService } from './contract-completion.service';
import type { ContractHandoffService } from './contract-handoff.service';
import type { ContractSignatureService, PreparedSignature } from './contract-signature.service';
import { ContractService } from './contract.service';

const ADMIN = { id: 'admin', role: 'ADMIN' } as const;
const PROJECT = { id: 'p1', status: 'DRAFT', managerId: 'rev', creatorId: 'cre', movie: { title: 'Phim' } };
const SIGNED_AT = new Date('2026-11-10T03:00:00.000Z');
const SHARES = { svodSharePercent: 20, tvodSharePercent: 20 };
const offerOf = (costVnd: number) => ({ costVnd, ...SHARES });
const SETTINGS = {
  defaultSvodSharePercent: 20,
  defaultTvodSharePercent: 20,
  maxSvodSharePercent: 30,
  maxTvodSharePercent: 30,
};

const prepared = (): PreparedSignature => ({
  projectId: 'p1',
  side: ContractDocumentSide.ADMIN,
  signedAt: SIGNED_AT,
  image: {
    buffer: Buffer.from('png'),
    mimeType: 'image/png',
    extension: 'png',
    width: 300,
    height: 100,
    storageKey: 'contracts/p1/signature-admin-k.png',
    checksum: 'a'.repeat(64),
  },
  written: ['contracts/p1/signature-admin-k.png'],
});

/** A studio whose legal profile is complete, so it may be signed with. */
const STUDIO_PROFILE = {
  name: 'Studio A',
  contactName: 'Lan',
  phone: '028 3822 1234',
  address: '12 Nguyễn Huệ, Quận 1',
  taxCode: '0312345678',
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
  previousId: null,
  costVnd: null,
  svodSharePercent: null,
  tvodSharePercent: null,
  proposedBy: null,
  status: ContractStatus.SENT,
  terms: 'Điều khoản',
  adminSignedAt: null,
  adminSignedById: null,
  studioSignedAt: null,
  createdById: 'admin',
  project: PROJECT,
  studio: { id: 's1', name: 'Studio A' },
  handoff: null,
  createdBy: { id: 'admin', fullName: 'Admin' },
  adminSignedBy: null,
  documents: [],
  ...overrides,
});

describe('ContractService', () => {
  const db = {
    movieProject: { findUniqueOrThrow: jest.fn() },
    user: { findUniqueOrThrow: jest.fn(), count: jest.fn().mockResolvedValue(1) },
    studio: { findUniqueOrThrow: jest.fn() },
    contract: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)) };
  const access = { project: jest.fn() };
  const handoffs = { open: jest.fn(), ceiling: jest.fn() };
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
  const settings = { get: jest.fn() };
  const service = new ContractService(
    prisma as unknown as PrismaService,
    access as unknown as ProjectAccessService,
    handoffs as unknown as ContractHandoffService,
    signatures as unknown as ContractSignatureService,
    completion as unknown as ContractCompletionService,
    notifications as unknown as NotificationService,
    auditLog as unknown as AuditLogService,
    settings as unknown as PlatformSettingService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    settings.get.mockResolvedValue(SETTINGS);
    notifications.adminIds.mockResolvedValue(['admin']);
    notifications.studioAccountIds.mockResolvedValue(['studio-user']);
    access.project.mockResolvedValue(PROJECT);
    db.studio.findUniqueOrThrow.mockResolvedValue(STUDIO_PROFILE);
    db.contract.findUnique.mockResolvedValue({ id: 'c1', studioId: 's1', project: { status: 'DRAFT' } });
    db.movieProject.findUniqueOrThrow.mockResolvedValue({ id: 'p1', studioId: 's1', status: ProjectStatus.DRAFT });
    completion.complete.mockImplementation((_tx, id: string) => Promise.resolve(contract({ id, status: 'SIGNED' })));
    signatures.prepare.mockResolvedValue(prepared());
    handoffs.ceiling.mockResolvedValue(200_000_000);
  });

  it("sends the project's studio a template with no cost and tells the studio accounts", async () => {
    db.contract.count.mockResolvedValue(0);
    db.contract.create.mockResolvedValue(contract());
    await expect(service.sendTemplate(db as never, 'p1', 'admin')).resolves.toBeDefined();
    expect(db.contract.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ projectId: 'p1', studioId: 's1' }) }),
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['studio-user'],
      expect.objectContaining({ link: '/contracts' }),
      db,
    );
  });

  it('locks the project row first, so two sends at once cannot open two rounds', async () => {
    db.contract.count.mockResolvedValue(1);
    await expect(service.sendTemplate(db as never, 'p1', 'admin')).rejects.toThrow(ConflictException);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.contract.count.mock.invocationCallOrder[0]);
  });

  it('sends nothing to a studio that has no Studio Web login yet', async () => {
    db.contract.count.mockResolvedValue(0);
    db.user.count.mockResolvedValueOnce(0);
    await expect(service.sendTemplate(db as never, 'p1', 'admin')).rejects.toMatchObject({
      response: { details: { reason: 'STUDIO_HAS_NO_LOGIN', studioId: 's1' } },
    });
    expect(db.contract.create).not.toHaveBeenCalled();
  });

  it('supersedes the open rounds and sends the new studio a template tied to its waiting hand-off', async () => {
    db.contract.create.mockResolvedValue(contract({ id: 'c9', studioId: 's2', handoffId: 'h2' }));

    const sent = await service.sendForStudioChange(db as never, {
      projectId: 'p1',
      studioId: 's2',
      handoffId: 'h2',
      actorId: 'admin',
    });

    expect(sent.id).toBe('c9');
    expect(db.contract.updateMany).toHaveBeenCalledWith({
      where: {
        projectId: 'p1',
        status: { in: [ContractStatus.SENT, ContractStatus.STUDIO_SIGNED, ContractStatus.ADMIN_COUNTERED] },
      },
      data: { status: ContractStatus.SUPERSEDED },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.CONTRACT_SENT, entityId: 'c9', payload: { studioId: 's2' } }),
      db,
    );
    // The studio change emails the brief itself, so no second invitation goes out here.
  });

  it('refuses a second contract and a project without a studio', async () => {
    db.contract.count.mockResolvedValue(1);
    await expect(service.sendTemplate(db as never, 'p1', 'admin')).rejects.toThrow(ConflictException);
    db.movieProject.findUniqueOrThrow.mockResolvedValue({ id: 'p1', studioId: null, status: ProjectStatus.DRAFT });
    await expect(service.sendTemplate(db as never, 'p1', 'admin')).rejects.toThrow(/studio/);
  });

  it('completes the contract when the Admin uploads its signature on the round the studio signed', async () => {
    const round = contract({ status: ContractStatus.STUDIO_SIGNED, costVnd: 150_000_000n });
    db.contract.findUnique.mockResolvedValue(round);
    db.contract.findUniqueOrThrow.mockResolvedValue(round);

    await service.sign('c1', ADMIN);

    expect(signatures.prepare).toHaveBeenCalledWith('p1', ContractDocumentSide.ADMIN, ADMIN.id);
    expect(db.contract.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { status: ContractStatus.SIGNED, adminSignedAt: SIGNED_AT, adminSignedById: 'admin' },
    });
    // The FINAL copy is rendered before the round closes, so it prints the ceiling the studio's copy printed.
    expect(signatures.attach).toHaveBeenCalledWith(db, 'c1', prepared(), 'admin', true);
    expect(signatures.attach.mock.invocationCallOrder[0]).toBeLessThan(db.contract.update.mock.invocationCallOrder[0]);
    expect(completion.complete).toHaveBeenCalledWith(db, 'c1', 'admin');
  });

  it('leaves no stored object behind when the signing transaction fails', async () => {
    db.contract.findUnique.mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED, costVnd: 1_000n }));
    db.contract.findUniqueOrThrow.mockResolvedValue(contract({ status: ContractStatus.SENT }));

    await expect(service.sign('c1', ADMIN)).rejects.toThrow(ConflictException);

    expect(signatures.discard).toHaveBeenCalledWith(prepared());
    expect(completion.complete).not.toHaveBeenCalled();
  });

  it('refuses to countersign a round the studio has not signed, without storing anything', async () => {
    db.contract.findUnique.mockResolvedValue(contract());
    await expect(service.sign('c1', ADMIN)).rejects.toThrow(ConflictException);
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('404s a contract of a project the caller may not read', async () => {
    db.contract.findUnique.mockResolvedValue(null);
    await expect(service.sign('c9', ADMIN)).rejects.toBeInstanceOf(NotFoundException);
    db.contract.findUnique.mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED }));
    access.project.mockRejectedValue(new NotFoundException());
    await expect(service.sign('c1', ADMIN)).rejects.toBeInstanceOf(NotFoundException);
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('never proposes another price on the template itself: it already is the offer at the budget', async () => {
    db.contract.findUnique.mockResolvedValue(contract({ status: ContractStatus.SENT, costVnd: null }));
    await expect(service.counter('c1', offerOf(150_000_000), ADMIN)).rejects.toThrow(ConflictException);
    expect(signatures.prepare).not.toHaveBeenCalled();
    expect(db.contract.create).not.toHaveBeenCalled();
  });

  it('only countersigns a studio that signed the budget printed on the template', async () => {
    const accepted = { status: ContractStatus.STUDIO_SIGNED, costVnd: 200_000_000n, ceilingVnd: 200_000_000n };
    db.contract.findUnique.mockResolvedValue(contract({ ...accepted, proposedBy: ContractProposedBy.ADMIN }));
    await expect(service.counter('c1', offerOf(150_000_000), ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'NO_STUDIO_OFFER' } },
    });
    // A round signed before 05/12/2026 marked the accepted budget as the studio's: still no offer of its own.
    db.contract.findUnique.mockResolvedValue(contract({ ...accepted, proposedBy: ContractProposedBy.STUDIO }));
    await expect(service.counter('c1', offerOf(150_000_000), ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'NO_STUDIO_OFFER' } },
    });
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('refuses a signed offer on a round that is already signed by both sides', async () => {
    db.contract.findUnique.mockResolvedValue(contract({ status: ContractStatus.SIGNED }));
    await expect(service.counter('c1', offerOf(150_000_000), ADMIN)).rejects.toThrow(ConflictException);
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('refuses to sign an offer while the studio legal profile is incomplete', async () => {
    db.contract.findUnique.mockResolvedValue(
      contract({ status: ContractStatus.STUDIO_SIGNED, costVnd: 1_000n, proposedBy: ContractProposedBy.STUDIO }),
    );
    db.studio.findUniqueOrThrow.mockResolvedValue({ ...STUDIO_PROFILE, taxCode: null, bankName: ' ' });

    await expect(service.counter('c1', offerOf(150_000_000), ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'STUDIO_PROFILE_INCOMPLETE', missing: ['taxCode', 'bankName'] } },
    });
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('counters within the budget, opening a new round the Admin signed', async () => {
    const round = contract({
      status: ContractStatus.STUDIO_SIGNED,
      costVnd: 200_000_000n,
      proposedBy: ContractProposedBy.STUDIO,
    });
    db.contract.findUnique.mockResolvedValue(round);
    db.contract.findUniqueOrThrow
      .mockResolvedValueOnce(round)
      .mockResolvedValue(contract({ id: 'c2', round: 2, status: ContractStatus.ADMIN_COUNTERED }));
    db.contract.create.mockResolvedValue(contract({ id: 'c2', round: 2, status: ContractStatus.ADMIN_COUNTERED }));
    signatures.prepare.mockResolvedValue(prepared());

    const next = await service.counter('c1', offerOf(160_000_000), ADMIN);

    expect(signatures.prepare).toHaveBeenCalledWith('p1', ContractDocumentSide.ADMIN, ADMIN.id);
    expect(db.contract.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { status: ContractStatus.SUPERSEDED },
    });
    expect(db.contract.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ adminSignedAt: SIGNED_AT, round: 2 }) }),
    );
    expect(signatures.attach).toHaveBeenCalledWith(db, 'c2', prepared(), 'admin', false);
    expect(next.round).toBe(2);
    expect(completion.complete).not.toHaveBeenCalled();
  });

  it('records the ceiling the Admin signed at on the new round', async () => {
    const round = contract({
      status: ContractStatus.STUDIO_SIGNED,
      costVnd: 200_000_000n,
      proposedBy: ContractProposedBy.STUDIO,
    });
    const offer = contract({ id: 'c2', round: 2, status: ContractStatus.ADMIN_COUNTERED });
    db.contract.findUnique.mockResolvedValue(round);
    db.contract.findUniqueOrThrow.mockResolvedValueOnce(round).mockResolvedValue(offer);
    db.contract.create.mockResolvedValue(offer);
    handoffs.ceiling.mockResolvedValue(210_000_000);

    await service.counter('c1', offerOf(160_000_000), ADMIN);

    expect(handoffs.ceiling).toHaveBeenCalledWith(db, 'p1', null);
    expect(db.contract.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ costVnd: 160_000_000n, ceilingVnd: 210_000_000n }) }),
    );
  });

  it('refuses a counter-offer equal to the offer the studio already signed, storing nothing', async () => {
    db.contract.findUnique.mockResolvedValue(
      contract({
        status: ContractStatus.STUDIO_SIGNED,
        costVnd: 150_000_000n,
        ...SHARES,
        proposedBy: ContractProposedBy.STUDIO,
      }),
    );

    await expect(service.counter('c1', offerOf(150_000_000), ADMIN)).rejects.toBeInstanceOf(BadRequestException);
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('counters with other shares at the same price, within the ceilings, and words the offer', async () => {
    const round = contract({
      status: ContractStatus.STUDIO_SIGNED,
      costVnd: 150_000_000n,
      svodSharePercent: 30,
      tvodSharePercent: 30,
      proposedBy: ContractProposedBy.STUDIO,
    });
    const next = contract({ id: 'c2', round: 2, status: ContractStatus.ADMIN_COUNTERED });
    db.contract.findUnique.mockResolvedValue(round);
    db.contract.findUniqueOrThrow.mockResolvedValueOnce(round).mockResolvedValue(next);
    db.contract.create.mockResolvedValue(next);
    signatures.prepare.mockResolvedValue(prepared());

    await service.counter('c1', offerOf(150_000_000), ADMIN);

    expect(db.contract.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ costVnd: 150_000_000n, ...SHARES }) }),
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['rev'],
      expect.objectContaining({ body: expect.stringContaining('chia 20% gói Tháng và 20% mở khóa tập') }),
      db,
    );
  });

  it('refuses a counter-offer above the share ceilings before storing a signature', async () => {
    db.contract.findUnique.mockResolvedValue(
      contract({ status: ContractStatus.STUDIO_SIGNED, costVnd: 150_000_000n, proposedBy: ContractProposedBy.STUDIO }),
    );

    await expect(
      service.counter('c1', { costVnd: 140_000_000, svodSharePercent: 31, tvodSharePercent: 0 }, ADMIN),
    ).rejects.toMatchObject({ response: { details: { reason: 'SHARE_ABOVE_CEILING' } } });
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('serves the share defaults and ceilings to the counter-offer form', async () => {
    await expect(service.shareLimits()).resolves.toEqual({
      defaults: SHARES,
      max: { svodSharePercent: 30, tvodSharePercent: 30 },
    });
  });

  it('refuses to countersign while the studio legal profile is incomplete, storing nothing', async () => {
    db.contract.findUnique.mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED, costVnd: 1_000n }));
    db.studio.findUniqueOrThrow.mockResolvedValue({ ...STUDIO_PROFILE, contactName: null });

    await expect(service.sign('c1', ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'STUDIO_PROFILE_INCOMPLETE', missing: ['contactName'] } },
    });
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('refuses to countersign a round the studio signed before signature images, storing nothing', async () => {
    db.contract.findUnique.mockResolvedValue(contract({ status: ContractStatus.STUDIO_SIGNED, costVnd: 1_000n }));
    signatures.assertCounterpartSigned.mockRejectedValueOnce(new ConflictException('missing'));

    await expect(service.sign('c1', ADMIN)).rejects.toThrow('missing');
    expect(signatures.assertCounterpartSigned).toHaveBeenCalledWith(prisma, 'c1', ContractDocumentSide.ADMIN);
    expect(signatures.prepare).not.toHaveBeenCalled();
  });

  it('tells whether a hand-off has a signed round', async () => {
    db.contract.count.mockResolvedValue(1);
    await expect(service.isSigned('h1')).resolves.toBe(true);
  });
});
