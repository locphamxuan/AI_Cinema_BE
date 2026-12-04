import { pngImage } from 'src/modules/production/contract/template/template.fixtures';
import type { Actor, Row } from './api';

/** A genuine PNG standing in for the picture of a signature (MF-1, 22/11/2026). */
export const SIGNATURE_PNG = pngImage(300, 100);

const file = (content: Buffer = SIGNATURE_PNG, name = 'chu-ky.png') => ({ field: 'file', name, content });

/** A legal profile that passes every check, as the studio fills it in on Studio Web. */
export const LEGAL_PROFILE = {
  phone: '028 3822 1234',
  address: '12 Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh',
  taxCode: '0312345678',
  bankAccount: '0123456789',
  bankName: 'Ngân hàng TMCP Á Châu',
  representativeTitle: 'Giám đốc',
};

/** Puts the signature image in the signer's profile once; every signing draws it from there (04/12/2026). */
const withSignature = new WeakSet<Actor>();
export async function ensureSignature(
  actor: Actor,
  content: Buffer = SIGNATURE_PNG,
  name = 'chu-ky.png',
): Promise<void> {
  if (withSignature.has(actor)) return;
  await actor.upload('/me/signature', file(content, name), {}, 200);
  withSignature.add(actor);
}

/** Studio: signs the contract with its profile signature image at a cost. */
export async function proposeCost(studio: Actor, contractId: string, costVnd: number, status = 200): Promise<Row> {
  await ensureSignature(studio);
  return studio.post(`/studio-portal/contracts/${contractId}/propose`, { costVnd }, status);
}

/** Content Manager: signs the round the studio signed with the profile signature image, completing it. */
export async function adminSign(admin: Actor, contractId: string, status = 200): Promise<Row> {
  await ensureSignature(admin);
  return admin.post(`/contracts/${contractId}/sign`, {}, status);
}

/** Content Manager: signs the contract for another cost, opening a new round. */
export async function adminCounter(admin: Actor, contractId: string, costVnd: number, status = 200): Promise<Row> {
  await ensureSignature(admin);
  return admin.post(`/contracts/${contractId}/counter`, { costVnd }, status);
}

/** Studio: signs the Content Manager's counter, completing the round. */
export async function studioSign(studio: Actor, contractId: string, status = 200): Promise<Row> {
  await ensureSignature(studio);
  return studio.post(`/studio-portal/contracts/${contractId}/sign`, {}, status);
}

/** Studio: answers the Content Manager's counter with another cost and its signature. */
export async function studioCounter(studio: Actor, contractId: string, costVnd: number, status = 200): Promise<Row> {
  await ensureSignature(studio);
  return studio.post(`/studio-portal/contracts/${contractId}/counter`, { costVnd }, status);
}
