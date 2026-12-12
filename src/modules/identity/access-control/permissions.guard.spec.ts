import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { PERMISSION } from 'src/common/auth/permissions';
import { IS_PUBLIC_KEY } from 'src/common/decorators/public.decorator';
import { PERMISSIONS_KEY } from 'src/common/decorators/require-permission.decorator';
import { AccessControlService } from './access-control.service';
import { PermissionsGuard } from './permissions.guard';

describe('PermissionsGuard', () => {
  const accessControl = {
    accountState: jest.fn(),
    permissionsOf: jest.fn(),
    deviceSignedOut: jest.fn(),
  };
  const metadata: Record<string, unknown> = {};
  const reflector = { getAllAndOverride: (key: string) => metadata[key] } as unknown as Reflector;
  const guard = new PermissionsGuard(reflector, accessControl as unknown as AccessControlService);
  const contextFor = (user?: { id: string; role: UserRole }, headers?: Record<string, string>) =>
    ({
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({ getRequest: () => ({ user, headers }) }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jest.clearAllMocks();
    delete metadata[IS_PUBLIC_KEY];
    metadata[PERMISSIONS_KEY] = [PERMISSION.CONTENT_REVIEW, PERMISSION.PROJECT_MANAGE];
    accessControl.accountState.mockResolvedValue({ role: UserRole.CONTENT_MANAGER, isActive: true });
    accessControl.permissionsOf.mockResolvedValue(new Set([PERMISSION.PROJECT_MANAGE]));
  });

  describe('a member on a removed device', () => {
    const KEY = '0b9a8d34-6c1e-4f2a-9d3b-5e7f1a2c4d6e';
    const member = () => ({ id: 'm1', role: UserRole.MEMBER });

    beforeEach(() => {
      delete metadata[PERMISSIONS_KEY];
      accessControl.accountState.mockResolvedValue({ role: UserRole.MEMBER, isActive: true });
    });

    it('is refused with DEVICE_SIGNED_OUT at once, before the token expires', async () => {
      accessControl.deviceSignedOut.mockResolvedValue(true);
      await expect(guard.canActivate(contextFor(member(), { 'x-device-id': KEY }))).rejects.toMatchObject({
        response: { details: { reason: 'DEVICE_SIGNED_OUT' } },
      });
      expect(accessControl.deviceSignedOut).toHaveBeenCalledWith('m1', KEY);
    });

    it('goes on from a device still signed in', async () => {
      accessControl.deviceSignedOut.mockResolvedValue(false);
      await expect(guard.canActivate(contextFor(member(), { 'x-device-id': KEY }))).resolves.toBe(true);
    });

    it('is not checked without a valid device id, nor for staff accounts', async () => {
      await expect(guard.canActivate(contextFor(member(), { 'x-device-id': 'nope' }))).resolves.toBe(true);
      await expect(guard.canActivate(contextFor(member()))).resolves.toBe(true);
      accessControl.accountState.mockResolvedValue({ role: UserRole.ADMIN, isActive: true });
      await expect(guard.canActivate(contextFor(member(), { 'x-device-id': KEY }))).resolves.toBe(true);
      expect(accessControl.deviceSignedOut).not.toHaveBeenCalled();
    });
  });

  it('lets through a role holding any one of the listed permissions', async () => {
    await expect(guard.canActivate(contextFor({ id: 'u1', role: UserRole.CONTENT_MANAGER }))).resolves.toBe(true);
  });

  it('checks the role stored now, not the one frozen in the token', async () => {
    const user = { id: 'u1', role: UserRole.CONTENT_MANAGER };
    accessControl.accountState.mockResolvedValue({ role: UserRole.CONTENT_MANAGER, isActive: true });
    accessControl.permissionsOf.mockResolvedValue(new Set([PERMISSION.MEDIA_INGEST]));

    await expect(guard.canActivate(contextFor(user))).rejects.toThrow(ForbiddenException);
    expect(user.role).toBe(UserRole.CONTENT_MANAGER);
  });

  it('shuts a locked account out even with a valid token', async () => {
    accessControl.accountState.mockResolvedValue({ role: UserRole.ADMIN, isActive: false });
    await expect(guard.canActivate(contextFor({ id: 'u1', role: UserRole.ADMIN }))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('skips public endpoints without touching the database', async () => {
    metadata[IS_PUBLIC_KEY] = true;
    await expect(guard.canActivate(contextFor())).resolves.toBe(true);
    expect(accessControl.accountState).not.toHaveBeenCalled();
  });
});
