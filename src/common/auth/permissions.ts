import { UserRole } from '@prisma/client';

/**
 * Every permission the API checks (PROJECT_OVERVIEW.md §2.2). The keys live in the
 * `permissions` table; which role holds which key lives in `role_permissions` and is edited
 * by the Admin. Endpoints name the keys they need with @RequirePermission(). Ownership
 * (a Content Manager's own projects) is checked on top of these.
 */
export const PERMISSION = {
  // MF-1 - movie projects
  PROJECT_CREATE: 'project:create',
  PROJECT_MANAGE: 'project:manage',
  PROJECT_READ_ALL: 'project:read.all',
  PROJECT_OVERSEE: 'project:oversee',
  MOVIE_DELETE: 'movie:delete',
  COST_ADJUST: 'cost:adjust',
  CONTRACT_MANAGE: 'contract:manage',
  CONTRACT_DOCUMENT_READ: 'contract:document.read',
  STUDIO_PORTAL: 'studio:portal',
  STUDIO_MANAGE: 'studio:manage',
  MEDIA_INGEST: 'media:ingest',
  CONTENT_REVIEW: 'content:review',
  EPISODE_PRICE: 'episode:price',
  EPISODE_PUBLISH: 'episode:publish',
  GENRE_MANAGE: 'genre:manage',
  // MF-2 - episode access, Coin, monthly plan
  ACCESS_EPISODE_READ: 'access.episode.read',
  WALLET_READ: 'wallet.read',
  WALLET_TOPUP: 'wallet.topup',
  REWARD_CHECKIN: 'reward.checkin',
  SUBSCRIPTION_SELF_MANAGE: 'subscription.self.manage',
  BILLING_PLAN_MANAGE: 'billing.plan.manage',
  BILLING_PRICE_MANAGE: 'billing.price.manage',
  BILLING_SUBSCRIPTION_READ: 'billing.subscription.read',
  BILLING_SUBSCRIPTION_CANCEL: 'billing.subscription.cancel',
  COIN_WALLET_READ: 'coin.wallet.read',
  COIN_REFUND: 'coin.refund',
  COIN_TRANSACTION_READ: 'coin.transaction.read',
  REWARD_RULE_MANAGE: 'reward.rule.manage',
  ANALYTICS_REVENUE_READ: 'analytics.revenue.read',
  // MF-5 — Admin only: profit, BR-48 revenue sharing
  FINANCE_REPORT_READ: 'finance:report.read',
  // Studio commissions and fixed fees (11/12/2026)
  FINANCE_SETTLEMENT_MANAGE: 'finance:settlement.manage',
  FINANCE_PROJECT_READ: 'finance:project.read',

  // AI Customer Support
  SUPPORT_CHAT: 'support:chat',
  WATCH_PARTY: 'watch-party:use',
  SUPPORT_CASE_READ: 'support:case.read',
  SUPPORT_CASE_MANAGE: 'support:case.manage',
  SUPPORT_CASE_ASSIGN: 'support:case.assign',
  SUPPORT_KNOWLEDGE_MANAGE: 'support:knowledge.manage',
  // AI Recommendation
  RECOMMENDATION_MANAGE: 'recommendation:manage',
  // Administration
  MEMBER_OPS_READ: 'member:ops.read',
  USER_READ: 'user:read',
  USER_MANAGE: 'user:manage',
  ROLE_MANAGE: 'role:manage',
  PLATFORM_SETTINGS_MANAGE: 'platform:settings.manage',
} as const;

export type PermissionKey = (typeof PERMISSION)[keyof typeof PERMISSION];

