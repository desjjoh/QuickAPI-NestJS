import { TransactionsModule } from '@/modules/system/transactions/transactions.module';
import { IdentityModule } from '@/modules/domain/identity/identity.module';
import { Module } from '@nestjs/common';
import { UserAdministrationController } from './controllers/users.controller';
import { AdministrationMetricsController } from './controllers/metrics.controller';
import { UserAdminService } from './service/users.service';
import { UserAdministrationMetricsService } from './service/user-metrics.service';
import { AuditModule } from '@/modules/domain/audit/audit.module';
import { UserActivityAdminService } from './service/user-activity.service';
import { AuditAdministrationController } from './controllers/audit.controller';
import { AuditAdministrationService } from './service/audit.service';
import { TokenModule } from '@/modules/system/tokens/token.module';
import { IdempotencyModule } from '@/modules/system/idempotency/idempotency.module';

@Module({
  imports: [
    TransactionsModule,
    IdentityModule,
    AuditModule,
    TokenModule,
    IdempotencyModule,
  ],
  providers: [
    UserAdminService,
    UserAdministrationMetricsService,
    UserActivityAdminService,
    AuditAdministrationService,
  ],
  controllers: [
    UserAdministrationController,
    AuditAdministrationController,
    AdministrationMetricsController,
  ],
})
export class AdministrationApiModule {}
