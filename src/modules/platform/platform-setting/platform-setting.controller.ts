import { Body, Controller, Get, Patch } from '@nestjs/common';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { UpdatePlatformSettingRequestDto } from './dto/update-platform-setting.request.dto';
import { PlatformSettingService, publicSettings } from './platform-setting.service';

@ApiTags('platform-settings')
@ApiBearerAuth()
// Served on both paths: MF-2 Admin clients use `admin/platform-settings`, older callers the plain one.
@Controller(['platform-settings', 'admin/platform-settings'])
export class PlatformSettingController {
  constructor(private readonly platformSettingService: PlatformSettingService) {}

  @Get()
  // The Content Manager reads the price range while pricing; only the Admin changes the settings.
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE, PERMISSION.EPISODE_PUBLISH, PERMISSION.EPISODE_PRICE)
  async get() {
    return publicSettings(await this.platformSettingService.get());
  }

  @Patch()
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
  async update(@Body() dto: UpdatePlatformSettingRequestDto, @CurrentUser('id') userId: string) {
    return publicSettings(await this.platformSettingService.update(dto, userId));
  }
}
