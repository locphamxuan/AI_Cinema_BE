import { Module } from '@nestjs/common';
import { AuditLogModule } from 'src/modules/platform/audit-log/audit-log.module';
import { NotificationModule } from 'src/modules/platform/notification/notification.module';
import { PlatformSettingModule } from 'src/modules/platform/platform-setting/platform-setting.module';
import { MembershipPlanController } from './membership-plan.controller';
import { MembershipPlanService } from './membership-plan.service';
import { PlanPriceNoticeService } from './plan-price-notice.service';
import { MembershipPlanAdminController } from 'src/modules/episode-access/membership-plan/admin-membership-plan.controller';

/** The plan catalogue: the public price list and the Admin screen that maintains it. */
@Module({
  imports: [AuditLogModule, NotificationModule, PlatformSettingModule],
  controllers: [MembershipPlanController, MembershipPlanAdminController],
  providers: [MembershipPlanService, PlanPriceNoticeService],
  exports: [MembershipPlanService],
})
export class MembershipPlanModule {}
