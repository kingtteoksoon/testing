import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { PrismaService } from "./prisma.service";
import { PlatformController } from "./platform.controller";
import { HealthController } from "./health.controller";
import { ChatGateway } from "./chat.gateway";
import { AuditInterceptor } from "./audit.interceptor";

@Module({
  controllers: [HealthController, PlatformController],
  providers: [PrismaService, ChatGateway, { provide: APP_INTERCEPTOR, useClass: AuditInterceptor }],
})
export class AppModule {}