import { Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { PlatformController } from "./platform.controller";
import { HealthController } from "./health.controller";

@Module({
  controllers: [HealthController, PlatformController],
  providers: [PrismaService],
})
export class AppModule {}