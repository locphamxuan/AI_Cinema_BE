import { EmailStatus } from '@prisma/client';
import type { MailerService } from 'src/infrastructure/mailer/mailer.service';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { EMAIL_TEMPLATE, EmailOutboxService } from './email-outbox.service';

type Handler = (data: { emailMessageId: string }) => Promise<void>;

describe('EmailOutboxService', () => {
  const prisma = { emailMessage: { findUnique: jest.fn(), update: jest.fn() } };
  const mailer = { send: jest.fn() };
  let handler: Handler;
  let onFailed: (data: { emailMessageId: string }, error: Error) => Promise<void>;
  const queue = {
    register: jest.fn((_name: string, h: Handler, options: { onFailed: typeof onFailed }) => {
      handler = h;
      onFailed = options.onFailed;
    }),
    add: jest.fn(),
  };
  const service = new EmailOutboxService(
    prisma as unknown as PrismaService,
    mailer as unknown as MailerService,
    queue as unknown as JobQueue,
  );
  const stored = {
    id: 'e1',
    toEmail: 'member@example.com',
    subject: 'Reset code',
    status: EmailStatus.QUEUED,
    payload: { text: 'Your code is 123456' },
  };

  beforeAll(() => service.onModuleInit());
  beforeEach(() => jest.clearAllMocks());

  it('stores the message in the caller transaction', async () => {
    const tx = { emailMessage: { create: jest.fn().mockResolvedValue({ id: 'e1' }) } };
    const id = await service.create(tx as never, {
      to: 'member@example.com',
      template: EMAIL_TEMPLATE.PASSWORD_RESET_OTP,
      subject: 'Reset code',
      text: 'Your code is 123456',
    });
    expect(id).toBe('e1');
    expect(tx.emailMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ toEmail: 'member@example.com', payload: { text: 'Your code is 123456' } }),
      }),
    );
  });

  it('delivers once per message id', async () => {
    await service.dispatch('e1');
    expect(queue.add).toHaveBeenCalledWith('email.send', { emailMessageId: 'e1' }, 'e1');
  });

  it('sends the message and marks it SENT', async () => {
    prisma.emailMessage.findUnique.mockResolvedValue(stored);

    await handler({ emailMessageId: 'e1' });

    expect(mailer.send).toHaveBeenCalledWith({
      to: 'member@example.com',
      subject: 'Reset code',
      text: 'Your code is 123456',
    });
    expect(prisma.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: EmailStatus.SENT }) }),
    );
  });

  it('does not send a message twice', async () => {
    prisma.emailMessage.findUnique.mockResolvedValue({ ...stored, status: EmailStatus.SENT });
    await handler({ emailMessageId: 'e1' });
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('records a failed attempt and lets the queue retry', async () => {
    prisma.emailMessage.findUnique.mockResolvedValue(stored);
    mailer.send.mockRejectedValueOnce(new Error('SMTP down'));

    await expect(handler({ emailMessageId: 'e1' })).rejects.toThrow('SMTP down');
    expect(prisma.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ errorMessage: 'Error: SMTP down' }) }),
    );
  });

  it('marks the message FAILED once retries are exhausted', async () => {
    await onFailed({ emailMessageId: 'e1' }, new Error('SMTP down'));
    expect(prisma.emailMessage.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: { status: EmailStatus.FAILED, errorMessage: 'SMTP down' },
    });
  });
});
