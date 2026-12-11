import { BadRequestException } from '@nestjs/common';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';

/** A transfer the Admin made outside the system and records (RS-12). */
export interface PaymentInput {
  amountVnd: number;
  /** YYYY-MM-DD, the day of the transfer. */
  paidOn: string;
  reference: string;
  method?: string;
  note?: string;
}

const DEFAULT_METHOD = 'Chuyển khoản ngân hàng';

/** The columns of a `studio_payments` row from what the Admin entered. */
export function paymentData(input: PaymentInput, adminId: string) {
  return {
    amountVnd: BigInt(input.amountVnd),
    paidOn: new Date(`${input.paidOn}T00:00:00.000Z`),
    reference: input.reference,
    method: input.method?.trim() || DEFAULT_METHOD,
    note: input.note?.trim() || null,
    recordedById: adminId,
  };
}

/** A payment never exceeds what is still owed. */
export function assertWithinOwed(amountVnd: number, owedVnd: bigint): void {
  if (BigInt(amountVnd) <= owedVnd) return;
  const owed = owedVnd > 0n ? owedVnd : 0n;
  throw new BadRequestException({
    message: `The payment is more than the ${owed} VND still owed`,
    details: { reason: 'MORE_THAN_OWED', owedVnd: Number(owed) },
  });
}

/** The studio's accounts hear of every payment recorded for it. */
export async function tellPayment(
  notifications: NotificationService,
  tx: PrismaTx,
  studioId: string,
  what: string,
  input: PaymentInput,
): Promise<void> {
  await notifications.notify(
    await notifications.studioAccountIds(studioId, tx),
    {
      type: NOTIFICATION_TYPE.STUDIO_PAYMENT_RECORDED,
      title: 'AI Cinema đã ghi nhận một khoản thanh toán',
      body: `${what}: ${new Intl.NumberFormat('vi-VN').format(input.amountVnd)} VND, mã giao dịch ${input.reference}.`,
      link: '/finance',
      payload: { reference: input.reference },
    },
    tx,
  );
}
