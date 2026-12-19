import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { PrismaService } from "./prisma.service";
import { JsonFallbackStore } from "./json-fallback.store";

@Injectable()
export class JsonFallbackSyncService {
  private readonly logger = new Logger(JsonFallbackSyncService.name);
  private running = false;
  constructor(private readonly db: PrismaService, private readonly fallback: JsonFallbackStore) {}

  @Cron("*/15 * * * * *")
  async replayServerOutbox() {
    if (this.running || !this.fallback.isEnabled()) return;
    this.running = true;
    try {
      if (!(await this.db.databaseAvailable())) return;
      const items = await this.fallback.pending();
      const base = `http://127.0.0.1:${Number(process.env.API_PORT ?? 4000)}`;
      for (const item of items) {
        try {
          const response = await fetch(base + item.path, {
            method: item.method,
            headers: {
              "Content-Type": "application/json",
              "Cookie": `ecp_session=${item.token}`,
              "Idempotency-Key": item.idempotencyKey
            },
            body: JSON.stringify(item.body),
            signal: AbortSignal.timeout(20_000)
          });
          if (response.ok) {
            await this.fallback.finish(item.id, { ok: true, attempts: item.attempts + 1 });
            continue;
          }
          if (response.status === 408 || response.status === 429 || response.status >= 500) {
            this.logger.warn(`Server JSON outbox replay will retry after HTTP ${response.status}`);
            break;
          }
          if (response.status >= 400 && response.status < 500) {
            const body: any = await response.json().catch(() => ({}));
            await this.fallback.finish(item.id, { ok: false, error: `HTTP ${response.status}: ${body.message ?? "요청 거부"}`, attempts: item.attempts + 1 });
            continue;
          }
          this.logger.warn(`Server JSON outbox replay paused: HTTP ${response.status}`);
          break;
        } catch (error: any) {
          this.logger.warn(`Server JSON outbox replay paused: ${error?.message ?? "network error"}`);
          break;
        }
      }
    } catch (error: any) {
      this.logger.error(`Server JSON outbox processing failed: ${error?.message ?? "unknown"}`);
    } finally {
      this.running = false;
    }
  }
}
