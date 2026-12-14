import { Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { PlatformController } from "./platform.controller";
import { HealthController } from "./health.controller";
import { ChatGateway } from "./chat.gateway";

@Module({
  controllers: [HealthController, PlatformController],
  providers: [PrismaService, ChatGateway],
})
export class AppModule {}