/** Area (groups the Admin screen) and description of every permission, seeded into `permissions`. */
export const PERMISSION_CATALOG: Record<PermissionKey, { area: string; description: string }> = {
  'project:create': {
    area: 'movie-project',
    description: 'Create a movie project and own it as its Content Manager',
  },
  'project:manage': {
    area: 'movie-project',
    description: 'Edit the seasons, episodes and idea files of an own project, stop it',
  },
  'project:read.all': { area: 'movie-project', description: "Read every movie project, not only one's own" },
  'project:oversee': {
    area: 'movie-project',
    description: 'Reassign the Content Manager of a project, stop a project, as oversight',
  },
  'movie:delete': {
    area: 'movie-project',
    description:
      'Delete a never-released or fully taken-down movie (Admin, sensitive): hidden everywhere, bought episodes refunded, ledger and audit kept',
  },
  'cost:adjust': { area: 'movie-project', description: 'Set the production budget (VND) of a project and correct it' },
  'contract:manage': {
    area: 'movie-project',
    description: 'Send the studio a contract template, upload the signed contract PDF or counter-propose its cost',
  },
  'contract:document.read': {
    area: 'movie-project',
    description: 'Download the signed contract PDFs of a project',
  },
  'studio:portal': {
    area: 'studio',
    description: 'Studio account: negotiate and sign its contracts, read its projects, deliver films',
  },
  'studio:manage': { area: 'studio', description: 'Keep the catalog of partner studios: add, edit, deactivate' },
  'media:ingest': {
    area: 'media',
    description:
      'Work on the episodes of an assigned project: team, delegations, episode notes (films come from the studio)',
  },
  'content:review': {
    area: 'review',
    description: 'Review delivered episodes, apply the AI label, run the compliance check',
  },
  'episode:price': {
    area: 'publishing',
    description: 'Set the Coin price and the free flags of each episode before publishing (Admin, BR-29)',
  },
  'episode:publish': {
    area: 'publishing',
    description: 'Publish, schedule and unpublish episodes once the Reviewer confirmed the Final Film',
  },
  'genre:manage': { area: 'catalog', description: 'Manage the genre catalog: add, rename, archive, merge, delete' },
  'access.episode.read': {
    area: 'episode-access',
    description: "Read the access decision of another member's episode",
  },
  'wallet.read': { area: 'episode-access', description: 'Read the Coin balance and the affordability of a purchase' },
  'wallet.topup': { area: 'episode-access', description: 'Create a Coin top-up order with a payment gateway' },
  'reward.checkin': { area: 'episode-access', description: 'Claim the daily check-in reward' },
  'subscription.self.manage': {
    area: 'episode-access',
    description: 'Start, activate, stop auto-renew or resume it on own plan',
  },
  'billing.plan.manage': { area: 'billing', description: 'Create, edit, show and hide membership plans' },
  'billing.price.manage': { area: 'billing', description: 'Set the Coin price of a plan' },
  'billing.subscription.read': { area: 'billing', description: 'Read every subscription and its billing cycles' },
  'billing.subscription.cancel': { area: 'billing', description: "End a member's plan" },
  'coin.wallet.read': { area: 'coin', description: "Read another member's wallet and bonus lots" },
  'coin.refund': {
    area: 'coin',
    description: 'Refund a whole Coin payment (an episode unlock or a plan payment) back to the wallet',
  },
  'coin.transaction.read': { area: 'coin', description: 'Read the Coin ledger of the whole platform' },
  'reward.rule.manage': { area: 'coin', description: 'Configure the daily check-in reward ladder' },
  'analytics.revenue.read': { area: 'billing', description: 'Read the plan revenue reports' },
  'finance:report.read': {
    area: 'finance',
    description: 'Read profit and the Monthly-plan revenue shared per movie',
  },
  'finance:settlement.manage': {
    area: 'finance',
    description: 'Read what the studios are owed (commissions per film, fixed fees) and record the payments made',
  },
  'finance:project.read': {
    area: 'finance',
    description: "Read the revenue, cost, profit and studio commission of one's own movie projects",
  },
  // AI Customer Support
  'support:chat': { area: 'support', description: 'Thành viên mở chat hỗ trợ' },
  'watch-party:use': { area: 'playback', description: 'Thành viên xem phim nhóm và kết bạn' },
  'support:case.read': { area: 'support', description: 'Nhân viên hỗ trợ/ADMIN đọc support case' },
  'support:case.manage': { area: 'support', description: 'Staff manage case: claim, reply, resolve, close' },
  'support:case.assign': { area: 'support', description: 'ADMIN gán case cho Nhân viên hỗ trợ' },
  'support:knowledge.manage': { area: 'support', description: 'Quản trị viên quản lý Knowledge Base' },
  'recommendation:manage': {
    area: 'recommendation',
    description: 'Quản trị AI recommendation: reindex embedding phim, xem trạng thái index',
  },
  'member:ops.read': { area: 'administration', description: 'Read member accounts (read-only, BR-20)' },
  'user:read': { area: 'administration', description: 'Read every account, staff included' },
  'user:manage': { area: 'administration', description: 'Create staff accounts, change roles, lock accounts' },
  'role:manage': { area: 'administration', description: 'Choose the permissions of every role' },
  'platform:settings.manage': {
    area: 'administration',
    description: 'Change platform policies (rates, price range, free episodes)',
  },
};

