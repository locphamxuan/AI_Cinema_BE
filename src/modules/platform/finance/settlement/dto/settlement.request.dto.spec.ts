import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AdjustmentRequestDto,
  DisputeRequestDto,
  ResolveDisputeRequestDto,
  StudioPaymentRequestDto,
} from './settlement.request.dto';

const refused = async <T extends object>(cls: new () => T, body: object) =>
  (await validate(plainToInstance(cls, body), { whitelist: true })).map((e) => e.property).sort();

const STUDIO = '2f1c7e1a-3b4d-4c5e-8f90-1a2b3c4d5e6f';
const adjustment = { studioId: STUDIO, amountVnd: -500_000, reason: 'Hoàn tiền tập 3 tháng trước' };
const payment = { amountVnd: '12500000', paidOn: '2026-12-15', reference: 'FT26349123456' };

describe('settlement requests', () => {
  it('takes a manual adjustment either way, never zero, always with a reason', async () => {
    expect(await refused(AdjustmentRequestDto, adjustment)).toEqual([]);
    expect(await refused(AdjustmentRequestDto, { ...adjustment, amountVnd: 0 })).toEqual(['amountVnd']);
    expect(await refused(AdjustmentRequestDto, { ...adjustment, amountVnd: 1.5 })).toEqual(['amountVnd']);
    expect(await refused(AdjustmentRequestDto, { ...adjustment, reason: '  ab  ' })).toEqual(['reason']);
    expect(await refused(AdjustmentRequestDto, { ...adjustment, studioId: 'studio-a' })).toEqual(['studioId']);
  });

  it('records a positive transfer with its day and bank reference', async () => {
    expect(await refused(StudioPaymentRequestDto, payment)).toEqual([]);
    expect(await refused(StudioPaymentRequestDto, { ...payment, amountVnd: 0 })).toEqual(['amountVnd']);
    expect(await refused(StudioPaymentRequestDto, { ...payment, paidOn: '2026-13-01' })).toEqual(['paidOn']);
    expect(await refused(StudioPaymentRequestDto, { ...payment, reference: 'x' })).toEqual(['reference']);
  });

  it('asks for a real reason to dispute and a real answer to resolve', async () => {
    expect(await refused(DisputeRequestDto, { reason: 'Sai rồi' })).toEqual(['reason']);
    expect(await refused(DisputeRequestDto, { reason: 'Số lượt mở khóa tập 3 thấp hơn' })).toEqual([]);
    expect(await refused(ResolveDisputeRequestDto, { response: 'OK' })).toEqual(['response']);
    expect(await refused(ResolveDisputeRequestDto, { response: 'Đã kiểm tra lại số liệu' })).toEqual([]);
  });
});
