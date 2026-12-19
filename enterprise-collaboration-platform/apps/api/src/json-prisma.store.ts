import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { AsyncLocalStorage } from "node:async_hooks";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

type Row = Record<string, any>;
type State = { version: number; tables: Record<string, Row[]>; sequences: Record<string, string> };
type Relation = { model: string; local: string; foreign: string; many?: boolean; through?: { model: string; local: string; foreign: string }; unique?: boolean };
const relations: Record<string, Record<string, Relation>> = {
  user: {
    roles:{model:"userRole",local:"id",foreign:"userId",many:true},
    department:{model:"department",local:"departmentId",foreign:"id"},
    team:{model:"team",local:"teamId",foreign:"id"},
    teamMemberships:{model:"teamMember",local:"id",foreign:"userId",many:true},
    sessions:{model:"session",local:"id",foreign:"userId",many:true},
    authoredMemos:{model:"memo",local:"id",foreign:"authorId",many:true},
    memoRecipients:{model:"memoRecipient",local:"id",foreign:"userId",many:true},
    memoOpinions:{model:"memoOpinion",local:"id",foreign:"authorId",many:true},
    approvalsCreated:{model:"approvalDocument",local:"id",foreign:"authorId",many:true},
    approvalHistories:{model:"approvalHistory",local:"id",foreign:"actorId",many:true},
    memoForwardsSent:{model:"memoForward",local:"id",foreign:"fromUserId",many:true},
    memoForwardsReceived:{model:"memoForward",local:"id",foreign:"toUserId",many:true},
    approvalLines:{model:"approvalLine",local:"id",foreign:"approverId",many:true},
    chatMemberships:{model:"chatMember",local:"id",foreign:"userId",many:true},
    chatMessages:{model:"chatMessage",local:"id",foreign:"senderId",many:true},
    calendarEvents:{model:"calendarEvent",local:"id",foreign:"ownerId",many:true},
    calendarInvites:{model:"calendarParticipant",local:"id",foreign:"userId",many:true},
    calendarReminders:{model:"calendarReminder",local:"id",foreign:"userId",many:true},
    notifications:{model:"notification",local:"id",foreign:"userId",many:true},
    uploadedFiles:{model:"storedFile",local:"id",foreign:"uploaderId",many:true},
    auditLogs:{model:"auditLog",local:"id",foreign:"actorUserId",many:true},
    idempotencyRecords:{model:"idempotencyRecord",local:"id",foreign:"userId",many:true},
    verificationChallenges:{model:"verificationChallenge",local:"id",foreign:"userId",many:true},
    passwordResetTokens:{model:"passwordResetToken",local:"id",foreign:"userId",many:true}
  },
  session:{user:{model:"user",local:"userId",foreign:"id"}},
  role:{users:{model:"userRole",local:"id",foreign:"roleId",many:true}},
  userRole:{user:{model:"user",local:"userId",foreign:"id"},role:{model:"role",local:"roleId",foreign:"id"}},
  department:{users:{model:"user",local:"id",foreign:"departmentId",many:true},teams:{model:"team",local:"id",foreign:"departmentId",many:true}},
  team:{department:{model:"department",local:"departmentId",foreign:"id"},users:{model:"user",local:"id",foreign:"teamId",many:true},members:{model:"teamMember",local:"id",foreign:"teamId",many:true}},
  teamMember:{team:{model:"team",local:"teamId",foreign:"id"},user:{model:"user",local:"userId",foreign:"id"}},
  memo:{author:{model:"user",local:"authorId",foreign:"id"},recipients:{model:"memoRecipient",local:"id",foreign:"memoId",many:true},forwards:{model:"memoForward",local:"id",foreign:"memoId",many:true},opinions:{model:"memoOpinion",local:"id",foreign:"memoId",many:true},files:{model:"storedFile",local:"id",foreign:"memoId",many:true}},
  memoRecipient:{memo:{model:"memo",local:"memoId",foreign:"id"},user:{model:"user",local:"userId",foreign:"id"}},
  memoForward:{memo:{model:"memo",local:"memoId",foreign:"id"},fromUser:{model:"user",local:"fromUserId",foreign:"id"},toUser:{model:"user",local:"toUserId",foreign:"id"}},
  memoOpinion:{memo:{model:"memo",local:"memoId",foreign:"id"},author:{model:"user",local:"authorId",foreign:"id"},files:{model:"storedFile",local:"id",foreign:"opinionId",many:true}},
  storedFile:{uploader:{model:"user",local:"uploaderId",foreign:"id"},memo:{model:"memo",local:"memoId",foreign:"id"},opinion:{model:"memoOpinion",local:"opinionId",foreign:"id"},chatMessage:{model:"chatMessage",local:"chatMessageId",foreign:"id"}},
  approvalTemplate:{documents:{model:"approvalDocument",local:"id",foreign:"templateId",many:true}},
  approvalDocument:{author:{model:"user",local:"authorId",foreign:"id"},template:{model:"approvalTemplate",local:"templateId",foreign:"id"},lines:{model:"approvalLine",local:"id",foreign:"documentId",many:true},histories:{model:"approvalHistory",local:"id",foreign:"documentId",many:true}},
  approvalLine:{document:{model:"approvalDocument",local:"documentId",foreign:"id"},approver:{model:"user",local:"approverId",foreign:"id"}},
  approvalHistory:{document:{model:"approvalDocument",local:"documentId",foreign:"id"},actor:{model:"user",local:"actorId",foreign:"id"}},
  chatRoom:{members:{model:"chatMember",local:"id",foreign:"roomId",many:true},messages:{model:"chatMessage",local:"id",foreign:"roomId",many:true}},
  chatMember:{room:{model:"chatRoom",local:"roomId",foreign:"id"},user:{model:"user",local:"userId",foreign:"id"}},
  chatMessage:{room:{model:"chatRoom",local:"roomId",foreign:"id"},sender:{model:"user",local:"senderId",foreign:"id"},files:{model:"storedFile",local:"id",foreign:"chatMessageId",many:true}},
  calendarEvent:{creator:{model:"user",local:"ownerId",foreign:"id"},participants:{model:"calendarParticipant",local:"id",foreign:"eventId",many:true},reminders:{model:"calendarReminder",local:"id",foreign:"eventId",many:true}},
  calendarParticipant:{event:{model:"calendarEvent",local:"eventId",foreign:"id"},user:{model:"user",local:"userId",foreign:"id"}},
  calendarReminder:{event:{model:"calendarEvent",local:"eventId",foreign:"id"},user:{model:"user",local:"userId",foreign:"id"}},
  notification:{user:{model:"user",local:"userId",foreign:"id"}},
  auditLog:{actor:{model:"user",local:"actorUserId",foreign:"id"}},
  idempotencyRecord:{user:{model:"user",local:"userId",foreign:"id"}},
  verificationChallenge:{user:{model:"user",local:"userId",foreign:"id"}},
  passwordResetToken:{user:{model:"user",local:"userId",foreign:"id"}}
};
const models = ["user","session","role","userRole","department","team","teamMember","memo","memoRecipient","memoForward","memoOpinion","storedFile","approvalTemplate","approvalDocument","approvalLine","approvalHistory","chatRoom","chatMember","chatMessage","calendarEvent","notification","auditLog","systemSetting","calendarParticipant","calendarReminder","backupRecord","systemErrorLog","idempotencyRecord","verificationChallenge","passwordResetToken"];
const composite: Record<string,string[]> = { userRole:["userId","roleId"],teamMember:["teamId","userId"],chatMember:["roomId","userId"],calendarParticipant:["eventId","userId"] };
const scalarIds: Record<string,string> = { role:"id",systemSetting:"key" };

