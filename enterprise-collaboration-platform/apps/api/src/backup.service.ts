import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { spawn } from "child_process";
import { mkdirSync, statSync, createWriteStream, createReadStream, existsSync, chmodSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { PrismaService } from "./prisma.service";

const execFileAsync=promisify(execFile);
@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);
  private running = false;
  constructor(private readonly db: PrismaService) {}
  @Cron("0 0 2 * * *")
  async scheduledBackup() {
    if(this.db.isJsonMode()){await this.run();return;}
    if (!(await this.db.databaseAvailable())) return;
    await this.run();
  }
  private runProcess(command:string,args:string[]) {
    return new Promise<void>((resolve,reject)=>{
      const child=spawn(command,args,{stdio:["ignore","ignore","pipe"]});
      let stderr="";
      child.stderr.on("data",chunk=>{stderr+=chunk.toString();});
      child.on("error",reject);
      child.on("close",code=>code===0?resolve():reject(new Error(stderr||`${command} exited with code ${code}`)));
    });
  }
  private async restoreJson(backup:any) {
    const storage=process.env.STORAGE_DIR??"storage";
    const listing=await execFileAsync("tar",["-tzf",backup.filePath],{maxBuffer:4*1024*1024});
    const entries=listing.stdout.split("\n").filter(Boolean);
    if(entries.some(x=>x.startsWith("/")||x.split("/").includes("..")))throw new Error("Unsafe JSON backup archive path.");
    await this.runProcess("tar",["-xzf",backup.filePath,"-C",storage]);
    await this.db.getJsonStore().reload();
    return {id:backup.id,filename:backup.filename,restored:true,storage:"json"};
  }
  async restore(backupId: bigint) {
    if(!this.db.isJsonMode() && !(await this.db.databaseAvailable())) throw new Error("Database restore is unavailable while MySQL is disconnected.");
    const backup = await this.db.backupRecord.findUnique({ where: { id: backupId } });
    if (!backup || backup.status !== "COMPLETED" || !existsSync(backup.filePath)) throw new Error("Completed backup file not found.");
    if(this.db.isJsonMode())return this.restoreJson(backup);
    if(String(backup.filename).startsWith("ecp-json-"))throw new BadRequestException("A JSON-mode backup must be restored in JSON mode, not into an active MySQL primary database.");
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
    return { id: backup.id, filename: backup.filename, restored: true, storage:"mysql" };
  }
  private async runJson() {
    if(this.running)throw new Error("A backup is already running.");
    this.running=true;
    try {
      const storage=process.env.STORAGE_DIR??"storage";
      const directory=join(storage,"backups");
      mkdirSync(directory,{recursive:true,mode:0o700});
      for(const name of ["json-database","memos","chats","json-fallback"])mkdirSync(join(storage,name),{recursive:true});
      const filename=`ecp-json-${new Date().toISOString().replace(/[:.]/g,"-")}-${randomBytes(3).toString("hex")}.tar.gz`;
      const path=join(directory,filename);
      const record=await this.db.backupRecord.create({data:{filename,filePath:path,size:0n,status:"COMPLETED"}});
      try {
        await this.runProcess("tar",["-czf",path,"-C",storage,"json-database","memos","chats","json-fallback"]);
        chmodSync(path,0o600);
        const size=BigInt(statSync(path).size);
        await this.db.backupRecord.update({where:{id:record.id},data:{size}});
        return {id:record.id,filename,size:String(size),status:"COMPLETED",storage:"json"};
      } catch(error:any) {
        await this.db.backupRecord.update({where:{id:record.id},data:{status:"FAILED",error:String(error?.message??error)}});
        throw error;
      }
    } finally {this.running=false;}
  }
  async run() {
    if(this.db.isJsonMode())return this.runJson();
    if (!(await this.db.databaseAvailable())) throw new Error("Database backup is unavailable while MySQL is disconnected.");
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
      return { id: record.id, filename, size: String(size), status: "COMPLETED", storage:"mysql" };
    } catch (error: any) {
      await this.db.backupRecord.update({ where: { id: record.id }, data: { status: "FAILED", error: String(error?.message ?? error) } });
      this.logger.error("Database backup failed", error?.stack);
      throw error;
    } finally { this.running = false; }
  }
}
