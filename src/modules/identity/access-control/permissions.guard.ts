import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { isUUID } from 'class-validator';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { IS_PUBLIC_KEY } from 'src/common/decorators/public.decorator';
import { PERMISSIONS_KEY } from 'src/common/decorators/require-permission.decorator';
import { AccessControlService } from './access-control.service';

/**
 * Runs after JwtAuthGuard. Refreshes the caller's role from the database (so a role change
 * or a deactivation applies without waiting for the token to expire), then checks the
 * permissions the endpoint names with @RequirePermission(). A member calling from an install that was removed
 * (X-Device-Id whose sessions are all signed out) is refused with DEVICE_SIGNED_OUT at once, not when the token expires.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accessControl: AccessControlService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
      headers?: Record<string, string | string[] | undefined>;
    }>();
    const { user } = request;
    if (!user) return true;

    const account = await this.accessControl.accountState(user.id);
    if (!account) throw new UnauthorizedException('Account no longer available');
    if (!account.isActive) throw new UnauthorizedException('This account has been deactivated');
    user.role = account.role;
    await this.assertDeviceSignedIn(user.id, account.role, request.headers?.['x-device-id']);

    const required = this.reflector.getAllAndOverride<string[] | undefined>(PERMISSIONS_KEY, targets);
    if (!required?.length) return true;

    const held = await this.accessControl.permissionsOf(user.role);
    if (!required.some((permission) => held.has(permission))) {
      throw new ForbiddenException(`This action requires the permission ${required.join(' or ')}`);
    }
    return true;
  }

  private async assertDeviceSignedIn(userId: string, role: UserRole, header: string | string[] | undefined) {
    if (role !== UserRole.MEMBER || typeof header !== 'string' || !isUUID(header, 4)) return;
    if (!(await this.accessControl.deviceSignedOut(userId, header))) return;
    throw new UnauthorizedException({
      message: 'This device was removed from the account; sign in again',
      details: { reason: 'DEVICE_SIGNED_OUT' },
    });
  }
}
