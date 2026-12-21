import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { SupportAudience, SupportSenderType, SupportStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { AccessControlService } from 'src/modules/identity/access-control/access-control.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { SupportAiUnavailableError } from '../ai/ai-errors';
import type { SupportAgentService } from '../ai/support-agent.service';
import type { SupportMessageService } from '../chat/support-message.service';
import type { RetrievalService } from '../knowledge/retrieval.service';
import { StaffAiAssistService } from './staff-ai-assist.service';

describe('StaffAiAssistService', () => {
  const prisma = { supportConversation: { findUnique: jest.fn() } };
  const messages = { recentForAi: jest.fn() };
  const retrieval = { retrieve: jest.fn() };
  const agent = { reply: jest.fn() };
  const settings = { get: jest.fn() };
  const accessControl = { permissionsOf: jest.fn() };
  const STAFF = { id: 'staff-1', role: 'STAFF' } as AuthenticatedUser;
  const service = new StaffAiAssistService(
    { support: { aiHistoryMessages: 20 } } as unknown as AppConfig,
    prisma as unknown as PrismaService,
    messages as unknown as SupportMessageService,
    retrieval as unknown as RetrievalService,
    agent as unknown as SupportAgentService,
    settings as unknown as PlatformSettingService,
    accessControl as unknown as AccessControlService,
  );
  const ARTICLE = { articleId: 'a1', title: 'Xu', chunkIndex: 0, heading: 'Số dư', content: '...', score: 0.9 };
  const reply = (toolResult: unknown = { ok: true }) => ({
    reply: 'Ví thành viên còn 100 Xu chính; giao dịch hôm qua là mở khoá tập 3.',
    resolution: 'ANSWERED',
    confidence: 0.8,
    quickReplies: [],
    metadata: {
      model: 'm',
      sources: [{ articleId: 'a1', title: 'Xu', heading: 'Số dư' }],
      toolCalls: [{ name: 'get_member_wallet', arguments: {}, result: toolResult }],
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.supportConversation.findUnique.mockResolvedValue({ id: 'c1', memberId: 'member-1' });
    messages.recentForAi.mockResolvedValue([
      { senderType: SupportSenderType.MEMBER, content: 'Sao tôi bị trừ Xu?' },
      { senderType: SupportSenderType.AI_CHATBOT, content: 'Mình chuyển nhân viên.' },
    ]);
    retrieval.retrieve.mockResolvedValue([ARTICLE]);
    settings.get.mockResolvedValue({
      coinRateVnd: 1000,
      subscriptionCancelWindowHours: 24,
      refundOnRemoval: true,
    });
    agent.reply.mockResolvedValue(reply());
    accessControl.permissionsOf.mockResolvedValue(new Set(Object.values(PERMISSION)));
  });

  it("drafts a reply to the member's last message, scoped to the case member, with Staff articles", async () => {
    const res = await service.suggest('c1', STAFF);
    expect(retrieval.retrieve).toHaveBeenCalledWith(expect.any(String), { audience: SupportAudience.STAFF });
    expect(res.staffNote).toBeNull();
    expect(agent.reply).toHaveBeenCalledWith(
      expect.objectContaining({ memberId: 'member-1', message: 'Sao tôi bị trừ Xu?', audience: 'STAFF' }),
    );
    expect(res).toMatchObject({ conversationId: 'c1', grounded: true, toolsUsed: ['get_member_wallet'] });
  });

  it("answers the Staff member's own question when given", async () => {
    await service.suggest('c1', STAFF, '  Kiểm tra gói của thành viên  ');
    expect(agent.reply).toHaveBeenCalledWith(expect.objectContaining({ message: 'Kiểm tra gói của thành viên' }));
  });

  it('marks a draft with neither an article nor tool data as ungrounded', async () => {
    retrieval.retrieve.mockResolvedValue([]);
    agent.reply.mockResolvedValue(reply({ ok: false, error: 'NOT_FOUND' }));
    await expect(service.suggest('c1', STAFF)).resolves.toMatchObject({ grounded: false });
  });

  it('404s an unknown case and 422s a case with nothing to answer', async () => {
    prisma.supportConversation.findUnique.mockResolvedValueOnce(null);
    await expect(service.suggest('c9', STAFF)).rejects.toBeInstanceOf(NotFoundException);
    messages.recentForAi.mockResolvedValue([]);
    await expect(service.suggest('c1', STAFF)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('turns an unavailable AI provider into a 503', async () => {
    agent.reply.mockRejectedValue(new SupportAiUnavailableError('DISABLED', 'off'));
    await expect(service.suggest('c1', STAFF)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('offers the AI only the tools the Staff role may read (21/12/2026)', async () => {
    accessControl.permissionsOf.mockResolvedValue(
      new Set([PERMISSION.SUPPORT_CASE_MANAGE, PERMISSION.BILLING_SUBSCRIPTION_READ]),
    );
    await service.suggest('c1', STAFF);
    const [[turn]] = agent.reply.mock.calls as [[{ allowedTools: Set<string> }]];
    const allowed = turn.allowedTools;
    expect(allowed.has('get_member_subscription')).toBe(true);
    expect(allowed.has('get_plan_catalog')).toBe(true);
    expect(allowed.has('get_member_wallet')).toBe(false);
    expect(allowed.has('get_recent_coin_transactions')).toBe(false);
    expect(allowed.has('get_member_devices')).toBe(false);
  });

  it('refuses a draft on a case another Staff member is handling, but not to an Admin (21/12/2026)', async () => {
    const taken = { id: 'c1', memberId: 'member-1', status: SupportStatus.STAFF_HANDLING, assignedAgentId: 'staff-2' };
    prisma.supportConversation.findUnique.mockResolvedValue(taken);
    await expect(service.suggest('c1', STAFF)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.suggest('c1', { id: 'admin-1', role: 'ADMIN' })).resolves.toBeDefined();
  });
});
