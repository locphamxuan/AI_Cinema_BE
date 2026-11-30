import { Global, Module } from '@nestjs/common';
import { AccessControlController } from './access-control.controller';
import { AccessControlService } from './access-control.service';
import { PermissionCatalogSync } from './permission-catalog.sync';

@Global()
@Module({
  controllers: [AccessControlController],
  providers: [AccessControlService, PermissionCatalogSync],
  exports: [AccessControlService],
})
export class AccessControlModule {}
