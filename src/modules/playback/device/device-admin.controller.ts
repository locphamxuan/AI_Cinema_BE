import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { DeviceAdminService } from './device-admin.service';
import { DeviceMonitorService } from './device-monitor.service';
import { DeviceService } from './device.service';
import { CreateDeviceRequestDto, DeviceListQueryDto, UpdateDeviceRequestDto } from './dto/admin-device.request.dto';

const ID = new ParseUUIDPipe({ version: '4' });

/**
 * MF-4 in the back office: the Admin follows the devices of every member and removes a device or ends a stream for
 * one, and keeps the table of every member device (list, add, rename, remove); the Staff only reads a member's devices while helping them (member:ops.read).
 */
@ApiTags('admin-devices')
@ApiBearerAuth()
@Controller('admin')
export class DeviceAdminController {
  constructor(
    private readonly monitor: DeviceMonitorService,
    private readonly devices: DeviceService,
    private readonly table: DeviceAdminService,
  ) {}

  @Get('devices')
  @RequirePermission(PERMISSION.USER_READ)
  @ApiOperation({ summary: 'Every member device, searchable by device, member name or email, newest seen first' })
  list(@Query() query: DeviceListQueryDto) {
    return this.table.list(query);
  }

  @Post('devices')
  @RequirePermission(PERMISSION.USER_MANAGE)
  @ApiOperation({ summary: "Add a device to a member, within their plan's device limit" })
  create(@Body() dto: CreateDeviceRequestDto) {
    const { userId, ...device } = dto;
    return this.table.create(userId, device);
  }

  @Patch('members/:userId/devices/:deviceId')
  @RequirePermission(PERMISSION.USER_MANAGE)
  @ApiOperation({ summary: "Rename a member's device or correct its platform" })
  update(
    @Param('userId', ID) userId: string,
    @Param('deviceId', ID) deviceId: string,
    @Body() dto: UpdateDeviceRequestDto,
  ) {
    return this.table.update(userId, deviceId, dto);
  }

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
