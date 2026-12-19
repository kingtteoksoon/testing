import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { PrismaService } from "./prisma.service";

@Injectable()
export class SessionCleanupService {
  private readonly logger = new Logger(SessionCleanupService.name);
  constructor(private readonly db: PrismaService) {}
  @Cron("0 30 2 * * *")
  async removeExpiredSessions() {
    if (!(await this.db.databaseAvailable())) return;
    const result = await this.db.session.deleteMany({ where: { OR: [{ expiresAt: { lt: new Date() } }, { idleExpiresAt: { lt: new Date() } }] } });
    if (result.count) this.logger.log(`Removed ${result.count} expired sessions.`);
  }
}