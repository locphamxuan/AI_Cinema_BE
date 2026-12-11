import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { DeviceMonitorService } from './device-monitor.service';
import { DeviceService } from './device.service';

const ID = new ParseUUIDPipe({ version: '4' });

/**
 * MF-4 in the back office: the Admin follows the devices of every member and removes a device or ends a stream for
 * one; the Staff only reads a member's devices while helping them (member:ops.read).
 */
@ApiTags('admin-devices')
@ApiBearerAuth()
@Controller('admin')
export class DeviceAdminController {
  constructor(
    private readonly monitor: DeviceMonitorService,
    private readonly devices: DeviceService,
  ) {}

  @Get('devices/overview')
  @RequirePermission(PERMISSION.USER_READ)
  @ApiOperation({ summary: 'Registered devices, live streams and the accounts that look shared (last 30 days)' })
  overview() {
    return this.monitor.platformOverview();
  }

  @Get('members/:userId/devices')
  @RequirePermission(PERMISSION.USER_READ, PERMISSION.MEMBER_OPS_READ)
  @ApiOperation({ summary: "A member's devices, live streams, plan limits and device activity (read-only for Staff)" })
  memberDevices(@Param('userId', ID) userId: string) {
    return this.monitor.memberDevices(userId);
  }

  @Delete('members/:userId/devices/:deviceId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PERMISSION.USER_MANAGE)
  @ApiOperation({ summary: "Remove a member's device: ends what it plays and signs it out; the member is notified" })
  removeDevice(
    @Param('userId', ID) userId: string,
    @Param('deviceId', ID) deviceId: string,
    @CurrentUser() admin: AuthenticatedUser,
  ) {
    return this.devices.remove(userId, deviceId, admin.id);
  }

  @Post('members/:userId/streams/:sessionId/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PERMISSION.USER_MANAGE)
  @ApiOperation({ summary: "End one of a member's live streams; the member is notified" })
  endStream(
    @Param('userId', ID) userId: string,
    @Param('sessionId', ID) sessionId: string,
    @CurrentUser() admin: AuthenticatedUser,
  ) {
    return this.devices.endSession(userId, sessionId, admin.id);
  }
}
