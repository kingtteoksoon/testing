import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { spawn } from "child_process";
import { mkdirSync, statSync, createWriteStream, createReadStream, existsSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";
import { PrismaService } from "./prisma.service";

@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);
  private running = false;
  constructor(private readonly db: PrismaService) {}
  @Cron("0 0 2 * * *")
  async scheduledBackup() {
    if (!(await this.db.databaseAvailable())) return;
    await this.run();
  }
  async restore(backupId: bigint) {
    if (!(await this.db.databaseAvailable())) throw new Error("Database restore is unavailable in JSON storage mode.");
    const backup = await this.db.backupRecord.findUnique({ where: { id: backupId } });
    if (!backup || backup.status !== "COMPLETED" || !existsSync(backup.filePath)) throw new Error("Completed backup file not found.");
    const raw = process.env.DATABASE_URL;
    if (!raw) throw new Error("DATABASE_URL is missing.");
    const url = new URL(raw);
    const database = decodeURIComponent(url.pathname.slice(1));
    await new Promise<void>((resolve, reject) => {
      const child = spawn("mysql", ["-h",url.hostname,"-P",url.port || "3306","-u",decodeURIComponent(url.username),database], {
        env: { ...process.env, MYSQL_PWD: decodeURIComponent(url.password) }
      });
      const input = createReadStream(backup.filePath);
      input.on("error", reject);
      input.pipe(child.stdin);
      let stderr = "";
      child.stderr.on("data", chunk => { stderr += chunk.toString(); });
      child.on("error", reject);
      child.on("close", code => code === 0 ? resolve() : reject(new Error(stderr || `mysql restore exited with code ${code}`)));
    });
    return { id: backup.id, filename: backup.filename, restored: true };
  }
  async run() {
    if (!(await this.db.databaseAvailable())) throw new Error("Database backup is unavailable in JSON storage mode.");
    if (this.running) throw new Error("A backup is already running.");
    this.running = true;
    const raw = process.env.DATABASE_URL;
    if (!raw) { this.running = false; throw new Error("DATABASE_URL is missing."); }
    const url = new URL(raw);
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    const directory = join(process.env.STORAGE_DIR ?? "storage", "backups");
    mkdirSync(directory, { recursive: true });
    const filename = `ecp-${new Date().toISOString().replace(/[:.]/g,"-")}-${randomBytes(3).toString("hex")}.sql`;
    const path = join(directory, filename);
    const record = await this.db.backupRecord.create({ data: { filename, filePath: path, status: "RUNNING" } });
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn("mysqldump", ["--single-transaction","--quick","--skip-lock-tables","-h",url.hostname,"-P",url.port || "3306","-u",decodeURIComponent(url.username),database], {
          env: { ...process.env, MYSQL_PWD: decodeURIComponent(url.password) }
        });
        const stream = createWriteStream(path, { mode: 0o600 });
        child.stdout.pipe(stream);
        stream.on("error", reject);
        let stderr = "";
        child.stderr.on("data", chunk => { stderr += chunk.toString(); });
        child.on("error", reject);
        child.on("close", code => {
          if (code !== 0) { stream.destroy(); reject(new Error(stderr || `mysqldump exited with code ${code}`)); }
          else stream.on("finish", resolve);
        });
      });
      const size = BigInt(statSync(path).size);
      await this.db.backupRecord.update({ where: { id: record.id }, data: { status: "COMPLETED", size } });
      return { id: record.id, filename, size: String(size), status: "COMPLETED" };
    } catch (error: any) {
      await this.db.backupRecord.update({ where: { id: record.id }, data: { status: "FAILED", error: String(error?.message ?? error) } });
      this.logger.error("Database backup failed", error?.stack);
      throw error;
    } finally { this.running = false; }
  }
}