export const ALL_PERMISSIONS = Object.keys(PERMISSION_CATALOG) as PermissionKey[];

/**
 * The Admin can never take these away from ADMIN, so an Admin cannot lock every
 * Admin out of user and permission management.
 */
export const LOCKED_ADMIN_PERMISSIONS: PermissionKey[] = [PERMISSION.USER_MANAGE, PERMISSION.ROLE_MANAGE];

/** The §2.2 matrix, seeded for a role that has no permission yet. */
export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, PermissionKey[]> = {
  // MF-4: a Member buys episodes, tops up Coins, checks in and runs their own plan.
  MEMBER: [
    PERMISSION.ACCESS_EPISODE_READ,
    PERMISSION.WALLET_READ,
    PERMISSION.WALLET_TOPUP,
    PERMISSION.REWARD_CHECKIN,
    PERMISSION.SUBSCRIPTION_SELF_MANAGE,
    PERMISSION.SUPPORT_CHAT,
    PERMISSION.WATCH_PARTY,
  ],
  // 2026-11-28: one Content Manager owns a project end to end, from the idea to publishing (MF-1 to MF-3).
  CONTENT_MANAGER: [
    PERMISSION.PROJECT_CREATE,
    PERMISSION.PROJECT_MANAGE,
    PERMISSION.CONTENT_REVIEW,
    PERMISSION.MEDIA_INGEST,
    PERMISSION.CONTRACT_MANAGE,
    PERMISSION.CONTRACT_DOCUMENT_READ,
    PERMISSION.COST_ADJUST,
    PERMISSION.EPISODE_PRICE,
    PERMISSION.EPISODE_PUBLISH,
    PERMISSION.FINANCE_PROJECT_READ,
  ],
  // A partner studio negotiates its contracts and delivers its films, nothing else.
  STUDIO: [PERMISSION.STUDIO_PORTAL],
  // Support desk: answers members and reads their data, read-only; changes go through the Admin.
  STAFF: [
    PERMISSION.MEMBER_OPS_READ,
    PERMISSION.ACCESS_EPISODE_READ,
    PERMISSION.WALLET_READ,
    PERMISSION.COIN_WALLET_READ,
    PERMISSION.COIN_TRANSACTION_READ,
    PERMISSION.BILLING_SUBSCRIPTION_READ,
    PERMISSION.SUPPORT_CASE_READ,
    PERMISSION.SUPPORT_CASE_MANAGE,
  ],
  // 2026-11-28: the Admin oversees projects (reads them, reassigns their manager, stops them), runs the platform
  // settings, accounts, studios, plans, Coin, rewards, finance, and reads the support desk.
  ADMIN: [
    PERMISSION.PROJECT_READ_ALL,
    PERMISSION.PROJECT_OVERSEE,
    PERMISSION.MOVIE_DELETE,
    PERMISSION.STUDIO_MANAGE,
    PERMISSION.CONTRACT_DOCUMENT_READ,
    PERMISSION.USER_READ,
    PERMISSION.USER_MANAGE,
    PERMISSION.ROLE_MANAGE,
    PERMISSION.PLATFORM_SETTINGS_MANAGE,
    PERMISSION.GENRE_MANAGE,
    PERMISSION.ACCESS_EPISODE_READ,
    PERMISSION.WALLET_READ,
    PERMISSION.BILLING_PLAN_MANAGE,
    PERMISSION.BILLING_PRICE_MANAGE,
    PERMISSION.BILLING_SUBSCRIPTION_READ,
    PERMISSION.BILLING_SUBSCRIPTION_CANCEL,
    PERMISSION.COIN_WALLET_READ,
    PERMISSION.COIN_REFUND,
    PERMISSION.COIN_TRANSACTION_READ,
    PERMISSION.REWARD_RULE_MANAGE,
    PERMISSION.ANALYTICS_REVENUE_READ,
    PERMISSION.FINANCE_REPORT_READ,
    PERMISSION.FINANCE_SETTLEMENT_MANAGE,
    PERMISSION.FINANCE_PROJECT_READ,
    PERMISSION.SUPPORT_CASE_READ,
    PERMISSION.SUPPORT_KNOWLEDGE_MANAGE,
    PERMISSION.RECOMMENDATION_MANAGE,
  ],
};
