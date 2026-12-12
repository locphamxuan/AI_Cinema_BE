import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/modules/platform/audit-log/audit-log.module';
import { PlatformSettingModule } from 'src/modules/platform/platform-setting/platform-setting.module';
import { DeviceEligibilityPort } from '../playback-access/device-eligibility.port';
import { PlaybackAccessModule } from '../playback-access/playback-access.module';
import { WatchProgressModule } from '../watch-progress/watch-progress.module';
import { DeviceAdminController } from './device-admin.controller';
import { DeviceAdminService } from './device-admin.service';
import { DeviceController } from './device.controller';
import { DeviceEligibilityService } from './device-eligibility.service';
import { DeviceMonitorService } from './device-monitor.service';
import { DeviceService } from './device.service';

/** Main Flow 4: device registration, plan device/stream limits, the member's device list and its back-office view. */
@Module({
  imports: [AuditLogModule, PlatformSettingModule, PlaybackAccessModule, WatchProgressModule],
  controllers: [DeviceController, DeviceAdminController],
  providers: [
    DeviceService,
    DeviceAdminService,
    DeviceMonitorService,
    { provide: DeviceEligibilityPort, useClass: DeviceEligibilityService },
  ],
  exports: [DeviceEligibilityPort, DeviceMonitorService],
})
export class DeviceModule {}
