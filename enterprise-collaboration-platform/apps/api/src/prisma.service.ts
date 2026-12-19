import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { JsonPrismaStore } from "./json-prisma.store";

const execFileAsync = promisify(execFile);
export type StorageMode = "mysql" | "json";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly json = new JsonPrismaStore();
  private connected = false;
  private mode: StorageMode = "json";
  private startupError: string | null = null;

  constructor() {
    super();
    return new Proxy(this, {
      get: (target, property, receiver) => {
        if (typeof property === "string" && models.has(property) && target.mode === "json") return target.json.delegate(property);
        if (property === "$transaction" && target.mode === "json") return (work:any) => target.json.transaction(work);
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
  }

  async onModuleInit() {
    const requestedMode = (process.env.DATA_STORE ?? "auto").toLowerCase();
    if (!["auto","json","mysql"].includes(requestedMode)) throw new Error("DATA_STORE must be auto, json, or mysql");
    if (requestedMode === "json") {
      await this.json.initialize();
      this.mode="json";
      this.logger.warn("Storage mode: encrypted JSON database.");
      return;
    }
    try {
      await this.$connect();
      await execFileAsync("npx",["prisma","db","push","--schema","../../prisma/schema.prisma"],{cwd:process.cwd(),timeout:120000,maxBuffer:4*1024*1024});
      await execFileAsync("npx",["prisma","db","seed","--schema","../../prisma/schema.prisma"],{cwd:process.cwd(),timeout:120000,maxBuffer:4*1024*1024});
      await this.$queryRaw`SELECT 1`;
      this.connected=true;this.mode="mysql";
      this.logger.log("Storage mode: MySQL.");
    } catch(error:any) {
      this.connected=false;this.startupError=String(error?.message??error).slice(0,500);
      try{await this.$disconnect();}catch{}
      if(requestedMode==="mysql")throw new Error("DATA_STORE=mysql requested but initialization failed: "+this.startupError);
      await this.json.initialize();this.mode="json";
      this.logger.warn("MySQL unavailable; using encrypted JSON database. "+this.startupError);
    }
  }
  storageStatus(){return {mode:this.mode,connected:this.mode==="mysql"&&this.connected,startupError:this.startupError};}
  storageReady(){return this.mode==="json"||this.connected;}
  isJsonMode(){return this.mode==="json";}
  async databaseAvailable():Promise<boolean>{
    if(this.mode!=="mysql"||!this.connected)return false;
    try{await this.$queryRaw`SELECT 1`;return true;}
    catch(error:any){this.connected=false;this.logger.error("MySQL connection lost; restart after recovery. "+(error?.message??""));return false;}
  }
  async onModuleDestroy(){if(this.connected)await this.$disconnect();}
}
const models=new Set(["user","session","role","userRole","department","team","teamMember","memo","memoRecipient","memoForward","memoOpinion","storedFile","approvalTemplate","approvalDocument","approvalLine","approvalHistory","chatRoom","chatMember","chatMessage","calendarEvent","notification","auditLog","systemSetting","calendarParticipant","calendarReminder","backupRecord","systemErrorLog","idempotencyRecord","verificationChallenge","passwordResetToken"]);
