import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types';
import { type Actor, bootApp, signIn } from './support/api';
import { registerMember } from './support/members';

interface MemberDevices {
  member: { id: string; email: string };
  limits: { maxRegisteredDevices: number; maxConcurrentStreams: number };
  devices: { id: string; name: string }[];
  activeSessions: unknown[];
  activity: { newDevices: number; removedDevices: number; limitRefusals: number; signals: string[] };
}

interface Overview {
  registeredDevices: number;
  liveStreams: number;
  flaggedAccounts: { member: { id: string }; limitRefusals: number; signals: string[] }[];
}

type Bell = { data: { type: string; link: string | null }[] };

/** MF-4 in the back office (10/12/2026): the Admin follows and manages members' devices, the Staff only reads them. */
describe('Member devices in the back office (e2e)', () => {
  let app: INestApplication<App>;
  let admin: Actor;
  let staff: Actor;
  let member: Actor;
  let memberEmail: string;

  const registerDevice = (actor: Actor, status = 200) =>
    actor.post('/devices', { deviceName: 'Pixel 8', devicePlatform: 'ANDROID' }, status);
  const devicesOf = (actor: Actor, userId: string) => actor.get<MemberDevices>(`/admin/members/${userId}/devices`);

  beforeAll(async () => {
    app = await bootApp();
    [admin, staff, member] = await Promise.all([
      signIn(app, 'admin@aicinema.com'),
      signIn(app, 'staff@aicinema.com'),
      registerMember(app),
    ]);
    await registerDevice(member);
    memberEmail = (await devicesOf(admin, member.id)).member.email;
  });

  afterAll(() => app.close());

  it('lets the Staff read a member’s devices but neither act on them nor see the platform overview', async () => {
    const view = await devicesOf(staff, member.id);

    expect(view.devices).toEqual([expect.objectContaining({ name: 'Pixel 8' })]);
    expect(view.devices[0]).not.toHaveProperty('deviceKey');
    expect(view.activity).toMatchObject({ newDevices: 1, removedDevices: 0 });
    expect(view.limits.maxRegisteredDevices).toBeGreaterThanOrEqual(1);

    await staff.get('/admin/devices/overview', 403);
    await staff.call('delete', `/admin/members/${member.id}/devices/${view.devices[0].id}`, undefined, 403);
    await staff.post(`/admin/members/${member.id}/streams/${randomUUID()}/end`, {}, 403);
    // A member reads only their own devices.
    await member.get(`/admin/members/${member.id}/devices`, 403);
  });

  it('answers 404 for an account that is not a member', async () => {
    await admin.get(`/admin/members/${admin.id}/devices`, 404);
    await admin.post(`/admin/members/${member.id}/streams/${randomUUID()}/end`, {}, 404);
  });

  it('flags an account that keeps hitting the device limit', async () => {
    const { limits } = await devicesOf(admin, member.id);
    // Phones beyond the plan's limit are refused; each refusal counts as a sharing signal.
    const phones = await Promise.all(
      Array.from({ length: limits.maxRegisteredDevices + 2 }, () => signIn(app, memberEmail, 'Member@123')),
    );
    for (const [i, phone] of phones.entries())
      await registerDevice(phone, i < limits.maxRegisteredDevices - 1 ? 200 : 403);

    const view = await devicesOf(admin, member.id);
    expect(view.activity.limitRefusals).toBe(3);
    expect(view.activity.signals).toContain('LIMIT_REFUSALS');

    const overview = await admin.get<Overview>('/admin/devices/overview');
    expect(overview.registeredDevices).toBeGreaterThanOrEqual(limits.maxRegisteredDevices);
    expect(overview.flaggedAccounts).toContainEqual(
      expect.objectContaining({ member: expect.objectContaining({ id: member.id }), limitRefusals: 3 }),
    );
  });

  it('lets the Admin remove a member’s device, which the member is told about', async () => {
    const before = await devicesOf(admin, member.id);
    const device = before.devices[0];

    await admin.call('delete', `/admin/members/${member.id}/devices/${device.id}`, undefined, 204);
    await admin.call('delete', `/admin/members/${member.id}/devices/${device.id}`, undefined, 404);

    const after = await devicesOf(admin, member.id);
    expect(after.devices.map((d) => d.id)).not.toContain(device.id);
    expect(after.activity.removedDevices).toBe(before.activity.removedDevices + 1);

    const bell = await member.get<Bell>('/notifications?limit=100');
    expect(bell.data).toContainEqual(expect.objectContaining({ type: 'DEVICE_REMOVED_BY_ADMIN', link: '/devices' }));
  });
});
