import { Controller, Get } from "@nestjs/common";
import { PrismaService } from "./prisma.service";

@Controller("health")
export class HealthController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  check() {
    return {
      status: "ok",
      service: "ecp-api",
      storage: this.db.storageStatus(),
      timestamp: new Date().toISOString()
    };
  }
}
