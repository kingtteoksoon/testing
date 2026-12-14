import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { ScheduleModule } from "@nestjs/schedule";
import { PrismaService } from "./prisma.service";
import { PlatformController } from "./platform.controller";
import { HealthController } from "./health.controller";
import { ChatGateway } from "./chat.gateway";
import { AuditInterceptor } from "./audit.interceptor";
import { CalendarReminderService } from "./calendar-reminder.service";
import { BackupService } from "./backup.service";

@Module({
  imports: [ScheduleModule.forRoot()],
  controllers: [HealthController, PlatformController],
  providers: [PrismaService, ChatGateway, CalendarReminderService, BackupService, { provide: APP_INTERCEPTOR, useClass: AuditInterceptor }],
})
export class AppModule {}