import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, scryptSync } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { existsSync, statSync } from "node:fs";
import { JsonPrismaStore } from "./json-prisma.store";

const execFileAsync = promisify(execFile);
export type StorageMode = "mysql" | "json";
const modelDelegates = new Set(["user","session","role","userRole","department","team","teamMember","memo","memoRecipient","memoForward","memoOpinion","storedFile","approvalTemplate","approvalDocument","approvalLine","approvalHistory","chatRoom","chatMember","chatMessage","calendarEvent","notification","auditLog","systemSetting","calendarParticipant","calendarReminder","backupRecord","systemErrorLog","idempotencyRecord","verificationChallenge","passwordResetToken"]);
const migrationOrder = ["role","department","team","user","userRole","session","teamMember","memo","memoRecipient","memoForward","memoOpinion","approvalTemplate","approvalDocument","approvalLine","approvalHistory","chatRoom","chatMember","chatMessage","storedFile","calendarEvent","calendarParticipant","calendarReminder","notification","auditLog","systemSetting","backupRecord","systemErrorLog","idempotencyRecord","verificationChallenge","passwordResetToken"];

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly json = new JsonPrismaStore();
  private connected = false;
  private mode: StorageMode = "json";
  private startupError: string | null = null;
  private readonly migrationMarker = join(process.env.STORAGE_DIR ?? "./storage","sql-primary.marker");

  constructor() {
    super();
    return new Proxy(this, {
      get: (target, property, receiver) => {
        if (typeof property === "string" && modelDelegates.has(property) && target.mode === "json") return target.json.delegate(property);
        if (property === "$transaction" && target.mode === "json") return (work:any) => target.json.transaction(work);
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
  }

  private passwordHash(value:string) {
    const salt=randomBytes(16).toString("hex");
    return salt+":"+scryptSync(value,salt,64).toString("hex");
  }
  private async seedJsonDefaults() {
    const db:any=this.json.client();
    for(const [code,name] of [["MEMBER","일반 회원"],["COMPANY_ADMIN","기업 관리자"],["DEPARTMENT_HEAD","부서장"],["TEAM_LEADER","팀장"],["SUPER_ADMIN","최고 관리자"],["SERVER_ADMIN","서버 관리자"]] as const) {
      await db.role.upsert({where:{code},create:{code,name},update:{name}});
    }
    const provision=async(username:string|undefined,password:string|undefined,displayName:string,roleCode:"SUPER_ADMIN"|"SERVER_ADMIN")=>{
      if(!username||!password)return;
      if(password.length<14)throw new Error(roleCode+" bootstrap password must be at least 14 characters.");
      const role=await db.role.findUnique({where:{code:roleCode}});
      const user=await db.user.upsert({where:{username},create:{username,displayName,passwordHash:this.passwordHash(password),status:"APPROVED"},update:{}});
      await db.userRole.upsert({where:{userId_roleId:{userId:user.id,roleId:role.id}},create:{userId:user.id,roleId:role.id},update:{}});
    };
    await provision(process.env.BOOTSTRAP_ADMIN_USERNAME,process.env.BOOTSTRAP_ADMIN_PASSWORD,process.env.BOOTSTRAP_ADMIN_NAME??"최고 관리자","SUPER_ADMIN");
    await provision(process.env.BOOTSTRAP_SERVER_ADMIN_USERNAME,process.env.BOOTSTRAP_SERVER_ADMIN_PASSWORD,"서버 관리자","SERVER_ADMIN");
    for(const name of ["일반 기안서","구매 요청서","업무 협조 요청서"])if(!(await db.approvalTemplate.findFirst({where:{name}})))await db.approvalTemplate.create({data:{name}});
  }
  private async sqlCounts(client:any=this) {
    const pairs=await Promise.all(migrationOrder.map(async model=>[model,await client[model].count()] as const));
    return Object.fromEntries(pairs) as Record<string,number>;
  }
  private hasRows(counts:Record<string,number>) { return Object.values(counts).some(x=>x>0); }
  private uniqueWhere(model:string,row:any):any {
    const compound:Record<string,string[]>={userRole:["userId","roleId"],teamMember:["teamId","userId"],chatMember:["roomId","userId"],calendarParticipant:["eventId","userId"]};
    if(model==="systemSetting")return {key:row.key};
    if(compound[model]){const fields=compound[model];return {[fields.join("_")]:Object.fromEntries(fields.map(f=>[f,row[f]]))};}
    return {id:row.id};
  }
  private comparable(value:any):any {
    if(value instanceof Date)return value.toISOString();
    if(typeof value==="bigint")return value.toString();
    if(Array.isArray(value))return value.map(x=>this.comparable(x));
    if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(k=>[k,this.comparable(value[k])]));
    return value;
  }
  private sameStoredRow(source:any,target:any):boolean {
    return Object.entries(source).every(([key,value])=>target[key]!==undefined&&JSON.stringify(this.comparable(value))===JSON.stringify(this.comparable(target[key])));
  }
  private validateStoredFiles(snapshot:any) {
    const storage=process.env.STORAGE_DIR??"./storage";
    const messages=new Map((snapshot.tables.chatMessage??[]).map((x:any)=>[String(x.id),x]));
    const opinions=new Map((snapshot.tables.memoOpinion??[]).map((x:any)=>[String(x.id),x]));
    for(const file of snapshot.tables.storedFile??[]) {
      let directory=storage;
      if(file.memoId)directory=join(storage,"memos",String(file.memoId));
      else if(file.opinionId){const opinion:any=opinions.get(String(file.opinionId));if(!opinion)throw new Error("JSON file metadata references a missing opinion: "+file.id);directory=join(storage,"memos",String(opinion.memoId));}
      else if(file.chatMessageId){const message:any=messages.get(String(file.chatMessageId));if(!message)throw new Error("JSON file metadata references a missing chat message: "+file.id);directory=join(storage,"chats",String(message.roomId));}
      const path=join(directory,String(file.storageName));
      if(!existsSync(path))throw new Error("Stored attachment is missing; JSON source was preserved: "+file.storageName);
      const actual=BigInt(statSync(path).size);if(actual!==BigInt(file.size))throw new Error("Stored attachment size mismatch; JSON source was preserved: "+file.storageName);
    }
  }
  private async migrateJsonToSql(marker:Record<string,number>|null) {
    const client:any=this;
    if(marker) {
      const current=await this.sqlCounts(client);
      if((marker.user??0)>0&&(current.user??0)===0)throw new Error("SQL primary store is unexpectedly empty; refusing to start with an empty replacement database.");
      await this.json.deleteDatabaseAfterMigration();
      return;
    }
    await this.json.initialize();
    const snapshot:any=await this.json.snapshot();
    this.validateStoredFiles(snapshot);
    const jsonCounts=await this.json.modelCounts();
    const sqlBefore=await this.sqlCounts(client);
    if(this.hasRows(jsonCounts)) {
      await client.$transaction(async(tx:any)=>{
        const expected:Record<string,number>={...sqlBefore};
        const secondary:Record<string,string[]>={user:["username","email"],role:["code"],session:["tokenHash"],storedFile:["storageName"],idempotencyRecord:["key"],passwordResetToken:["tokenHash"]};
        for(const model of migrationOrder) {
          const rows=snapshot.tables[model]??[];const missing:any[]=[];
          for(const row of rows) {
            const existing=await tx[model].findUnique({where:this.uniqueWhere(model,row)});
            if(existing) {
              if(!this.sameStoredRow(row,existing))throw new Error("JSON→SQL conflict for "+model+" primary key "+String(row.id??row.key??"composite")+"; JSON source was preserved.");
              continue;
            }
            for(const field of secondary[model]??[])if(row[field]!==null&&row[field]!==undefined) {
              const collision=await tx[model].findFirst({where:{[field]:row[field]}});
              if(collision)throw new Error("JSON→SQL unique-key conflict for "+model+"."+field+"; JSON source was preserved.");
            }
            missing.push(row);
          }
          if(missing.length){await tx[model].createMany({data:missing});expected[model]=(expected[model]??0)+missing.length;}
        }
        for(const model of migrationOrder) {
          const actual=await tx[model].count();
          if(actual!==(expected[model]??0))throw new Error("JSON→SQL verification failed for "+model+": expected "+(expected[model]??0)+", found "+actual);
        }
      });
    }
    await execFileAsync("npx",["prisma","db","seed","--schema","../../prisma/schema.prisma"],{cwd:process.cwd(),timeout:120000,maxBuffer:4*1024*1024});
    const finalCounts=await this.sqlCounts(client);
    for(const [model,count] of Object.entries(jsonCounts))if((finalCounts[model]??0)<count)throw new Error("Post-seed migration verification failed for "+model);
    await mkdir(join(process.env.STORAGE_DIR??"./storage"),{recursive:true});
    const markerTemp=this.migrationMarker+"."+randomBytes(8).toString("hex")+".tmp";
    await writeFile(markerTemp,JSON.stringify({version:1,counts:finalCounts,completedAt:new Date().toISOString()}),{mode:0o600});
    await rename(markerTemp,this.migrationMarker);
    await this.json.deleteDatabaseAfterMigration();
  }
  private async readMigrationMarker():Promise<Record<string,number>|null> {
    try {
      const parsed=JSON.parse(await readFile(this.migrationMarker,"utf8"));
      if(parsed.version!==1||!parsed.counts||typeof parsed.counts!=="object")throw new Error("Invalid SQL primary marker");
      return parsed.counts;
    } catch(e:any) { if(e?.code==="ENOENT")return null; throw e; }
  }

  async onModuleInit() {
    const requestedMode=(process.env.DATA_STORE??"auto").toLowerCase();
    if(!["auto","json","mysql"].includes(requestedMode))throw new Error("DATA_STORE must be auto, json, or mysql");
    const marker=await this.readMigrationMarker();
    if(requestedMode==="json") {
      if(marker)throw new Error("MySQL has previously become the primary data store and JSON data was migrated/deleted. Refusing to start an empty JSON database; restore MySQL or restore a verified backup.");
      await this.json.initialize();this.mode="json";await this.seedJsonDefaults();
      this.logger.warn("Storage mode: encrypted JSON database.");return;
    }
    try {
      await this.$connect();
      await execFileAsync("npx",["prisma","db","push","--schema","../../prisma/schema.prisma"],{cwd:process.cwd(),timeout:120000,maxBuffer:4*1024*1024});
      await this.migrateJsonToSql(marker);
      this.connected=true;this.mode="mysql";
      this.logger.log("Storage mode: MySQL. JSON migration and verification completed before startup.");
    } catch(error:any) {
      this.connected=false;this.startupError=String(error?.message??error).slice(0,700);
      try{await this.$disconnect();}catch{}
      if(marker)throw new Error("MySQL is the established primary store but is unavailable or failed verification. Refusing to start with empty JSON data. "+this.startupError);
      if(requestedMode==="mysql")throw new Error("DATA_STORE=mysql requested but initialization/migration failed: "+this.startupError);
      await this.json.initialize();this.mode="json";await this.seedJsonDefaults();
      this.logger.warn("MySQL unavailable or migration was blocked; using the preserved JSON database. "+this.startupError);
    }
  }
  getJsonStore(){return this.json;}
  storageStatus(){return {mode:this.mode,connected:this.mode==="mysql"&&this.connected,startupError:this.startupError?"MySQL initialization failed":null};}
  storageReady(){return this.mode==="json"||this.connected;}
  isJsonMode(){return this.mode==="json";}
  async databaseAvailable():Promise<boolean>{
    if(this.mode!=="mysql"||!this.connected)return false;
    try{await this.$queryRaw`SELECT 1`;return true;}
    catch(error:any){this.connected=false;this.logger.error("MySQL connection lost; restart after recovery. "+(error?.message??""));return false;}
  }
  async onModuleDestroy(){if(this.connected)await this.$disconnect();}
}
