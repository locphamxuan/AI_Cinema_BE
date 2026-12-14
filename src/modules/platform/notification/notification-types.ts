/** Kinds of in-app notifications the platform raises (the `notifications.type` column). */
export const NOTIFICATION_TYPE = {
  // MF-1 - movie projects
  PROJECT_ASSIGNED: 'PROJECT_ASSIGNED',
  /** BR-34: a project stopped after its contract was signed. */
  PROJECT_STOPPED: 'PROJECT_STOPPED',
  STUDIO_HANDOFF_SENT: 'STUDIO_HANDOFF_SENT',
  STUDIO_SELECTED: 'STUDIO_SELECTED',
  COST_BUDGET_CHANGED: 'COST_BUDGET_CHANGED',
  CONTRACT_UPDATED: 'CONTRACT_UPDATED',
  SCRIPT_UPDATED: 'SCRIPT_UPDATED',
  FINAL_FILM_REJECTED: 'FINAL_FILM_REJECTED',
  MEDIA_SUBMITTED: 'MEDIA_SUBMITTED',
  MEDIA_READY: 'MEDIA_READY',
  MEDIA_FAILED: 'MEDIA_FAILED',
  CONTENT_APPROVED: 'CONTENT_APPROVED',
  CONTENT_CHANGES_REQUESTED: 'CONTENT_CHANGES_REQUESTED',
  EPISODE_OVERDUE: 'EPISODE_OVERDUE',
  /** BR-33 (13/12/2026): an episode due within the next days and not delivered yet, once, to its studio and manager. */
  EPISODE_DUE_SOON: 'EPISODE_DUE_SOON',
  /** 13/12/2026: every episode approved, the studio earns the contract value (contract article 3.3); Admins pay it. */
  CONTRACT_VALUE_EARNED: 'CONTRACT_VALUE_EARNED',
  HLS_LINK_DEAD: 'HLS_LINK_DEAD',
  EPISODE_PUBLISHED: 'EPISODE_PUBLISHED',
  EPISODE_RELEASE_FAILED: 'EPISODE_RELEASE_FAILED',
  EPISODE_UNPUBLISHED: 'EPISODE_UNPUBLISHED',
  // Viewers (owner, 2026-12-01): what happened to a film they watched, saved, liked or bought.
  EPISODE_UNDER_MAINTENANCE: 'EPISODE_UNDER_MAINTENANCE',
  EPISODE_BACK: 'EPISODE_BACK',
  EPISODE_REMOVED: 'EPISODE_REMOVED',
  /** Every member: the whole film is gone from the platform. */
  MOVIE_REMOVED: 'MOVIE_REMOVED',
  // MF-4 - an Admin removed one of the member's devices or ended one of its streams
  DEVICE_REMOVED_BY_ADMIN: 'DEVICE_REMOVED_BY_ADMIN',
  STREAM_ENDED_BY_ADMIN: 'STREAM_ENDED_BY_ADMIN',
  // MF-3/MF-4 - Watch Party (BR-60)
  ROOM_INVITE: 'ROOM_INVITE',
  /** 13/12/2026: a member asked to be friends, and the answer when they were accepted. */
  FRIEND_REQUEST: 'FRIEND_REQUEST',
  FRIEND_ACCEPTED: 'FRIEND_ACCEPTED',
  // MF-2 - Coin, daily reward and monthly plan
  COIN_TOPUP_SUCCESS: 'COIN_TOPUP_SUCCESS',
  COIN_TOPUP_FAILED: 'COIN_TOPUP_FAILED',
  COIN_SPENT: 'COIN_SPENT',
  COIN_RECEIVED: 'COIN_RECEIVED',
  COIN_LOW_BALANCE: 'COIN_LOW_BALANCE',
  SUB_RENEWED: 'SUB_RENEWED',
  SUB_RENEWAL_FAILED: 'SUB_RENEWAL_FAILED',
  /** 13/12/2026: the plan renews soon; sent once per period, while it can still be cancelled (BR-27). */
  SUB_RENEWAL_REMINDER: 'SUB_RENEWAL_REMINDER',
  /** 15/12/2026: the Admin changed the price of a plan that renews itself; sent when the price is set. */
  SUB_PRICE_CHANGED: 'SUB_PRICE_CHANGED',
  SUBSCRIPTION_CANCELLED: 'SUBSCRIPTION_CANCELLED',
  EPISODE_ACCESS_REFUNDED: 'EPISODE_ACCESS_REFUNDED',
  REWARD_SPIN_WON: 'REWARD_SPIN_WON',
  // AI Customer Support (plan §3.5)
  SUPPORT_CASE_ESCALATED: 'SUPPORT_CASE_ESCALATED',
  SUPPORT_CASE_ASSIGNED: 'SUPPORT_CASE_ASSIGNED',
  SUPPORT_MEMBER_REPLIED: 'SUPPORT_MEMBER_REPLIED',
  SUPPORT_AGENT_REPLIED: 'SUPPORT_AGENT_REPLIED',
  SUPPORT_CASE_CLOSED: 'SUPPORT_CASE_CLOSED',
} as const;

export type NotificationType = (typeof NOTIFICATION_TYPE)[keyof typeof NOTIFICATION_TYPE];

/**
 * Oversight (2026-11-28): the project notifications the Admins also receive, so they can follow what matters without
 * working on the projects: a release, a take-down, a late or dead delivery and a stopped project. A signed
 * contract is sent to them by the contract completion itself. The Admin who caused one is left out.
 */
export const ADMIN_FOLLOWED_TYPES: ReadonlySet<NotificationType> = new Set<NotificationType>([
  NOTIFICATION_TYPE.PROJECT_STOPPED,
  NOTIFICATION_TYPE.EPISODE_PUBLISHED,
  NOTIFICATION_TYPE.EPISODE_UNPUBLISHED,
  NOTIFICATION_TYPE.EPISODE_OVERDUE,
  NOTIFICATION_TYPE.HLS_LINK_DEAD,
]);
