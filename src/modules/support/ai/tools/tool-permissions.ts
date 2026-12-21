import { PERMISSION, type PermissionKey } from 'src/common/auth/permissions';
import { SUPPORT_TOOL, type SupportToolName } from './tool-definitions';

const ACCOUNT: PermissionKey[] = [PERMISSION.MEMBER_OPS_READ, PERMISSION.USER_READ];
const WALLET: PermissionKey[] = [PERMISSION.WALLET_READ, PERMISSION.COIN_WALLET_READ];

/**
 * 21/12/2026: the member data a Staff draft may read, gated like the member-context sections (any one permission
 * is enough). The AI used to read every tool for any Staff member, so a role an Admin took "Giao dịch" away from
 * could still ask the AI for the member's transactions. Tools not listed hold no member data (catalog, policy).
 */
const TOOL_PERMISSIONS: Partial<Record<SupportToolName, PermissionKey[]>> = {
  [SUPPORT_TOOL.GET_MEMBER_WALLET]: WALLET,
  [SUPPORT_TOOL.GET_REWARD_STATUS]: WALLET,
  [SUPPORT_TOOL.GET_RECENT_COIN_TRANSACTIONS]: [PERMISSION.COIN_TRANSACTION_READ],
  [SUPPORT_TOOL.GET_RECENT_TOPUPS]: [PERMISSION.COIN_TRANSACTION_READ],
  [SUPPORT_TOOL.GET_RECENT_PAYMENTS]: [PERMISSION.COIN_TRANSACTION_READ],
  [SUPPORT_TOOL.GET_MEMBER_SUBSCRIPTION]: [PERMISSION.BILLING_SUBSCRIPTION_READ],
  [SUPPORT_TOOL.GET_EPISODE_ACCESS]: [PERMISSION.ACCESS_EPISODE_READ],
  [SUPPORT_TOOL.GET_UNLOCKED_EPISODES]: [PERMISSION.ACCESS_EPISODE_READ],
  [SUPPORT_TOOL.GET_MEMBER_DEVICES]: ACCOUNT,
  [SUPPORT_TOOL.GET_RECENT_STREAMING_SESSIONS]: ACCOUNT,
  [SUPPORT_TOOL.GET_WATCH_HISTORY]: ACCOUNT,
  [SUPPORT_TOOL.GET_MY_RECOMMENDATIONS]: ACCOUNT,
};

/** The tools a role holding `held` may have the AI run on a member's behalf. */
export function toolsAllowedBy(held: ReadonlySet<string>): Set<SupportToolName> {
  return new Set(
    (Object.values(SUPPORT_TOOL) as SupportToolName[]).filter((tool) => {
      const required = TOOL_PERMISSIONS[tool];
      return !required || required.some((permission) => held.has(permission));
    }),
  );
}
