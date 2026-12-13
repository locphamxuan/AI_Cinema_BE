import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { type Actor, bootApp, signIn } from './support/api';
import { registerMember, subscribeTo } from './support/members';

interface MemberDevices {
  member: { id: string; email: string };
  limits: { maxRegisteredDevices: number; maxConcurrentStreams: number; maxNewDevicesPer30Days: number | null };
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

  it('caps the new phones a member adds in 30 days at the limit the Admin set on the plan', async () => {
    const plan = await admin.post(
      '/admin/membership-plans',
      {
        code: `e2e_new_devices_${Date.now()}`,
        name: 'Gói giới hạn máy mới e2e',
        period: 'MONTHLY',
        durationDays: 30,
        features: { maxRegisteredDevices: 1, maxConcurrentStreams: 1, maxNewDevicesPer30Days: 2 },
      },
      201,
    );
    // Kept off sale, so other suites never list or buy it.
    await admin.patch(`/admin/membership-plans/${plan.id}`, { isActive: false });
    const swapper = await registerMember(app);
    await subscribeTo(app, swapper.id, plan.id);
    await registerDevice(swapper);
    const { member: account, limits } = await devicesOf(admin, swapper.id);
    expect(limits.maxNewDevicesPer30Days).toBe(2);

    // Remove the phone and add another one: the second new phone of the window still gets in.
    const removeOwnDevice = async (phone: Actor) => {
      const { devices } = await phone.get<{ devices: { id: string }[] }>('/devices');
      await phone.call('delete', `/devices/${devices[0].id}`, undefined, 204);
    };
    await removeOwnDevice(swapper);
    const second = await signIn(app, account.email, 'Member@123');
    await registerDevice(second);
    await removeOwnDevice(second);

    // A third new phone in 30 days is refused, although the account holds no device now.
    const third = await signIn(app, account.email, 'Member@123');
    const refused = await registerDevice(third, 403);
    expect(refused).toMatchObject({
      error: { details: { reason: 'DEVICE_CHANGE_LIMIT_REACHED', maxNewDevicesPer30Days: 2, newDevices: 2 } },
    });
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

  it('refuses the removed phone at once, while its access token is still valid, until it signs in again', async () => {
    const owner = await registerMember(app);
    const { member: account } = await devicesOf(admin, owner.id);
    const deviceKey = randomUUID();
    const http = () => request(app.getHttpServer());
    const login = async () => {
      const res = await http()
        .post('/api/auth/login')
        .set('X-Device-Id', deviceKey)
        .send({ email: account.email, password: 'Member@123' })
        .expect(200);
      return (res.body as { accessToken: string }).accessToken;
    };
    const bell = (token: string) =>
      http().get('/api/notifications').set('Authorization', `Bearer ${token}`).set('X-Device-Id', deviceKey);

    const token = await login();
    await http()
      .post('/api/devices')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Device-Id', deviceKey)
      .send({ deviceName: 'SM-N975F', devicePlatform: 'ANDROID' })
      .expect(200);
    await bell(token).expect(200);

    const { devices } = await devicesOf(admin, owner.id);
    await admin.call('delete', `/admin/members/${owner.id}/devices/${devices[0].id}`, undefined, 204);

    const refused = await bell(token).expect(401);
    expect(refused.body).toMatchObject({ error: { details: { reason: 'DEVICE_SIGNED_OUT' } } });
    await bell(await login()).expect(200);
  });

  it('lists each member once with their devices, adds a device, and never renames one', async () => {
    const owner = await registerMember(app);
    const { member: account } = await devicesOf(admin, owner.id);
    type Row = { id: string; name: string; user: { id: string } };
    const first = await admin.post<Row>('/admin/devices', {
      userId: owner.id,
      name: 'Galaxy Tab',
      platform: 'ANDROID',
    });
    await admin.patch(`/admin/members/${owner.id}/devices/${first.id}`, { name: 'Galaxy Tab S9' }, 404);

    const page = await admin.get<{
      items: { member: { id: string }; devices: { id: string; name: string }[] }[];
      total: number;
    }>(`/admin/devices?search=${encodeURIComponent(account.email)}&pageSize=10`);
    expect(page.total).toBe(1);
    expect(page.items).toHaveLength(1);
    expect(page.items[0].member.id).toBe(owner.id);
    expect(page.items[0].devices).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: first.id, name: 'Galaxy Tab' })]),
    );
    await staff.post('/admin/devices', { userId: owner.id, name: 'X', platform: 'ANDROID' }, 403);
  });
});
