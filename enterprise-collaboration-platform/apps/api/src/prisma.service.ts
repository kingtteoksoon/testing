import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private connected = false;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private connecting = false;

  async onModuleInit() {
    await this.connectSafely();
    this.retryTimer = setInterval(() => { void this.connectSafely(); }, 5000);
    this.retryTimer.unref?.();
  }

  private async connectSafely() {
    if (this.connected || this.connecting) return;
    this.connecting = true;
    try {
      await this.$connect();
      await this.$queryRaw`SELECT 1`;
      this.connected = true;
    } catch {
      this.connected = false;
      // Keep the API process alive while MySQL is unavailable.
    } finally {
      this.connecting = false;
    }
  }

  async databaseAvailable(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      this.connected = true;
      return true;
    } catch {
      this.connected = false;
      void this.connectSafely();
      return false;
    }
  }

  async onModuleDestroy() {
    if (this.retryTimer) clearInterval(this.retryTimer);
    await this.$disconnect();
  }
}
