import { SupportStatus } from '@prisma/client';
import { EscalationService } from './escalation.service';
import { SupportMessageService } from './support-message.service';
import { conversationRow } from './support-chat.fixtures';

describe('EscalationService', () => {
  function setup(status: SupportStatus) {
    const tx = { supportMessage: { create: jest.fn() } };
    const prisma = {
      $transaction: jest.fn((work: (t: typeof tx) => unknown) => work(tx)),
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'staff-1' }]) },
    };
    const conversations = {
      findById: jest.fn().mockResolvedValue(conversationRow({ status })),
      transition: jest.fn().mockResolvedValue(conversationRow({ status: SupportStatus.WAITING_FOR_STAFF })),
    };
    const audit = { record: jest.fn() };
    const notifications = { notify: jest.fn() };
    const service = new EscalationService(
      prisma as never,
      conversations as never,
      audit as never,
      notifications as never,
    );
    return { tx, conversations, notifications, service };
  }

  it('hands the case to Staff and tells them, without writing a line into the chat (13/12/2026)', async () => {
    const { service, tx, notifications } = setup(SupportStatus.AI_HANDLING);
    const moved = await service.escalate({ conversationId: 'c1', reason: 'MEMBER_REQUEST' });
    expect(moved.status).toBe('WAITING_FOR_STAFF');
    expect(tx.supportMessage.create).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledWith(
      ['staff-1'],
      expect.objectContaining({ type: 'SUPPORT_CASE_ESCALATED' }),
    );
  });

  it('changes nothing on a case already with Staff', async () => {
    const { service, conversations } = setup(SupportStatus.WAITING_FOR_STAFF);
    await service.escalate({ conversationId: 'c1', reason: 'MEMBER_REQUEST' });
    expect(conversations.transition).not.toHaveBeenCalled();
  });

  it('leaves the hand-off lines stored before out of every transcript', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const messages = new SupportMessageService({ supportMessage: { findMany } } as never);
    await messages.listForConversation('c1', { includeInternal: true });
    await messages.recentForAi('c1', 5);
    for (const [query] of findMany.mock.calls as [{ where: { NOT: { OR: unknown[] } } }][]) {
      expect(query.where.NOT.OR).toContainEqual({ content: { startsWith: '[ESCALATED ' } });
    }
  });
});
