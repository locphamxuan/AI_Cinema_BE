export const NOTIFICATION_UPDATED_EVENT = 'NOTIFICATIONS_UPDATED';
export const NOTIFICATION_USER_CHANNEL = (userId: string) => `notifications:user:${userId}`;
/** Sent to a member's channel when one of their devices was removed: that install signs out (MF-4). */
export const DEVICE_SIGNED_OUT_EVENT = 'DEVICE_SIGNED_OUT';
