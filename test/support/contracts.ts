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

/** Puts the signature image in the studio signer's profile once; every signing draws it from there (04/12/2026). */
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

/**
 * AI Cinema's signature image is kept in the platform settings by the Admin (11/12/2026); the Content Manager keeps
 * none and signs with it. Uploaded once per suite, through the Admin's account.
 */
let platformSignature: Promise<void> | undefined;
export function ensurePlatformSignature(anyone: Actor): Promise<void> {
  platformSignature ??= anyone
    .signInAs('admin@aicinema.com')
    .then((admin) => admin.upload('/admin/platform-settings/contract-signature', file(), {}, 200))
    .then(() => undefined);
  return platformSignature;
}

/** Studio: signs the contract with its profile signature image at a cost. */
export async function proposeCost(studio: Actor, contractId: string, costVnd: number, status = 200): Promise<Row> {
  await ensureSignature(studio);
  return studio.post(`/studio-portal/contracts/${contractId}/propose`, { costVnd }, status);
}

/** Content Manager: signs the round the studio signed with AI Cinema's signature image, completing it. */
export async function adminSign(admin: Actor, contractId: string, status = 200): Promise<Row> {
  await ensurePlatformSignature(admin);
  return admin.post(`/contracts/${contractId}/sign`, {}, status);
}

/** The revenue shares a counter offers when a test does not name them: the platform defaults (RS-03). */
export const DEFAULT_SHARES = { svodSharePercent: 20, tvodSharePercent: 20 };

/** Content Manager: signs the contract for another cost and revenue shares, opening a new round. */
export async function adminCounter(
  admin: Actor,
  contractId: string,
  costVnd: number,
  status = 200,
  shares = DEFAULT_SHARES,
): Promise<Row> {
  await ensurePlatformSignature(admin);
  return admin.post(`/contracts/${contractId}/counter`, { costVnd, ...shares }, status);
}

/** Studio: signs the Content Manager's counter, completing the round. */
export async function studioSign(studio: Actor, contractId: string, status = 200): Promise<Row> {
  await ensureSignature(studio);
  return studio.post(`/studio-portal/contracts/${contractId}/sign`, {}, status);
}

/** Studio: answers the Content Manager's counter with another cost and revenue shares, and its signature. */
export async function studioCounter(
  studio: Actor,
  contractId: string,
  costVnd: number,
  status = 200,
  shares = DEFAULT_SHARES,
): Promise<Row> {
  await ensureSignature(studio);
  return studio.post(`/studio-portal/contracts/${contractId}/counter`, { costVnd, ...shares }, status);
}