@Injectable()
export class JsonPrismaStore {
  private readonly logger = new Logger(JsonPrismaStore.name);
  private readonly file = join(process.env.STORAGE_DIR ?? "./storage","json-database","database.enc");
  private readonly keyFile = join(process.env.STORAGE_DIR ?? "./storage","json-database","database.key");
  private readonly context = new AsyncLocalStorage<State>();
  private tail: Promise<void> = Promise.resolve();
  private keyCache: Buffer | null = null;
  private state: State = {version:1,tables:{},sequences:{}};
  private ready = false;

  async initialize() {
    const dir=join(process.env.STORAGE_DIR ?? "./storage","json-database");
    await mkdir(dir,{recursive:true,mode:0o700});
    this.keyCache=await this.loadKey();
    try {
      const raw=JSON.parse(await readFile(this.file,"utf8"));
      const decipher=createDecipheriv("aes-256-gcm",this.keyCache,Buffer.from(raw.iv,"hex"));
      decipher.setAuthTag(Buffer.from(raw.tag,"hex"));
      const plain=Buffer.concat([decipher.update(Buffer.from(raw.data,"base64")),decipher.final()]).toString("utf8");
      const parsed=JSON.parse(plain,(k,v)=>v&&typeof v==="object"&&v.__nexora_type==="bigint"?BigInt(v.value):v&&typeof v==="object"&&v.__nexora_type==="date"?new Date(v.value):v) as State;
      if(parsed.version!==1||!parsed.tables||!parsed.sequences) throw new Error("Unsupported JSON database format");
      this.state=parsed;
    } catch(e:any) {
      if(e?.code!=="ENOENT") throw new ServiceUnavailableException("JSON 데이터베이스가 손상되었거나 복호화할 수 없습니다. 원본 파일을 보존하고 복구하십시오.");
      this.state={version:1,tables:Object.fromEntries(models.map(m=>[m,[]])),sequences:{}};
      await this.persist(this.state);
    }
    for(const m of models) this.state.tables[m]??=[];
    this.ready=true;
  }
  private async loadKey() {
    const env=process.env.JSON_FALLBACK_ENCRYPTION_KEY??"";
    if(env&&!/^[a-f0-9]{64}$/i.test(env))throw new Error("JSON_FALLBACK_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.");
    if(/^[a-f0-9]{64}$/i.test(env)) return Buffer.from(env,"hex");
    try { const key=await readFile(this.keyFile); if(key.length===32)return key; throw new Error("Stored JSON database key has an invalid length."); } catch(e:any) { if(e?.code!=="ENOENT")throw e; }
    const key=randomBytes(32);
    const h=await open(this.keyFile,"wx",0o600);
    try { await h.writeFile(key); await h.sync(); } finally { await h.close(); }
    return key;
  }
  private encode(state:State) {
    const pack=(value:any):any=>value instanceof Date?{__nexora_type:"date",value:value.toISOString()}:typeof value==="bigint"?{__nexora_type:"bigint",value:value.toString()}:Array.isArray(value)?value.map(pack):value&&typeof value==="object"?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,pack(v)])):value;
    return JSON.stringify(pack(state));
  }
  private async persist(state:State) {
    if(!this.keyCache) throw new Error("JSON database key is not initialized");
    const iv=randomBytes(12), cipher=createCipheriv("aes-256-gcm",this.keyCache,iv);
    const encrypted=Buffer.concat([cipher.update(this.encode(state),"utf8"),cipher.final()]);
    const tmp=this.file+"."+randomBytes(8).toString("hex")+".tmp";
    const h=await open(tmp,"wx",0o600);
    try { await h.writeFile(JSON.stringify({iv:iv.toString("hex"),tag:cipher.getAuthTag().toString("hex"),data:encrypted.toString("base64")})); await h.sync(); } finally { await h.close(); }
    await rename(tmp,this.file);
    try { const directory=await open(dirname(this.file),"r"); try { await directory.sync(); } finally { await directory.close(); } } catch { /* Directory fsync is not supported on every filesystem. */ }
  }
  private async locked<T>(fn:()=>Promise<T>):Promise<T> {
    const previous=this.tail; let release!:()=>void; this.tail=new Promise<void>(r=>release=r); await previous;
    try{return await fn();}finally{release();}
  }
  async transaction<T>(work:(tx:any)=>Promise<T>) {
    if(this.context.getStore()) return work(this.client());
    return this.locked(async()=>{
      const draft=structuredClone(this.state);
      return this.context.run(draft,async()=>{ const result=await work(this.client()); await this.persist(draft); this.state=draft; return result; });
    });
  }
  private async mutate<T>(fn:(s:State)=>Promise<T>|T):Promise<T> {
    const active=this.context.getStore();
    if(active) return fn(active);
    return this.locked(async()=>{const draft=structuredClone(this.state);const result=await fn(draft);await this.persist(draft);this.state=draft;return result;});
  }
  private async read<T>(fn:(s:State)=>T):Promise<T> { const active=this.context.getStore(); if(active)return fn(active); return this.locked(async()=>fn(this.state)); }
  private table(s:State,m:string){if(!models.includes(m))throw new Error("Unsupported JSON model "+m);return s.tables[m]??(s.tables[m]=[]);}
  private id(s:State,m:string) {
    const n=BigInt(s.sequences[m]??"0")+1n;s.sequences[m]=n.toString();
    return m==="role"?Number(n):n;
  }
  private keyMatches(m:string,row:Row,where:Row,state:State=this.state) {
    if(!where)return false;
    const unique=scalarIds[m]??"id";
    if(where[unique]!==undefined && this.eq(row[unique],where[unique]))return true;
    for(const [k,v] of Object.entries(where)) if(k.includes("_")&&v&&typeof v==="object"&&!Array.isArray(v)){
      const fields=k.split("_"); if(fields.every(f=>v[f]!==undefined&&this.eq(row[f],v[f])))return true;
    }
    return this.matches(m,row,where,state);
  }
  private eq(a:any,b:any){if(a instanceof Date||b instanceof Date)return new Date(a).getTime()===new Date(b).getTime();if(typeof a==="bigint"||typeof b==="bigint"){try{return BigInt(a)===BigInt(b)}catch{return false}}return a===b;}
  private scalar(actual:any,condition:any):boolean {
    if(condition===null||typeof condition!=="object"||condition instanceof Date||Array.isArray(condition)) return this.eq(actual,condition);
    for(const [op,v] of Object.entries(condition)){
      if(op==="equals"&&!this.eq(actual,v))return false;
      if(op==="in"&&!((v as any[]).some(x=>this.eq(actual,x))))return false;
      if(op==="notIn"&&(v as any[]).some(x=>this.eq(actual,x)))return false;
      if(op==="not"&&this.scalar(actual,v))return false;
      if(op==="contains"&&!String(actual??"").toLocaleLowerCase().includes(String(v).toLocaleLowerCase()))return false;
      if(op==="startsWith"&&!String(actual??"").startsWith(String(v)))return false;
      if(op==="endsWith"&&!String(actual??"").endsWith(String(v)))return false;
      if(op==="gt"&&!(actual>v))return false;if(op==="gte"&&!(actual>=v))return false;
      if(op==="lt"&&!(actual<v))return false;if(op==="lte"&&!(actual<=v))return false;
    }
    return true;
  }
  private related(s:State,m:string,row:Row,name:string):Row[] {
    const rel=relations[m]?.[name];if(!rel)return [];
    const base=this.table(s,rel.model);
    return base.filter(x=>this.eq(x[rel.foreign],row[rel.local]));
  }
  private matches(m:string,row:Row,where:Row,s:State):boolean {
    if(!where)return true;
    for(const [k,v] of Object.entries(where)){
      if(k==="AND"){if(!(Array.isArray(v)?v:[v]).every(x=>this.matches(m,row,x,s)))return false;continue;}
      if(k==="OR"){if(!(Array.isArray(v)?v:[v]).some(x=>this.matches(m,row,x,s)))return false;continue;}
      if(k==="NOT"){if((Array.isArray(v)?v:[v]).some(x=>this.matches(m,row,x,s)))return false;continue;}
      if(k.includes("_")&&v&&typeof v==="object"&&!Array.isArray(v)){const fields=k.split("_");if(fields.every(f=>v[f]!==undefined)){if(!fields.every(f=>this.eq(row[f],v[f])))return false;continue;}}
      const rel=relations[m]?.[k];
      if(rel){
        const found=this.related(s,m,row,k);
        if(rel.many){
          const spec=v as any;if(spec?.some&&!found.some(x=>this.matches(rel.model,x,spec.some,s)))return false;
          if(spec?.none&&found.some(x=>this.matches(rel.model,x,spec.none,s)))return false;
          if(spec?.every&&!found.every(x=>this.matches(rel.model,x,spec.every,s)))return false;
        }else{
          const target=found[0]??null;const spec=(v as any)?.is??v;
          if((v as any)?.isNot&&target&&this.matches(rel.model,target,(v as any).isNot,s))return false;
          if(spec===null){if(target!==null)return false;}else if(!target||!this.matches(rel.model,target,spec,s))return false;
        }
        continue;
      }
      if(!this.scalar(row[k],v))return false;
    }
    return true;
  }
  private async project(s:State,m:string,row:Row,args:Row={}):Promise<Row> {
    const result:Row={};
    const select=args.select;
    for(const [k,v] of Object.entries(row)) if(!select||select[k]) result[k]=v;
    for(const key of Object.keys(relations[m]??{})){
      const spec=(args.include??select)?.[key];if(!spec)continue;
      const rel=relations[m][key], found=this.related(s,m,row,key);
      const opts=spec===true?{}:spec as Row;
      let values=found.filter(x=>this.matches(rel.model,x,opts.where,s));
      if(opts.orderBy) values=this.sort(values,opts.orderBy);
      if(opts.skip)values=values.slice(opts.skip);
      if(opts.take!==undefined)values=opts.take<0?values.slice(opts.take):values.slice(0,opts.take);
      const projected=await Promise.all(values.map(x=>this.project(s,rel.model,x,opts)));
      result[key]=rel.many?projected:(projected[0]??null);
    }
    return result;
  }
  private sort(rows:Row[],order:any):Row[] {
    const entries=Array.isArray(order)?order:[order];
    return [...rows].sort((a,b)=>{for(const o of entries)for(const [k,d] of Object.entries(o??{})){if(a[k]===b[k])continue;return (a[k]??null)>(b[k]??null)?(d==="desc"?-1:1):(d==="desc"?1:-1);}return 0;});
  }
  private applyData(row:Row,data:Row) {
    for(const [k,v] of Object.entries(data??{})){
      if(v===undefined)continue;
      if(v&&typeof v==="object"&&!Array.isArray(v)&&!(v instanceof Date)&&!(typeof v==="bigint")){
        if("increment" in v)row[k]=(row[k]??0)+v.increment;
        else if("decrement" in v)row[k]=(row[k]??0)-v.decrement;
        else if("multiply" in v)row[k]=(row[k]??0)*v.multiply;
        else if("set" in v)row[k]=v.set;
        else if("push" in v)row[k]=[...(row[k]??[]),...(Array.isArray(v.push)?v.push:[v.push])];
        else row[k]=v;
      }else row[k]=v;
    }
    if("updatedAt" in row)row.updatedAt=new Date();
  }
  private async createRow(s:State,m:string,data:Row):Promise<Row> {
    const defaults:Record<string,Row>={user:{status:"PENDING",failedLoginAttempts:0,email:null,phone:null,lockedAt:null,withdrawnAt:null,withdrawnAnonymizedAt:null,departmentId:null,teamId:null},session:{idleExpiresAt:null},memo:{departmentId:null,deletedAt:null},approvalTemplate:{description:null,active:true,schema:null},approvalDocument:{templateId:null,status:"DRAFT",submittedAt:null,completedAt:null},chatRoom:{name:null,isGroup:true},calendarEvent:{description:null,departmentId:null,teamId:null,location:null},notification:{body:null,targetType:null,targetId:null,readAt:null},auditLog:{actorUserId:null,targetType:null,targetId:null,ipAddress:null,beforeData:null,afterData:null,requestData:null,retentionClass:"GENERAL"},systemErrorLog:{stack:null,ipAddress:null},idempotencyRecord:{userId:null,state:"PROCESSING",statusCode:null,response:null},storedFile:{memoId:null,opinionId:null,chatMessageId:null},memoRecipient:{readAt:null},chatMember:{lastReadAt:null},approvalLine:{action:null,comment:null,actedAt:null},verificationChallenge:{attempts:0,consumedAt:null},passwordResetToken:{consumedAt:null}};
    const row:Row={...(defaults[m]??{}),...data};
    const keyFields=composite[m];
    if(keyFields){for(const k of keyFields)if(row[k]===undefined)throw new Error(m+" composite key missing "+k);}
    else if(row[scalarIds[m]??"id"]===undefined)row[scalarIds[m]??"id"]=this.id(s,m);
    const now=new Date();
    const createdAtModels=["user","session","department","team","memo","memoForward","memoOpinion","storedFile","approvalTemplate","approvalDocument","approvalHistory","chatRoom","chatMessage","calendarEvent","notification","auditLog","backupRecord","systemErrorLog","idempotencyRecord","verificationChallenge","passwordResetToken"];
    if(row.createdAt===undefined&&createdAtModels.includes(m))row.createdAt=now;
    if(row.updatedAt===undefined&&["user","memo","memoOpinion","approvalDocument","systemSetting","idempotencyRecord"].includes(m))row.updatedAt=now;
    if(m==="teamMember"&&row.joinedAt===undefined)row.joinedAt=now;
    if(m==="memoRecipient"&&row.deliveredAt===undefined)row.deliveredAt=now;
    if(m==="chatMember"&&row.joinedAt===undefined)row.joinedAt=now;
    if(m==="calendarParticipant"&&row.invitedAt===undefined)row.invitedAt=now;
    if(m==="calendarReminder"&&row.sentAt===undefined)row.sentAt=now;
    const rels=relations[m]??{};
    for(const [name,rel] of Object.entries(rels)){
      const nested=row[name];delete row[name];if(!nested)continue;
      if(nested.create){
        const items=Array.isArray(nested.create)?nested.create:[nested.create];
        for(const item of items){const child={...item,[rel.foreign]:row[rel.local]};await this.createRow(s,rel.model,child);}
      }
      if(nested.connect){
        const items=Array.isArray(nested.connect)?nested.connect:[nested.connect];
        for(const item of items){const target=this.table(s,rel.model).find(x=>this.keyMatches(rel.model,x,item,s));if(!target)throw new Error("Related record not found: "+rel.model);row[rel.local]=target[rel.foreign];}
      }
    }
    const uniqueFields:Record<string,string[]>={user:["username","email"],role:["code"],session:["tokenHash"],storedFile:["storageName"],idempotencyRecord:["key"],passwordResetToken:["tokenHash"]};
    const compoundUnique:Record<string,string[]>={userRole:["userId","roleId"],teamMember:["teamId","userId"],chatMember:["roomId","userId"],calendarParticipant:["eventId","userId"],memoRecipient:["memoId","userId"],approvalLine:["documentId","sequence"],calendarReminder:["eventId","userId"]};
    const conflict=(field:string)=>{const error:any=new Error(m+" unique constraint failed: "+field);error.code="P2002";throw error;};
    for(const field of uniqueFields[m]??[])if(row[field]!==null&&row[field]!==undefined&&this.table(s,m).some(x=>this.eq(x[field],row[field])))conflict(field);
    const compound=compoundUnique[m];if(compound&&this.table(s,m).some(x=>compound.every(f=>this.eq(x[f],row[f]))))conflict(compound.join("_"));
    const table=this.table(s,m);table.push(row);return row;
  }
  delegate(m:string) {
    const methods=["findMany","findFirst","findUnique","create","createMany","update","updateMany","upsert","delete","deleteMany","count","aggregate"];
    return new Proxy({}, {get:(_t,method:string)=>{
      if(!methods.includes(method))return undefined;
      return async(args:Row={})=>this.mutateOrRead(method,m,args);
    }});
  }
  private removeWhere(s:State,model:string,predicate:(row:Row)=>boolean) {
    const rows=this.table(s,model).filter(predicate);
    for(const row of rows)this.deleteRow(s,model,row);
  }
  private deleteRow(s:State,model:string,row:Row) {
    const id=row.id;
    const restrict=(condition:boolean)=>{if(condition){const error:any=new Error("Foreign key constraint failed while deleting "+model);error.code="P2003";throw error;}};
    if(model==="user") {
      restrict(this.table(s,"memo").some(x=>this.eq(x.authorId,id))||this.table(s,"memoOpinion").some(x=>this.eq(x.authorId,id))||this.table(s,"approvalDocument").some(x=>this.eq(x.authorId,id))||this.table(s,"approvalLine").some(x=>this.eq(x.approverId,id))||this.table(s,"approvalHistory").some(x=>this.eq(x.actorId,id))||this.table(s,"memoForward").some(x=>this.eq(x.fromUserId,id)||this.eq(x.toUserId,id))||this.table(s,"chatMessage").some(x=>this.eq(x.senderId,id))||this.table(s,"calendarEvent").some(x=>this.eq(x.ownerId,id))||this.table(s,"storedFile").some(x=>this.eq(x.uploaderId,id)));
      for(const m of ["session","userRole","teamMember","memoRecipient","chatMember","calendarParticipant","calendarReminder","notification","verificationChallenge","passwordResetToken"])this.removeWhere(s,m,x=>this.eq(x.userId,id));
      for(const x of this.table(s,"auditLog"))if(this.eq(x.actorUserId,id))x.actorUserId=null;
      for(const x of this.table(s,"idempotencyRecord"))if(this.eq(x.userId,id))x.userId=null;
    }
    if(model==="role")restrict(this.table(s,"userRole").some(x=>this.eq(x.roleId,id)));
    if(model==="department") {
      for(const team of [...this.table(s,"team").filter(x=>this.eq(x.departmentId,id))])this.deleteRow(s,"team",team);
      for(const user of this.table(s,"user"))if(this.eq(user.departmentId,id))user.departmentId=null;
    }
    if(model==="team") {
      this.removeWhere(s,"teamMember",x=>this.eq(x.teamId,id));
      for(const user of this.table(s,"user"))if(this.eq(user.teamId,id))user.teamId=null;
    }
    if(model==="memo") {
      this.removeWhere(s,"memoRecipient",x=>this.eq(x.memoId,id));
      this.removeWhere(s,"memoForward",x=>this.eq(x.memoId,id));
      for(const opinion of [...this.table(s,"memoOpinion").filter(x=>this.eq(x.memoId,id))])this.deleteRow(s,"memoOpinion",opinion);
      this.removeWhere(s,"storedFile",x=>this.eq(x.memoId,id));
    }
    if(model==="memoOpinion")this.removeWhere(s,"storedFile",x=>this.eq(x.opinionId,id));
    if(model==="approvalTemplate")for(const doc of this.table(s,"approvalDocument"))if(this.eq(doc.templateId,id))doc.templateId=null;
    if(model==="approvalDocument") {
      this.removeWhere(s,"approvalLine",x=>this.eq(x.documentId,id));
      this.removeWhere(s,"approvalHistory",x=>this.eq(x.documentId,id));
    }
    if(model==="chatRoom") {
      this.removeWhere(s,"chatMember",x=>this.eq(x.roomId,id));
      for(const message of [...this.table(s,"chatMessage").filter(x=>this.eq(x.roomId,id))])this.deleteRow(s,"chatMessage",message);
    }
    if(model==="chatMessage")this.removeWhere(s,"storedFile",x=>this.eq(x.chatMessageId,id));
    if(model==="calendarEvent") {
      this.removeWhere(s,"calendarParticipant",x=>this.eq(x.eventId,id));
      this.removeWhere(s,"calendarReminder",x=>this.eq(x.eventId,id));
    }
    const table=this.table(s,model),index=table.indexOf(row);
    if(index>=0)table.splice(index,1);
  }
  private async mutateOrRead(method:string,m:string,args:Row):Promise<any> {
    const run=async(s:State)=>{
      const table=this.table(s,m),where=args.where??{};
      if(method==="findMany"||method==="findFirst"||method==="findUnique"){
        let rows=table.filter(r=>this.matches(m,r,where,s));
        if(args.orderBy)rows=this.sort(rows,args.orderBy);
        if(args.skip)rows=rows.slice(args.skip);
        if(args.take!==undefined)rows=args.take<0?rows.slice(args.take):rows.slice(0,args.take);
        if(method!=="findMany")rows=rows.slice(0,1);
        const out=await Promise.all(rows.map(r=>this.project(s,m,r,args)));
        return method==="findMany"?out:(out[0]??null);
      }
      if(method==="count")return table.filter(r=>this.matches(m,r,where,s)).length;
      if(method==="aggregate"){
        const rows=table.filter(r=>this.matches(m,r,where,s)),out:Row={};
        for(const op of ["_count","_sum","_avg","_min","_max"])if(args[op]){out[op]={};for(const field of Object.keys(args[op])){const vals=rows.map(r=>r[field]).filter(v=>v!==null&&v!==undefined);if(op==="_count")out[op][field]=field==="_all"?rows.length:vals.length;else if(op==="_sum")out[op][field]=vals.reduce((a,b)=>a+Number(b),0);else if(op==="_avg")out[op][field]=vals.length?vals.reduce((a,b)=>a+Number(b),0)/vals.length:null;else out[op][field]=vals.length?(op==="_min"?vals.reduce((a,b)=>a<b?a:b):vals.reduce((a,b)=>a>b?a:b)):null;}}
        return out;
      }
      if(method==="create"){
        const row=await this.createRow(s,m,args.data??{});
        return this.project(s,m,row,args);
      }
      if(method==="createMany"){
        const rows=Array.isArray(args.data)?args.data:[args.data];let count=0;
        for(const d of rows){try{await this.createRow(s,m,d);count++;}catch(e){if(!args.skipDuplicates)throw e;}}
        return {count};
      }
      if(method==="upsert"){
        const old=table.find(r=>this.keyMatches(m,r,where,s));
        if(old){this.applyData(old,args.update??{});return this.project(s,m,old,args);}
        const row=await this.createRow(s,m,args.create??{});return this.project(s,m,row,args);
      }
      if(method==="update"||method==="delete"){
        const row=table.find(r=>this.keyMatches(m,r,where));if(!row)throw new Error(m+" record not found");
        if(method==="update"){this.applyData(row,args.data??{});return this.project(s,m,row,args);}
        this.deleteRow(s,m,row);return row;
      }
      if(method==="updateMany"||method==="deleteMany"){
        const rows=table.filter(r=>this.matches(m,r,where,s));
        for(const row of rows){if(method==="updateMany")this.applyData(row,args.data??{});else this.deleteRow(s,m,row);}
        return {count:rows.length};
      }
      return null;
    };
    const readOnly=["findMany","findFirst","findUnique","count","aggregate"].includes(method);
    if(readOnly)return this.read(run);
    return this.mutate(run);
  }
  client() {
    const self=this;
    return new Proxy({}, {get:(_t,p:string)=>p==="$transaction"?(fn:any)=>self.transaction(fn):self.delegate(p)});
  }
  get isReady(){return this.ready;}
  async reload(){await this.locked(async()=>{this.ready=false;this.keyCache=null;await this.initialize();});}
  async snapshot(){return this.read(s=>structuredClone(s));}
  async modelCounts(){return this.read(s=>Object.fromEntries(models.map(m=>[m,this.table(s,m).length])));}
  async deleteDatabaseAfterMigration(){
    const fs=await import("node:fs/promises");
    await fs.unlink(this.file).catch((e:any)=>{if(e?.code!=="ENOENT")throw e;});
    await fs.unlink(this.keyFile).catch((e:any)=>{if(e?.code!=="ENOENT")throw e;});
    this.state={version:1,tables:Object.fromEntries(models.map(m=>[m,[]])),sequences:{}};this.keyCache=null;this.ready=false;
  }
}
