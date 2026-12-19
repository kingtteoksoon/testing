import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export type StorageMode = "mysql" | "json";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private connected = false;
  private mode: StorageMode = "json";
  private startupError: string | null = null;

  /**
   * Storage mode is deliberately selected once during bootstrap.
   * A database that becomes reachable later must not silently replace the
   * active JSON store in a running process; migration is a startup operation.
   */
  async onModuleInit() {
    const requestedMode = (process.env.DATA_STORE ?? "auto").toLowerCase();
    if (!["auto", "json", "mysql"].includes(requestedMode)) {
      throw new Error("DATA_STORE must be one of: auto, json, mysql");
    }

    if (requestedMode === "json") {
      this.mode = "json";
      this.logger.warn("Storage mode: JSON (forced by DATA_STORE=json).");
      return;
    }

    try {
      await this.$connect();
      await execFileAsync("npx", ["prisma", "db", "push", "--schema", "../../prisma/schema.prisma"], {
        cwd: process.cwd(), timeout: 120_000, maxBuffer: 4 * 1024 * 1024
      });
      await execFileAsync("npx", ["prisma", "db", "seed", "--schema", "../../prisma/schema.prisma"], {
        cwd: process.cwd(), timeout: 120_000, maxBuffer: 4 * 1024 * 1024
      });
      await this.$queryRaw`SELECT 1`;
      this.connected = true;
      this.mode = "mysql";
      this.logger.log("Storage mode: MySQL. Database connection and schema initialization succeeded.");
    } catch (error: any) {
      this.connected = false;
      this.mode = "json";
      this.startupError = String(error?.message ?? error).slice(0, 500);
      try { await this.$disconnect(); } catch { /* The connection may never have opened. */ }
      if (requestedMode === "mysql") {
        throw new Error(`DATA_STORE=mysql was requested, but MySQL initialization failed: ${this.startupError}`);
      }
      this.logger.warn(`MySQL unavailable; starting in JSON mode. ${this.startupError}`);
    }
  }

  storageStatus() {
    return {
      mode: this.mode,
      connected: this.mode === "mysql" && this.connected,
      startupError: this.startupError
    };
  }

  async databaseAvailable(): Promise<boolean> {
    if (this.mode !== "mysql" || !this.connected) return false;
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch (error: any) {
      this.connected = false;
      this.logger.error(`MySQL connection was lost. Restart the server after restoring MySQL; automatic mode switching is disabled. ${error?.message ?? ""}`);
      return false;
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
