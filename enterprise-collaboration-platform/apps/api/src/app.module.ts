import { Module } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { PrismaService } from "./prisma.service";
import { PlatformController } from "./platform.controller";
import { HealthController } from "./health.controller";
import { ChatGateway } from "./chat.gateway";
import { AuditInterceptor } from "./audit.interceptor";
import { IdempotencyInterceptor } from "./idempotency.interceptor";
import { CalendarReminderService } from "./calendar-reminder.service";
import { BackupService } from "./backup.service";
import { SessionCleanupService } from "./session-cleanup.service";
import { JsonFallbackStore } from "./json-fallback.store";
import { JsonFallbackSyncService } from "./json-fallback-sync.service";
import { RetentionService } from "./retention.service";

@Module({
  imports: [ScheduleModule.forRoot(), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }])],
  controllers: [HealthController, PlatformController],
  providers: [PrismaService, ChatGateway, CalendarReminderService, BackupService, SessionCleanupService, JsonFallbackStore, JsonFallbackSyncService, RetentionService, { provide: APP_GUARD, useClass: ThrottlerGuard }, { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor }, { provide: APP_INTERCEPTOR, useClass: AuditInterceptor }],
})
export class AppModule {}