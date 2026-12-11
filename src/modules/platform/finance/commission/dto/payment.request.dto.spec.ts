import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CommissionPaymentRequestDto, StudioPaymentRequestDto } from './payment.request.dto';

const PAYMENT = { amountVnd: 1_500_000, paidOn: '2026-12-15', reference: 'FT26349123456' };
const STUDIO = '0b7d7c4e-2f7a-4a8e-9f3b-1c2d3e4f5a6b';

const refused = async (type: new () => object, body: object) =>
  (await validate(plainToInstance(type, body))).map((e) => e.property).sort();

describe('payment request DTOs', () => {
  it('takes a transfer: a positive whole amount, the day as YYYY-MM-DD and the bank reference', async () => {
    expect(await refused(StudioPaymentRequestDto, PAYMENT)).toEqual([]);
    expect(await refused(StudioPaymentRequestDto, { ...PAYMENT, method: 'Tiền mặt', note: 'Đợt 1' })).toEqual([]);
    expect(await refused(StudioPaymentRequestDto, { amountVnd: 0, paidOn: '2026-13-01', reference: 'x' })).toEqual([
      'amountVnd',
      'paidOn',
      'reference',
    ]);
  });

  it('names the studio a commission payment is for', async () => {
    expect(await refused(CommissionPaymentRequestDto, { ...PAYMENT, studioId: STUDIO })).toEqual([]);
    expect(await refused(CommissionPaymentRequestDto, PAYMENT)).toEqual(['studioId']);
    expect(await refused(CommissionPaymentRequestDto, { ...PAYMENT, studioId: 'studio-1' })).toEqual(['studioId']);
  });
});
