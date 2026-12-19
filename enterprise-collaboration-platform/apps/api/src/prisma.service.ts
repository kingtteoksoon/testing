import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private connected = false;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private connecting = false;

  onModuleInit() {
    // Do not block Nest startup on a database connection attempt.
    void this.connectSafely();
    this.retryTimer = setInterval(() => { void this.connectSafely(); }, 5000);
    this.retryTimer.unref?.();
  }

  private async connectSafely() {
    if (this.connected || this.connecting) return;
    this.connecting = true;
    try {
      await this.$connect();
      // Apply schema and seed only after SQL is reachable. This also runs after recovery.
      await execFileAsync("npx", ["prisma", "db", "push", "--schema", "../../prisma/schema.prisma"], {
        cwd: process.cwd(), timeout: 120_000, maxBuffer: 4 * 1024 * 1024
      });
      await execFileAsync("npx", ["prisma", "db", "seed", "--schema", "../../prisma/schema.prisma"], {
        cwd: process.cwd(), timeout: 120_000, maxBuffer: 4 * 1024 * 1024
      });
      await this.$queryRaw`SELECT 1`;
      this.connected = true;
    } catch {
      this.connected = false;
      try { await this.$disconnect(); } catch { /* retry on the next interval */ }
    } finally {
      this.connecting = false;
    }
  }

  async databaseAvailable(): Promise<boolean> {
    if (!this.connected) {
      void this.connectSafely();
      return false;
    }
    try {
      await this.$queryRaw`SELECT 1`;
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
