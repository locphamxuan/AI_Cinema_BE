import type { AuditEntry } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import type { PrismaService, PrismaTx } from 'src/infrastructure/prisma/prisma.service';

/**
 * MF-4 device activity: every device added, removed or refused is an audit row filed under the member account
 * (entity User, id = the member), so one indexed query answers what an account did with its devices lately. The
 * Admin reads it to spot a shared account, and registration reads it to stop a member swapping phones without end.
 */
export const DEVICE_ACTIVITY_WINDOW_DAYS = 30;

/** An account is flagged once it reaches either count within the window. */
export const SHARING_FLAG = { limitRefusals: 3, deviceChanges: 3 } as const;

export type DeviceLimitReason = 'DEVICE_LIMIT_REACHED' | 'DEVICE_CHANGE_LIMIT_REACHED' | 'CONCURRENT_LIMIT_REACHED';

const DEVICE_EVENTS = [
  CONTENT_EVENT.DEVICE_REGISTERED,
  CONTENT_EVENT.DEVICE_REMOVED,
  CONTENT_EVENT.DEVICE_LIMIT_REFUSED,
] as const;

export interface DeviceActivity {
  newDevices: number;
  removedDevices: number;
  limitRefusals: number;
}

type Db = PrismaService | PrismaTx;

function memberEvent(action: AuditEntry['action'], userId: string, actorId: string, payload: Record<string, unknown>) {
  return { action, entityType: 'User', entityId: userId, projectId: null, actorId, payload } satisfies AuditEntry;
}

export function deviceRegistered(userId: string, device: { id: string; platform: string }): AuditEntry {
  return memberEvent(CONTENT_EVENT.DEVICE_REGISTERED, userId, userId, {
    deviceId: device.id,
    platform: device.platform,
  });
}

/** `actorId` is the member removing their own device, or the Admin removing it for them. */
export function deviceRemoved(userId: string, deviceId: string, actorId: string): AuditEntry {
  return memberEvent(CONTENT_EVENT.DEVICE_REMOVED, userId, actorId, { deviceId });
}

export function deviceLimitRefused(userId: string, reason: DeviceLimitReason): AuditEntry {
  return memberEvent(CONTENT_EVENT.DEVICE_LIMIT_REFUSED, userId, userId, { reason });
}

export function activitySince(now: Date = new Date()): Date {
  return new Date(now.getTime() - DEVICE_ACTIVITY_WINDOW_DAYS * 24 * 3600 * 1000);
}

function emptyActivity(): DeviceActivity {
  return { newDevices: 0, removedDevices: 0, limitRefusals: 0 };
}

function tally(activity: DeviceActivity, action: string, count: number): void {
  if (action === CONTENT_EVENT.DEVICE_REGISTERED) activity.newDevices += count;
  else if (action === CONTENT_EVENT.DEVICE_REMOVED) activity.removedDevices += count;
  else activity.limitRefusals += count;
}

/** The window's device activity of every account that had any, keyed by member id. */
export async function deviceActivityByMember(
  db: Db,
  since: Date,
  userId?: string,
): Promise<Map<string, DeviceActivity>> {
  const rows = await db.auditLog.groupBy({
    by: ['entityId', 'action'],
    where: {
      entityType: 'User',
      ...(userId ? { entityId: userId } : {}),
      action: { in: [...DEVICE_EVENTS] },
      createdAt: { gte: since },
    },
    _count: { _all: true },
  });
  const byMember = new Map<string, DeviceActivity>();
  for (const row of rows) {
    const activity = byMember.get(row.entityId) ?? emptyActivity();
    tally(activity, row.action, row._count._all);
    byMember.set(row.entityId, activity);
  }
  return byMember;
}

/** One member's device activity within the window. */
export async function deviceActivityOf(db: Db, userId: string, since: Date = activitySince()): Promise<DeviceActivity> {
  return (await deviceActivityByMember(db, since, userId)).get(userId) ?? emptyActivity();
}

/** Why an account looks shared: too many refusals at the limit, or too many phones added or removed. */
export function sharingSignals(activity: DeviceActivity): string[] {
  const signals: string[] = [];
  if (activity.limitRefusals >= SHARING_FLAG.limitRefusals) signals.push('LIMIT_REFUSALS');
  if (Math.max(activity.newDevices, activity.removedDevices) >= SHARING_FLAG.deviceChanges) {
    signals.push('DEVICE_CHURN');
  }
  return signals;
}
