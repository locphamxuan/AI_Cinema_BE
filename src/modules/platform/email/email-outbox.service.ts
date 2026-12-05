import { Injectable, OnModuleInit } from '@nestjs/common';
import { EmailStatus, Prisma } from '@prisma/client';
import { MailerService } from 'src/infrastructure/mailer/mailer.service';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';

export const EMAIL_TEMPLATE = {
  PASSWORD_RESET_OTP: 'PASSWORD_RESET_OTP',
} as const;

export interface EmailAttachment {
  /** Private storage key of the file. */
  key: string;
  fileName: string;
  contentType: string;
}

export interface NewEmail {
  to: string;
  template: (typeof EMAIL_TEMPLATE)[keyof typeof EMAIL_TEMPLATE];
  subject: string;
  text: string;
  attachments: EmailAttachment[];
  /** Sender name shown to the recipient. */
  fromName?: string;
  replyTo?: string;
}

interface StoredPayload {
  text: string;
  attachments: Omit<EmailAttachment, 'key'>[];
  fromName?: string;
  replyTo?: string;
}

const SEND_JOB = 'email.send';

/**
 * Outbox of the emails the platform sends: only the password-reset codes members ask for
 * (BR-53; studios read their notices on Studio Web since 03/12/2026). The message is written with the
 * change that causes it, then delivered by a background job with retries; a message that
 * still fails is marked FAILED (the member simply asks for a new code).
 */
@Injectable()
export class EmailOutboxService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly storage: ObjectStorage,
    private readonly queue: JobQueue,
  ) {}

  onModuleInit() {
    this.queue.register<{ emailMessageId: string }>(SEND_JOB, ({ emailMessageId }) => this.deliver(emailMessageId), {
      attempts: 5,
      backoffMs: 30_000,
      onFailed: ({ emailMessageId }, error) => this.giveUp(emailMessageId, error),
    });
  }

  /** Writes the message inside the caller's transaction; call dispatch() once it committed. */
  async create(tx: PrismaTx, email: NewEmail): Promise<string> {
    const payload: StoredPayload = {
      text: email.text,
      attachments: email.attachments.map(({ fileName, contentType }) => ({ fileName, contentType })),
      fromName: email.fromName,
      replyTo: email.replyTo,
    };
    const message = await tx.emailMessage.create({
      data: {
        toEmail: email.to,
        template: email.template,
        subject: email.subject,
        payload: payload as unknown as Prisma.InputJsonValue,
        attachmentKeys: email.attachments.map(({ key }) => key),
      },
      select: { id: true },
    });
    return message.id;
  }

  dispatch(emailMessageId: string): Promise<void> {
    return this.queue.add(SEND_JOB, { emailMessageId }, emailMessageId);
  }

  private async deliver(emailMessageId: string): Promise<void> {
    const message = await this.prisma.emailMessage.findUnique({ where: { id: emailMessageId } });
    if (!message || message.status === EmailStatus.SENT) return;
    const payload = message.payload as unknown as StoredPayload;
    try {
      const attachments = await Promise.all(
        message.attachmentKeys.map(async (key, i) => ({
          filename: payload.attachments[i]?.fileName ?? key.split('/').pop() ?? 'attachment',
          contentType: payload.attachments[i]?.contentType,
          content: await this.storage.read(key, 'private'),
        })),
      );
      await this.mailer.send({
        to: message.toEmail,
        subject: message.subject,
        text: payload.text,
        attachments,
        fromName: payload.fromName,
        replyTo: payload.replyTo,
      });
      await this.prisma.emailMessage.update({
        where: { id: emailMessageId },
        data: { status: EmailStatus.SENT, sentAt: new Date(), attempts: { increment: 1 }, errorMessage: null },
      });
    } catch (error) {
      await this.prisma.emailMessage.update({
        where: { id: emailMessageId },
        data: { attempts: { increment: 1 }, errorMessage: String(error) },
      });
      throw error;
    }
  }

  private async giveUp(emailMessageId: string, error: Error): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id: emailMessageId },
      data: { status: EmailStatus.FAILED, errorMessage: error.message },
    });
  }
}
