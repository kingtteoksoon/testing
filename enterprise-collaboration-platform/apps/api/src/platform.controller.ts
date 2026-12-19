import {
  BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, ServiceUnavailableException, HttpException,
  Param, Post, Put, Delete, Req, Res, UnauthorizedException, UseInterceptors,
  UploadedFile
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request, Response } from "express";
import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from "crypto";
import * as nodemailer from "nodemailer";
import { mkdirSync, writeFileSync, existsSync, readdirSync, statSync } from "fs";
import { cpus, freemem, totalmem, uptime } from "os";
import { join, basename, extname } from "path";
import { PrismaService } from "./prisma.service";
import { BackupService } from "./backup.service";
import { JsonFallbackStore } from "./json-fallback.store";

type Actor = { id: bigint; username: string; displayName: string; email: string | null; phone: string | null; status: string; roles: string[]; departmentId: bigint | null; teamId: bigint | null };
@Controller("api")
export class PlatformController {
  constructor(private readonly db: PrismaService, private readonly backups: BackupService, private readonly fallback: JsonFallbackStore) {}
  private hash(v: string) { return createHash("sha256").update(v).digest("hex"); }
  private sanitizeAudit(value: any): any {
    const blocked = new Set(["password", "passwordhash", "token", "secret", "authorization", "code", "otp", "resettoken", "idempotencykey", "email", "phone", "currentpassword", "newpassword", "content", "message", "description", "text", "body", "title", "username", "displayname", "comment", "file", "filename", "originalname"]);
    if (Array.isArray(value)) return value.map(item => this.sanitizeAudit(item));
    if (value && typeof value === "object") {
      const safe: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) if (!blocked.has(key.toLowerCase())) safe[key] = this.sanitizeAudit(item);
      return safe;
    }
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "string") return value.slice(0, 500);
    return value;
  }
  private otpHash(userId: bigint, code: string) {
    const pepper = process.env.OTP_PEPPER ?? "";
    if (pepper.length < 32) throw new ServiceUnavailableException("OTP_PEPPER 보안 키가 설정되지 않았습니다.");
    return createHmac("sha256", pepper).update(`${userId}:${code}`).digest("hex");
  }
  private directorySize(path: string): number {
    if (!existsSync(path)) return 0;
    try { return readdirSync(path, { withFileTypes: true }).reduce((total, entry) => {
      const full = join(path, entry.name);
      return total + (entry.isDirectory() ? this.directorySize(full) : statSync(full).size);
    }, 0); } catch { return 0; }
  }
  private password(v: string, salt = randomBytes(16).toString("hex")) {
    return salt + ":" + scryptSync(v, salt, 64).toString("hex");
  }
  private verifyPassword(v: string, stored: string) {
    const [salt, key] = stored.split(":");
    if (!salt || !key) return false;
    const actual = scryptSync(v, salt, 64);
    const expected = Buffer.from(key, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
  private cookie(req: Request) {
    const raw = req.headers.cookie ?? "";
    const found = raw.split(";").map(x => x.trim()).find(x => x.startsWith("ecp_session="));
    return found?.slice("ecp_session=".length);
  }
  private async actor(req: Request): Promise<Actor> {
    const token = this.cookie(req);
    if (!token) throw new UnauthorizedException("로그인이 필요합니다.");
    const available = await this.db.databaseAvailable();
    if (!available && !this.db.isJsonMode()) {
      const cached = await this.fallback.getSession(token);
      const now = Date.now();
      if (!cached || Date.parse(cached.expiresAt) <= now || Date.parse(cached.idleExpiresAt) <= now || cached.actor.status !== "APPROVED") {
        throw new UnauthorizedException("세션이 만료되었거나 오프라인 인증 정보가 없습니다.");
      }
      const path = req.path ?? "";
      if (path !== "/api/auth/me" && path !== "/api/offline/outbox") {
        throw new ServiceUnavailableException("DB 연결이 복구될 때까지 이 작업은 읽기 전용입니다.");
      }
      const x = cached.actor;
      return { id: BigInt(x.id), username: x.username, displayName: x.displayName, email: x.email, phone: x.phone, status: x.status, roles: x.roles, departmentId: x.departmentId ? BigInt(x.departmentId) : null, teamId: x.teamId ? BigInt(x.teamId) : null };
    }
    const session = await this.db.session.findUnique({ where: { tokenHash: this.hash(token) }, include: { user: { include: { roles: { include: { role: true } } } } } });
    const now = new Date();
    if (!session || session.expiresAt <= now || (session.idleExpiresAt && session.idleExpiresAt <= now) || session.user.status !== "APPROVED" || session.user.lockedAt) {
      throw new UnauthorizedException("세션이 만료되었거나 승인되지 않은 계정입니다.");
    }
    const u = session.user;
    const roles = u.roles.map(x => x.role.code);
    const isServerOnly = roles.includes("SERVER_ADMIN") && !roles.some(r => ["SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER", "MEMBER"].includes(r));
    const path = req.path ?? "";
    if (isServerOnly && !path.startsWith("/api/admin") && !path.startsWith("/api/auth")) throw new ForbiddenException("서버 관리자 계정은 기업 업무 데이터에 접근할 수 없습니다.");
    const idleMinutes = isServerOnly ? 15 : 30;
    const idleExpiresAt = new Date(Math.min(session.expiresAt.getTime(), now.getTime() + idleMinutes * 60_000));
    await this.db.session.update({ where: { id: session.id }, data: { lastActivityAt: now, idleExpiresAt } });
    const actor = { id: u.id, username: u.username, displayName: u.displayName, email: u.email, phone: u.phone, status: u.status, roles, departmentId: u.departmentId, teamId: u.teamId };
    await this.fallback.cacheSession(token, { actor: { ...actor, id: String(actor.id), departmentId: actor.departmentId ? String(actor.departmentId) : null, teamId: actor.teamId ? String(actor.teamId) : null }, token, expiresAt: session.expiresAt.toISOString(), idleExpiresAt: idleExpiresAt.toISOString() }).catch(() => undefined);
    return actor;
  }
  private has(a: Actor, ...roles: string[]) { return a.roles.some(r => roles.includes(r)); }
  private async hasAuthoredContent(userId: bigint) {
    const counts = await Promise.all([
      this.db.memo.count({ where: { authorId: userId } }),
      this.db.memoOpinion.count({ where: { authorId: userId } }),
      this.db.approvalDocument.count({ where: { authorId: userId } }),
      this.db.approvalHistory.count({ where: { actorId: userId } }),
      this.db.approvalLine.count({ where: { approverId: userId } }),
      this.db.chatMessage.count({ where: { senderId: userId } }),
      this.db.calendarEvent.count({ where: { ownerId: userId } }),
      this.db.calendarParticipant.count({ where: { userId } }),
      this.db.memoForward.count({ where: { OR: [{ fromUserId: userId }, { toUserId: userId }] } })
    ]);
    return counts.some(count => count > 0);
  }
  private async assertApprovedUsers(ids: bigint[]) {
    const unique = Array.from(new Set<bigint>(ids));
    if (!unique.length) return;
    const count = await this.db.user.count({ where: { id: { in: unique }, status: "APPROVED", roles: { none: { role: { code: "SERVER_ADMIN" } } } } });
    if (count !== unique.length) throw new BadRequestException("승인된 일반 업무 계정만 수신자 또는 참여자로 지정할 수 있습니다.");
  }
  private allow(a: Actor, ...roles: string[]) { if (!this.has(a, ...roles)) throw new ForbiddenException("권한이 없습니다."); }
  private async audit(req: Request, a: Actor | null, action: string, targetType?: string, targetId?: string, before?: unknown, after?: unknown) {
    await this.db.auditLog.create({ data: {
      actorUserId: a?.id, action, targetType, targetId, ipAddress: req.ip,
      beforeData: this.sanitizeAudit(before) as any, afterData: this.sanitizeAudit(after) as any,
      retentionClass: /READ|VIEW|DOWNLOAD|SEARCH/.test(action) ? "PERSONAL_DATA_ACCESS" : "GENERAL",
      requestData: { method: req.method, path: req.path }
    }});
  }
  private async notify(userId: bigint, type: any, title: string, body?: string, targetType?: string, targetId?: string) {
    await this.db.notification.create({ data: { userId, type, title, body, targetType, targetId } });
  }
  private async memoAccess(id: bigint, a: Actor) {
    const memo = await this.db.memo.findFirst({ where: { id, deletedAt: null }, include: { author: { select: { id: true, displayName: true, username: true } }, recipients: { include: { user: { select: { id: true, displayName: true, username: true } } } }, opinions: { include: { author: { select: { id: true, displayName: true } }, files: true }, orderBy: { createdAt: "asc" } }, forwards: { include: { fromUser: { select: { id: true, displayName: true } }, toUser: { select: { id: true, displayName: true } } } }, files: true } });
    if (!memo) throw new NotFoundException("메모를 찾을 수 없습니다.");
    const access = memo.authorId === a.id || memo.recipients.some(x => x.userId === a.id) ||
      (memo.departmentId !== null && memo.departmentId === a.departmentId);
    if (!access && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException("메모 접근 권한이 없습니다.");
    if (memo.authorId !== a.id && memo.recipients.some(x => x.userId === a.id && !x.readAt)) {
      await this.db.memoRecipient.updateMany({ where: { memoId: id, userId: a.id, readAt: null }, data: { readAt: new Date() } });
      await this.audit({ ...({} as Request), ip: "" } as Request, a, "MEMO_READ", "memo", String(id));
    }
    return memo;
  }

  @Get("health") async health() { const connected = await this.db.databaseAvailable(); const database = connected ? "mysql" : this.db.isJsonMode() ? "json" : "disconnected"; const serverOutbox = await this.fallback.stats().catch(() => ({ enabled: false, pending: 0, conflicts: 0 })); return { status: "ok", service: "nexora-api", database, offlineMode: database === "json", storage: this.db.storageStatus(), serverOutbox, time: new Date().toISOString() }; }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post("auth/register") async register(@Body() b: any, @Req() req: Request) {
    if (!b.username || !b.password || !b.displayName || String(b.username).length > 80 || String(b.displayName).length > 100 || String(b.password).length < 12 || String(b.password).length > 256 || (b.email && String(b.email).length > 190) || (b.phone && String(b.phone).length > 40)) throw new BadRequestException("아이디, 이름, 연락처 형식과 12~256자 비밀번호를 확인하십시오.");
    const exists = await this.db.user.findFirst({ where: { OR: [{ username: String(b.username) }, ...(b.email ? [{ email: String(b.email) }] : []), ...(b.phone ? [{ phone: String(b.phone) }] : [])] } });
    if (exists) throw new BadRequestException("이미 사용 중인 아이디 또는 연락처입니다.");
    const u = await this.db.user.create({ data: { username: String(b.username), passwordHash: this.password(String(b.password)), displayName: String(b.displayName), email: b.email || null, phone: b.phone || null, status: "PENDING" } });
    const role = await this.db.role.upsert({ where: { code: "MEMBER" }, create: { code: "MEMBER", name: "일반 회원" }, update: {} });
    await this.db.userRole.create({ data: { userId: u.id, roleId: role.id } });
    await this.db.auditLog.create({ data: { actorUserId: u.id, action: "USER_REGISTER", targetType: "user", targetId: String(u.id), ipAddress: req.ip, afterData: { status: u.status } } });
    return { id: u.id, status: u.status, message: "가입 신청이 완료되었습니다. 관리자 승인 후 이용할 수 있습니다." };
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post("auth/login") async login(@Body() b: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const u = await this.db.user.findUnique({ where: { username: String(b.username ?? "") }, include: { roles: { include: { role: true } } } });
    if (!u) throw new UnauthorizedException("아이디 또는 비밀번호가 올바르지 않습니다.");
    if (String(b.password ?? "").length > 256) throw new UnauthorizedException("아이디 또는 비밀번호가 올바르지 않습니다.");
    if (u.status !== "APPROVED") throw new ForbiddenException("계정이 승인되지 않았거나 이용할 수 없는 상태입니다.");
    if (u.lockedAt) throw new HttpException("로그인 시도 초과로 계정이 잠겼습니다. 등록된 이메일 또는 휴대전화 본인인증 후 비밀번호를 재설정하십시오.", 423);
    if (!this.verifyPassword(String(b.password ?? ""), u.passwordHash)) {
      const failed = await this.db.user.update({ where: { id: u.id }, data: { failedLoginAttempts: { increment: 1 } }, select: { failedLoginAttempts: true } });
      if (failed.failedLoginAttempts >= 5) {
        await this.db.user.update({ where: { id: u.id }, data: { lockedAt: new Date() } });
        await this.db.session.deleteMany({ where: { userId: u.id } });
        await this.fallback.removeUserSessions(String(u.id)).catch(() => undefined);
        throw new HttpException("로그인 실패 5회로 계정이 잠겼습니다. 등록된 연락처 본인인증 후 비밀번호를 재설정하십시오.", 423);
      }
      throw new UnauthorizedException("아이디 또는 비밀번호가 올바르지 않습니다.");
    }
    const now = new Date();
    const roles = u.roles.map(x => x.role.code);
    const isAdmin = roles.includes("SERVER_ADMIN") && !roles.some(r => ["SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER", "MEMBER"].includes(r));
    const expiresAt = new Date(now.getTime() + 12 * 60 * 60 * 1000);
    const idleExpiresAt = new Date(now.getTime() + (isAdmin ? 15 : 30) * 60 * 1000);
    const token = randomBytes(32).toString("hex");
    await this.db.user.update({ where: { id: u.id }, data: { failedLoginAttempts: 0 } });
    await this.db.session.create({ data: { tokenHash: this.hash(token), userId: u.id, expiresAt, idleExpiresAt, lastActivityAt: now } });
    const actor = { id: u.id, username: u.username, displayName: u.displayName, email: u.email, phone: u.phone, status: u.status, roles, departmentId: u.departmentId, teamId: u.teamId };
    await this.fallback.cacheSession(token, { actor: { ...actor, id: String(actor.id), departmentId: actor.departmentId ? String(actor.departmentId) : null, teamId: actor.teamId ? String(actor.teamId) : null }, token, expiresAt: expiresAt.toISOString(), idleExpiresAt: idleExpiresAt.toISOString() }).catch(() => undefined);
    res.setHeader("Set-Cookie", `ecp_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
    await this.audit(req, actor, "LOGIN", "user", String(u.id));
    return { id: u.id, username: u.username, displayName: u.displayName, roles };
  }

  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post("auth/recovery/request") async requestRecovery(@Body() b: any) {
    const channel = String(b.channel ?? "").toUpperCase();
    if (!["EMAIL", "PHONE"].includes(channel) || !b.username || String(b.username).length > 80) throw new BadRequestException("아이디와 인증 수단을 입력하십시오.");
    if (String(process.env.OTP_PEPPER ?? "").length < 32) throw new ServiceUnavailableException("OTP_PEPPER 보안 키가 설정되지 않았습니다.");
    if (channel === "EMAIL" && (!process.env.SMTP_HOST || !(process.env.SMTP_FROM || process.env.SMTP_USER))) throw new ServiceUnavailableException("이메일 발송 서버가 설정되지 않았습니다.");
    if (channel === "PHONE" && (!process.env.SMS_PROVIDER_URL || !process.env.SMS_API_TOKEN || !process.env.SMS_SENDER)) throw new ServiceUnavailableException("문자 발송 서비스가 설정되지 않았습니다.");
    const generic = (challengeId = randomBytes(6).readUIntBE(0, 6).toString()) => ({ ok: true, challengeId, message: "계정이 존재하고 등록된 연락처가 확인되면 인증번호를 발송합니다." });
    const user = await this.db.user.findUnique({ where: { username: String(b.username) } });
    const target = channel === "EMAIL" ? user?.email : user?.phone;
    if (!user || user.status !== "APPROVED" || !target) return generic();
    const recent = await this.db.verificationChallenge.findFirst({ where: { userId: user.id, channel, consumedAt: null, expiresAt: { gt: new Date() }, createdAt: { gt: new Date(Date.now() - 60_000) } }, orderBy: { createdAt: "desc" } });
    if (recent) return generic(String(recent.id));
    await this.db.verificationChallenge.deleteMany({ where: { userId: user.id, consumedAt: null } });
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const challenge = await this.db.verificationChallenge.create({ data: { userId: user.id, channel, codeHash: this.otpHash(user.id, code), expiresAt: new Date(Date.now() + 10 * 60_000) } });
    try {
      if (channel === "EMAIL") {
        const transport = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: Number(process.env.SMTP_PORT ?? 587),
          secure: process.env.SMTP_SECURE === "true",
          auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined
        });
        await transport.sendMail({ from: process.env.SMTP_FROM ?? process.env.SMTP_USER, to: target, subject: "[NEXORA] 비밀번호 재설정 인증번호", text: `인증번호는 ${code}입니다. 10분 이내에 입력하십시오.` });
      } else {
        const response = await fetch(process.env.SMS_PROVIDER_URL!, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.SMS_API_TOKEN}` },
          body: JSON.stringify({ to: target, from: process.env.SMS_SENDER, message: `[NEXORA] 비밀번호 재설정 인증번호: ${code} (10분 이내 입력)` }),
          signal: AbortSignal.timeout(10_000)
        });
        if (!response.ok) throw new Error(`SMS provider returned ${response.status}`);
      }
    } catch {
      await this.db.verificationChallenge.delete({ where: { id: challenge.id } });
      return generic();
    }
    return generic(String(challenge.id));
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post("auth/recovery/verify") async verifyRecovery(@Body() b: any) {
    if (String(process.env.OTP_PEPPER ?? "").length < 32) throw new ServiceUnavailableException("OTP_PEPPER 보안 키가 설정되지 않았습니다.");
    if (!/^\d{1,19}$/.test(String(b.challengeId ?? "")) || !/^\d{6}$/.test(String(b.code ?? ""))) throw new BadRequestException("인증번호를 확인하십시오.");
    const challengeId = BigInt(b.challengeId);
    if (challengeId > 9223372036854775807n) throw new BadRequestException("인증번호를 확인하십시오.");
    const challenge = await this.db.verificationChallenge.findUnique({ where: { id: challengeId } });
    if (!challenge || challenge.consumedAt || challenge.expiresAt <= new Date() || challenge.attempts >= 5) throw new BadRequestException("인증번호가 만료되었거나 사용할 수 없습니다.");
    const expected = Buffer.from(challenge.codeHash, "hex");
    const actual = Buffer.from(this.otpHash(challenge.userId, String(b.code)), "hex");
    if (!timingSafeEqual(expected, actual)) {
      const attempts = await this.db.verificationChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
      if (attempts.attempts >= 5) await this.db.verificationChallenge.update({ where: { id: challenge.id }, data: { consumedAt: new Date() } });
      throw new BadRequestException("인증번호가 올바르지 않습니다.");
    }
    const token = randomBytes(32).toString("hex");
    await this.db.$transaction(async tx => {
      const consumed = await tx.verificationChallenge.updateMany({ where: { id: challenge.id, consumedAt: null, attempts: { lt: 5 } }, data: { consumedAt: new Date() } });
      if (consumed.count !== 1) throw new BadRequestException("인증번호가 이미 사용되었습니다.");
      await tx.passwordResetToken.create({ data: { userId: challenge.userId, tokenHash: this.hash(token), expiresAt: new Date(Date.now() + 15 * 60_000) } });
    });
    return { ok: true, resetToken: token, expiresInSeconds: 900 };
  }

  @Post("auth/recovery/reset") async resetPassword(@Body() b: any, @Req() req: Request) {
    if (!/^[a-f0-9]{64}$/i.test(String(b.resetToken ?? "")) || String(b.password ?? "").length < 12 || String(b.password).length > 256) throw new BadRequestException("재설정 토큰과 12~256자 새 비밀번호가 필요합니다.");
    const tokenHash = this.hash(String(b.resetToken));
    const reset = await this.db.passwordResetToken.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!reset || reset.consumedAt || reset.expiresAt <= new Date() || reset.user.status !== "APPROVED") throw new BadRequestException("재설정 토큰이 만료되었거나 사용할 수 없습니다.");
    await this.db.$transaction(async tx => {
      const used = await tx.passwordResetToken.updateMany({ where: { id: reset.id, consumedAt: null }, data: { consumedAt: new Date() } });
      if (used.count !== 1) throw new BadRequestException("재설정 토큰이 이미 사용되었습니다.");
      await tx.user.update({ where: { id: reset.userId }, data: { passwordHash: this.password(String(b.password)), failedLoginAttempts: 0, lockedAt: null } });
      await tx.session.deleteMany({ where: { userId: reset.userId } });
    });
    await this.fallback.removeUserSessions(String(reset.userId)).catch(() => undefined);
    await this.db.auditLog.create({ data: { action: "PASSWORD_RESET", targetType: "account", targetId: String(reset.userId), ipAddress: req.ip } });
    return { ok: true, message: "비밀번호가 변경되었습니다. 새 비밀번호로 로그인하십시오." };
  }

  private async withdrawAccount(userId: bigint) {
    const user = await this.db.user.findUnique({ where: { id: userId }, include: { roles: { include: { role: true } } } });
    if (!user) throw new NotFoundException("회원을 찾을 수 없습니다.");
    if (user.roles.some(x => x.role.code === "SERVER_ADMIN")) throw new ForbiddenException("서버 관리자 계정은 이 절차로 탈퇴할 수 없습니다.");
    await this.db.$transaction(async tx => {
      await tx.session.deleteMany({ where: { userId } });
      await tx.verificationChallenge.deleteMany({ where: { userId } });
      await tx.passwordResetToken.deleteMany({ where: { userId } });
      await tx.user.update({ where: { id: userId }, data: {
        status: "WITHDRAWN", withdrawnAt: new Date(), passwordHash: this.password(randomBytes(48).toString("hex")),
        failedLoginAttempts: 0, lockedAt: null
      }});
    });
    await this.fallback.removeUserSessions(String(userId)).catch(() => undefined);
  }

  @Delete("auth/account") async withdrawMyAccount(@Body() b: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const a = await this.actor(req);
    const user = await this.db.user.findUnique({ where: { id: a.id } });
    if (!user || String(b.password ?? "").length > 256 || !this.verifyPassword(String(b.password ?? ""), user.passwordHash)) throw new UnauthorizedException("현재 비밀번호가 올바르지 않습니다.");
    await this.withdrawAccount(a.id);
    await this.db.auditLog.create({ data: { actorUserId: a.id, action: "ACCOUNT_WITHDRAW", targetType: "user", targetId: String(a.id), ipAddress: req.ip } });
    res.setHeader("Set-Cookie", "ecp_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return { ok: true, message: "탈퇴 처리되었습니다. 작성한 업무 기록은 기존 작성자 표시를 유지합니다." };
  }

  @Post("offline/outbox") async enqueueOffline(@Body() b: any, @Req() req: Request) {
    const token = this.cookie(req);
    if (!token) throw new UnauthorizedException("오프라인 작업을 보관할 로그인 세션이 없습니다.");
    const cached = await this.fallback.getSession(token);
    const now = Date.now();
    if (!cached || Date.parse(cached.expiresAt) <= now || Date.parse(cached.idleExpiresAt) <= now || cached.actor.status !== "APPROVED") {
      throw new UnauthorizedException("오프라인 세션이 만료되었습니다. 온라인 상태에서 다시 로그인하십시오.");
    }
    const method = String(b.method ?? "").toUpperCase();
    const path = String(b.path ?? "");
    const allowed = method === "POST" && (path === "/api/memos" || path === "/api/calendar");
    if (!allowed) throw new ForbiddenException("현재 JSON 오프라인 모드에서는 메모·일정 생성만 보관할 수 있습니다.");
    if (!b.body || typeof b.body !== "object" || Array.isArray(b.body) || JSON.stringify(b.body).length > 256_000) {
      throw new BadRequestException("오프라인 요청 본문이 올바르지 않거나 너무 큽니다.");
    }
    if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(String(b.idempotencyKey ?? ""))) throw new BadRequestException("동기화 키가 올바르지 않습니다.");
    const saved = await this.fallback.enqueue({
      idempotencyKey: String(b.idempotencyKey),
      userId: cached.actor.id,
      token: cached.token,
      path,
      method: "POST",
      body: b.body
    });
    return { ok: true, queued: true, storage: "server-json", ...saved };
  }

  @Post("auth/logout") async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = this.cookie(req);
    if (token) {
      try {
        if (await this.db.databaseAvailable()) {
          const s = await this.db.session.findUnique({ where: { tokenHash: this.hash(token) } });
          if (s) { await this.db.session.delete({ where: { id: s.id } }); await this.db.auditLog.create({ data: { actorUserId: s.userId, action: "LOGOUT", targetType: "user", targetId: String(s.userId), ipAddress: req.ip } }); }
        }
      } finally { await this.fallback.removeSession(token).catch(() => undefined); }
    }
    res.setHeader("Set-Cookie", "ecp_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return { ok: true };
  }
  @Get("auth/me") async me(@Req() req: Request) {
    const a = await this.actor(req);
    let unreadNotifications: number | null = null;
    if (this.db.storageReady()) unreadNotifications = await this.db.notification.count({ where: { userId: a.id, readAt: null } }).catch(() => null);
    return { ...a, unreadNotifications };
  }

  @Get("users") async users(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER");
    const where: any = { roles: { none: { role: { code: "SERVER_ADMIN" } } } };
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) where.departmentId = a.departmentId;
    if (this.has(a, "TEAM_LEADER") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD")) where.teamId = a.teamId;
    return this.db.user.findMany({ where, select: { id: true, username: true, displayName: true, email: true, status: true, departmentId: true, teamId: true, createdAt: true, roles: { include: { role: true } } }, orderBy: { createdAt: "desc" } });
  }
  @Put("users/me/profile") async updateMyProfile(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req);
    const before = await this.db.user.findUnique({ where: { id: a.id } });
    if ((b.email !== undefined && b.email !== before?.email) || (b.phone !== undefined && b.phone !== before?.phone)) throw new BadRequestException("연락처 변경은 별도의 이메일·휴대전화 본인인증 절차가 필요합니다.");
    if (b.displayName !== undefined && b.displayName !== before?.displayName && await this.hasAuthoredContent(a.id)) throw new BadRequestException("기존 업무 기록의 작성자 표시를 보존하기 위해 콘텐츠 작성 후 표시 이름은 변경할 수 없습니다.");
    const row = await this.db.user.update({ where: { id: a.id }, data: { displayName: b.displayName ?? undefined } });
    await this.audit(req, a, "PROFILE_UPDATE", "user", String(a.id), before ? { displayName: before.displayName } : null, { displayName: row.displayName });
    return { id: row.id, username: row.username, displayName: row.displayName, email: row.email, phone: row.phone };
  }
  @Put("users/:id/profile") async updateUserProfile(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    const before = await this.db.user.findUnique({ where: { id: BigInt(id) }, include: { roles: { include: { role: true } } } });
    if (!before) throw new NotFoundException("회원을 찾을 수 없습니다.");
    if (before.roles.some(x => x.role.code === "SERVER_ADMIN")) throw new ForbiddenException("서버 관리자 계정은 기업 관리자가 변경할 수 없습니다.");
    if ((b.email !== undefined && b.email !== before.email) || (b.phone !== undefined && b.phone !== before.phone)) throw new BadRequestException("연락처 변경은 회원 본인인증 절차를 거쳐야 합니다.");
    if (b.displayName !== undefined && b.displayName !== before.displayName && await this.hasAuthoredContent(BigInt(id))) throw new BadRequestException("기존 업무 기록의 작성자 표시를 보존하기 위해 콘텐츠 작성 후 표시 이름은 변경할 수 없습니다.");
    const row = await this.db.user.update({ where: { id: BigInt(id) }, data: { displayName: b.displayName ?? undefined } });
    await this.audit(req, a, "USER_PROFILE_UPDATE", "user", id, { displayName: before.displayName, email: before.email }, { displayName: row.displayName, email: row.email });
    return row;
  }
  @Put("users/:id/status") async userStatus(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    if (!["APPROVED", "REJECTED", "SUSPENDED", "WITHDRAWN"].includes(b.status)) throw new BadRequestException("허용되지 않는 회원 상태입니다.");
    const before = await this.db.user.findUnique({ where: { id: BigInt(id) }, include: { roles: { include: { role: true } } } });
    if (!before) throw new NotFoundException("회원을 찾을 수 없습니다.");
    if (before.roles.some(x => x.role.code === "SERVER_ADMIN")) throw new ForbiddenException("서버 관리자 계정은 기업 관리자가 변경할 수 없습니다.");
    if (before.status === "WITHDRAWN") throw new ForbiddenException("이미 탈퇴 처리된 계정입니다. 별도 재가입이 필요합니다.");
    if (b.status === "WITHDRAWN") await this.withdrawAccount(BigInt(id));
    else {
      await this.db.user.update({ where: { id: BigInt(id) }, data: { status: b.status } });
      if (b.status === "SUSPENDED" || b.status === "REJECTED") {
        await this.db.session.deleteMany({ where: { userId: BigInt(id) } });
        await this.fallback.removeUserSessions(id).catch(() => undefined);
      }
    }
    const updated = await this.db.user.findUnique({ where: { id: BigInt(id) } });
    await this.audit(req, a, "USER_STATUS_CHANGE", "user", id, { status: before.status }, { status: updated?.status });
    if (updated && updated.status !== "WITHDRAWN") await this.notify(updated.id, "MEMBERSHIP", "회원 상태 변경", `계정 상태가 ${updated.status}로 변경되었습니다.`, "user", id);
    return updated;
  }
  @Put("users/:id/organization") async assignUser(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    const target = await this.db.user.findUnique({ where: { id: BigInt(id), roles: { none: { role: { code: "SERVER_ADMIN" } } } } });
    if (!target) throw new NotFoundException("회원을 찾을 수 없습니다.");
    const teamId = b.teamId ? BigInt(b.teamId) : null;
    let departmentId = b.departmentId ? BigInt(b.departmentId) : null;
    if (teamId) {
      const team = await this.db.team.findUnique({ where: { id: teamId } });
      if (!team) throw new NotFoundException("팀을 찾을 수 없습니다.");
      if (departmentId && departmentId !== team.departmentId) throw new BadRequestException("팀과 부서가 일치하지 않습니다.");
      departmentId = team.departmentId;
    }
    const updated = await this.db.user.update({ where: { id: BigInt(id) }, data: { departmentId, teamId } });
    await this.db.teamMember.deleteMany({ where: { userId: updated.id } });
    if (teamId) {
      await this.db.teamMember.upsert({ where: { teamId_userId: { teamId, userId: updated.id } }, create: { teamId, userId: updated.id }, update: {} });
      const room = await this.db.chatRoom.findFirst({ where: { name: { startsWith: `TEAM:${teamId} ` } } });
      if (room) await this.db.chatMember.upsert({ where: { roomId_userId: { roomId: room.id, userId: updated.id } }, create: { roomId: room.id, userId: updated.id }, update: {} });
    }
    await this.audit(req, a, "USER_ORGANIZATION_CHANGE", "user", id, null, b); return updated;
  }
  @Put("users/:id/roles") async assignRoles(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    const target = await this.db.user.findUnique({ where: { id: BigInt(id), roles: { none: { role: { code: "SERVER_ADMIN" } } } } }); if (!target) throw new NotFoundException("회원을 찾을 수 없습니다.");
    const allowed = ["COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER", "MEMBER"];
    const codes = Array.isArray(b.roles) ? b.roles.filter((x: string) => allowed.includes(x)) : [];
    await this.db.$transaction(async tx => {
      await tx.userRole.deleteMany({ where: { userId: BigInt(id), role: { code: { not: "SERVER_ADMIN" } } } });
      for (const code of codes) {
        const role = await tx.role.upsert({ where: { code }, create: { code, name: code }, update: {} });
        await tx.userRole.create({ data: { userId: BigInt(id), roleId: role.id } });
      }
    });
    await this.audit(req, a, "USER_ROLES_CHANGE", "user", id, null, { roles: codes }); return { ok: true, roles: codes };
  }

  @Get("organization") async organization(@Req() req: Request) {
    const a = await this.actor(req);
    return this.db.department.findMany({ include: { teams: { include: { users: { select: { id: true, displayName: true, username: true, status: true } } } }, users: { select: { id: true, displayName: true, username: true, status: true } } }, orderBy: { name: "asc" } });
  }
  @Post("departments") async createDepartment(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    const row = await this.db.department.create({ data: { name: String(b.name), description: b.description } });
    await this.audit(req, a, "DEPARTMENT_CREATE", "department", String(row.id), null, b); return row;
  }
  @Put("departments/:id") async updateDepartment(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD");
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") && String(a.departmentId) !== id) throw new ForbiddenException();
    const row = await this.db.department.update({ where: { id: BigInt(id) }, data: { name: b.name, description: b.description } });
    await this.audit(req, a, "DEPARTMENT_UPDATE", "department", id, null, b); return row;
  }
  @Delete("departments/:id") async deleteDepartment(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD");
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") && String(a.departmentId) !== id) throw new ForbiddenException();
    await this.db.department.delete({ where: { id: BigInt(id) } }); await this.audit(req, a, "DEPARTMENT_DELETE", "department", id); return { ok: true };
  }
  @Post("teams") async createTeam(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD");
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") && String(a.departmentId) !== String(b.departmentId)) throw new ForbiddenException("소속 부서만 관리할 수 있습니다.");
    const row = await this.db.team.create({ data: { name: String(b.name), departmentId: BigInt(b.departmentId) } });
    await this.db.chatRoom.create({ data: { name: `TEAM:${row.id} ${row.name}`, createdBy: a.id, members: { create: { userId: a.id } } } });
    await this.audit(req, a, "TEAM_CREATE", "team", String(row.id), null, b); return row;
  }
  @Put("teams/:id") async updateTeam(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER");
    const current = await this.db.team.findUnique({ where: { id: BigInt(id) } }); if (!current) throw new NotFoundException();
    if (this.has(a, "TEAM_LEADER") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD") && String(a.teamId) !== id) throw new ForbiddenException();
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") && String(a.departmentId) !== String(current.departmentId)) throw new ForbiddenException();
    const row = await this.db.team.update({ where: { id: BigInt(id) }, data: { name: b.name, departmentId: b.departmentId ? BigInt(b.departmentId) : undefined } });
    await this.audit(req, a, "TEAM_UPDATE", "team", id, null, b); return row;
  }
  @Post("teams/:id/members") async addTeamMembers(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER");
    const teamId = BigInt(id); const team = await this.db.team.findUnique({ where: { id: teamId } });
    if (!team) throw new NotFoundException("팀을 찾을 수 없습니다.");
    if (this.has(a, "TEAM_LEADER") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD") && String(a.teamId) !== id) throw new ForbiddenException();
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") && String(a.departmentId) !== String(team.departmentId)) throw new ForbiddenException();
    const room = await this.db.chatRoom.findFirst({ where: { name: { startsWith: `TEAM:${id} ` } } });
    for (const raw of b.userIds ?? []) {
      const userId = BigInt(raw);
      await this.db.user.update({ where: { id: userId }, data: { departmentId: team.departmentId, teamId } });
      await this.db.teamMember.upsert({ where: { teamId_userId: { teamId, userId } }, create: { teamId, userId }, update: {} });
      if (room) await this.db.chatMember.upsert({ where: { roomId_userId: { roomId: room.id, userId } }, create: { roomId: room.id, userId }, update: {} });
    }
    await this.audit(req, a, "TEAM_MEMBERS_ADD", "team", id, null, b); return { ok: true };
  }
  @Delete("teams/:id/members/:userId") async removeTeamMember(@Param("id") id: string, @Param("userId") userId: string, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER");
    const teamId = BigInt(id), uid = BigInt(userId);
    const team = await this.db.team.findUnique({ where: { id: teamId } }); if (!team) throw new NotFoundException();
    if (this.has(a, "TEAM_LEADER") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD") && String(a.teamId) !== id) throw new ForbiddenException();
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") && String(a.departmentId) !== String(team.departmentId)) throw new ForbiddenException();
    await this.db.teamMember.deleteMany({ where: { teamId, userId: uid } });
    await this.db.user.update({ where: { id: uid }, data: { teamId: null } });
    const room = await this.db.chatRoom.findFirst({ where: { name: { startsWith: `TEAM:${id} ` } } });
    if (room) await this.db.chatMember.deleteMany({ where: { roomId: room.id, userId: uid } });
    await this.audit(req, a, "TEAM_MEMBER_REMOVE", "team", id, null, { userId }); return { ok: true };
  }
  @Delete("teams/:id") async deleteTeam(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD", "TEAM_LEADER");
    const current = await this.db.team.findUnique({ where: { id: BigInt(id) } }); if (!current) throw new NotFoundException();
    if (this.has(a, "TEAM_LEADER") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD") && String(a.teamId) !== id) throw new ForbiddenException();
    if (this.has(a, "DEPARTMENT_HEAD") && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") && String(a.departmentId) !== String(current.departmentId)) throw new ForbiddenException();
    await this.db.team.delete({ where: { id: BigInt(id) } }); await this.audit(req, a, "TEAM_DELETE", "team", id); return { ok: true };
  }

  @Get("memos") async memos(@Req() req: Request) {
    const a = await this.actor(req); const box = String(req.query.box ?? "all");
    let access: any = { OR: [{ authorId: a.id }, { recipients: { some: { userId: a.id } } }, ...(a.departmentId ? [{ departmentId: a.departmentId }] : [])] };
    if (box === "received") access = { recipients: { some: { userId: a.id } } };
    if (box === "sent") access = { authorId: a.id };
    if (box === "department") access = a.departmentId ? { departmentId: a.departmentId } : { id: -1 };
    return this.db.memo.findMany({ where: { deletedAt: null, ...access }, include: { author: { select: { displayName: true } }, recipients: { include: { user: { select: { id: true, displayName: true } } } } }, orderBy: { updatedAt: "desc" } });
  }
  @Get("memos/trash") async memoTrash(@Req() req: Request) {
    const a = await this.actor(req);
    return this.db.memo.findMany({ where: { deletedAt: { not: null }, OR: [{ authorId: a.id }, ...(this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN") ? [{}] : [])] }, include: { author: { select: { displayName: true } } }, orderBy: { deletedAt: "desc" } });
  }
  @Post("memos/:id/restore") async restoreMemo(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const memo = await this.db.memo.findUnique({ where: { id: BigInt(id) } });
    if (!memo || !memo.deletedAt) throw new NotFoundException();
    if (memo.authorId !== a.id && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException();
    const row = await this.db.memo.update({ where: { id: BigInt(id) }, data: { deletedAt: null } });
    await this.audit(req, a, "MEMO_RESTORE", "memo", id); return row;
  }
  @Post("memos") async createMemo(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); if (!b.title || !b.content) throw new BadRequestException("제목과 내용을 입력하세요.");
    const memoDepartmentId = b.departmentId ? BigInt(b.departmentId) : a.departmentId;
    if (memoDepartmentId && memoDepartmentId !== a.departmentId && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException("소속 부서 메모만 작성할 수 있습니다.");
    const ids: bigint[] = Array.from(new Set<bigint>((b.recipientIds ?? []).map((x: any) => BigInt(x))));
    await this.assertApprovedUsers(ids);
    const row = await this.db.memo.create({ data: { authorId: a.id, title: String(b.title), content: String(b.content), departmentId: memoDepartmentId, recipients: { create: ids.map((userId: bigint) => ({ userId })) } }, include: { recipients: true } });
    for (const id of ids) await this.notify(id, "MEMO", "새 메모가 도착했습니다.", row.title, "memo", String(row.id));
    await this.audit(req, a, "MEMO_CREATE", "memo", String(row.id), null, { title: row.title, recipientIds: ids.map(String) }); return row;
  }
  @Get("memos/:id") async memoDetail(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); return this.memoAccess(BigInt(id), a);
  }
  @Put("memos/:id") async updateMemo(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const memo = await this.db.memo.findUnique({ where: { id: BigInt(id) } });
    if (!memo || memo.deletedAt) throw new NotFoundException("메모를 찾을 수 없습니다.");
    if (memo.authorId !== a.id && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException("작성자만 수정할 수 있습니다.");
    const row = await this.db.memo.update({ where: { id: BigInt(id) }, data: { title: b.title, content: b.content } });
    await this.audit(req, a, "MEMO_UPDATE", "memo", id, { title: memo.title }, { title: row.title }); return row;
  }
  @Delete("memos/:id") async deleteMemo(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const memo = await this.db.memo.findUnique({ where: { id: BigInt(id) } });
    if (!memo) throw new NotFoundException("메모를 찾을 수 없습니다.");
    if (memo.authorId !== a.id && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException("작성자만 삭제할 수 있습니다.");
    await this.db.memo.update({ where: { id: BigInt(id) }, data: { deletedAt: new Date() } });
    await this.audit(req, a, "MEMO_TRASH", "memo", id); return { ok: true, deletedToTrash: true };
  }
  @Post("memos/:id/recipients") async addRecipients(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const memo = await this.memoAccess(BigInt(id), a);
    const ids: bigint[] = Array.from(new Set<bigint>((b.userIds ?? []).map((x: any) => BigInt(x))));
    await this.assertApprovedUsers(ids);
    for (const userId of ids) {
      await this.db.memoRecipient.upsert({ where: { memoId_userId: { memoId: BigInt(id), userId } }, create: { memoId: BigInt(id), userId }, update: {} });
      await this.notify(userId, "MEMO", "전달된 메모가 있습니다.", memo.title, "memo", id);
    }
    await this.audit(req, a, "MEMO_RECIPIENT_ADD", "memo", id, null, { userIds: ids.map(String) }); return { ok: true };
  }
  @Post("memos/:id/forward") async forwardMemo(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const memo = await this.memoAccess(BigInt(id), a); const to = BigInt(b.userId);
    await this.assertApprovedUsers([to]);
    await this.db.memoRecipient.upsert({ where: { memoId_userId: { memoId: BigInt(id), userId: to } }, create: { memoId: BigInt(id), userId: to }, update: {} });
    await this.db.memoForward.create({ data: { memoId: BigInt(id), fromUserId: a.id, toUserId: to } });
    await this.notify(to, "MEMO", "메모가 재전달되었습니다.", memo.title, "memo", id);
    await this.audit(req, a, "MEMO_FORWARD", "memo", id, null, { toUserId: String(to) }); return { ok: true };
  }
  @Post("memos/:id/opinions") async opinion(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const memo = await this.memoAccess(BigInt(id), a);
    if (!b.content) throw new BadRequestException("의견 내용을 입력하세요.");
    const row = await this.db.memoOpinion.create({ data: { memoId: BigInt(id), authorId: a.id, content: String(b.content) }, include: { author: { select: { displayName: true } } } });
    if (memo.authorId !== a.id) await this.notify(memo.authorId, "MEMO", "메모에 새 의견이 등록되었습니다.", memo.title, "memo", id);
    await this.audit(req, a, "MEMO_OPINION_CREATE", "memo_opinion", String(row.id)); return row;
  }
  @Put("opinions/:id") async updateOpinion(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const row = await this.db.memoOpinion.findUnique({ where: { id: BigInt(id) } });
    if (!row) throw new NotFoundException(); if (row.authorId !== a.id) throw new ForbiddenException();
    const updated = await this.db.memoOpinion.update({ where: { id: BigInt(id) }, data: { content: String(b.content) } });
    await this.audit(req, a, "MEMO_OPINION_UPDATE", "memo_opinion", id); return updated;
  }
  @Delete("opinions/:id") async deleteOpinion(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const row = await this.db.memoOpinion.findUnique({ where: { id: BigInt(id) } });
    if (!row) throw new NotFoundException(); if (row.authorId !== a.id && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException();
    await this.db.memoOpinion.delete({ where: { id: BigInt(id) } }); await this.audit(req, a, "MEMO_OPINION_DELETE", "memo_opinion", id); return { ok: true };
  }

  @Post("approvals") async createApproval(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); if (!b.title || !b.content) throw new BadRequestException("문서 제목과 내용을 입력하세요.");
    const ids: bigint[] = (b.approverIds ?? []).map((x: any) => BigInt(x));
    await this.assertApprovedUsers(ids);
    const doc = await this.db.approvalDocument.create({ data: { authorId: a.id, title: b.title, content: b.content, templateId: b.templateId ? BigInt(b.templateId) : null, lines: { create: ids.map((approverId: bigint, i: number) => ({ approverId, sequence: i + 1 })) } }, include: { lines: { include: { approver: { select: { displayName: true } } }, orderBy: { sequence: "asc" } } } });
    await this.audit(req, a, "APPROVAL_DRAFT_CREATE", "approval", String(doc.id)); return doc;
  }
  @Get("approvals/:id/history") async approvalHistory(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req);
    const doc = await this.db.approvalDocument.findUnique({ where: { id: BigInt(id) }, include: { lines: true } });
    if (!doc || (doc.authorId !== a.id && !doc.lines.some(x => x.approverId === a.id))) throw new ForbiddenException();
    return this.db.approvalHistory.findMany({ where: { documentId: BigInt(id) }, include: { actor: { select: { id: true, displayName: true } } }, orderBy: { createdAt: "asc" } });
  }
  @Get("approvals") async approvals(@Req() req: Request) {
    const a = await this.actor(req);
    return this.db.approvalDocument.findMany({ where: { OR: [{ authorId: a.id }, { lines: { some: { approverId: a.id } } }] }, include: { author: { select: { displayName: true } }, lines: { include: { approver: { select: { displayName: true } } }, orderBy: { sequence: "asc" } } }, orderBy: { updatedAt: "desc" } });
  }
  @Post("approvals/:id/submit") async submitApproval(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const doc = await this.db.approvalDocument.findUnique({ where: { id: BigInt(id) }, include: { lines: { orderBy: { sequence: "asc" } } } });
    if (!doc || doc.authorId !== a.id || doc.status !== "DRAFT" || doc.lines.length === 0) throw new BadRequestException("기안자 또는 결재선 상태를 확인하세요.");
    await this.db.approvalDocument.update({ where: { id: doc.id }, data: { status: "PENDING", submittedAt: new Date() } });
    await this.db.approvalHistory.create({ data: { documentId: doc.id, actorId: a.id, action: "SUBMIT" } });
    await this.notify(doc.lines[0].approverId, "APPROVAL", "새 결재 문서가 도착했습니다.", doc.title, "approval", id);
    await this.audit(req, a, "APPROVAL_SUBMIT", "approval", id); return { ok: true };
  }
  @Post("approvals/:id/act") async actApproval(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const doc = await this.db.approvalDocument.findUnique({ where: { id: BigInt(id) }, include: { lines: { orderBy: { sequence: "asc" } } } });
    if (!doc) throw new NotFoundException();
    const line = doc.lines.find(x => x.approverId === a.id && x.action === null);
    const next = doc.lines.find(x => x.action === null);
    if (!line || !next || line.id !== next.id || !["APPROVE", "REJECT"].includes(b.action)) throw new ForbiddenException("현재 결재 순서가 아니거나 처리할 수 없는 문서입니다.");
    await this.db.$transaction(async tx => {
      await tx.approvalLine.update({ where: { id: line.id }, data: { action: b.action, comment: b.comment ?? null, actedAt: new Date() } });
      const rejected = b.action === "REJECT";
      const allDone = !rejected && doc.lines.every(x => x.id === line.id || x.action === "APPROVE");
      await tx.approvalDocument.update({ where: { id: doc.id }, data: { status: rejected ? "REJECTED" : allDone ? "APPROVED" : "IN_PROGRESS", completedAt: rejected || allDone ? new Date() : null } });
      await tx.approvalHistory.create({ data: { documentId: doc.id, actorId: a.id, action: b.action, comment: b.comment } });
    });
    const author = await this.db.user.findUnique({ where: { id: doc.authorId } });
    if (author) await this.notify(author.id, "APPROVAL_RESULT", "결재 문서 처리 결과", `${doc.title}: ${b.action}`, "approval", id);
    if (b.action === "APPROVE") {
      const nextLine = doc.lines.find(x => x.sequence > line.sequence && x.action === null);
      if (nextLine) await this.notify(nextLine.approverId, "APPROVAL", "결재 차례가 되었습니다.", doc.title, "approval", id);
    }
    await this.audit(req, a, "APPROVAL_ACT", "approval", id, null, { action: b.action, comment: b.comment }); return { ok: true };
  }
  @Post("approvals/:id/resubmit") async resubmitApproval(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req);
    const doc = await this.db.approvalDocument.findUnique({ where: { id: BigInt(id) }, include: { lines: { orderBy: { sequence: "asc" } } } });
    if (!doc || doc.authorId !== a.id || !["REJECTED", "RECALLED"].includes(doc.status) || doc.lines.length === 0) throw new BadRequestException("재상신할 수 없는 문서입니다.");
    await this.db.$transaction(async tx => {
      await tx.approvalLine.updateMany({ where: { documentId: doc.id }, data: { action: null, comment: null, actedAt: null } });
      await tx.approvalDocument.update({ where: { id: doc.id }, data: { status: "PENDING", submittedAt: new Date(), completedAt: null } });
      await tx.approvalHistory.create({ data: { documentId: doc.id, actorId: a.id, action: "RESUBMIT" } });
    });
    await this.notify(doc.lines[0].approverId, "APPROVAL", "결재 문서가 재상신되었습니다.", doc.title, "approval", id);
    await this.audit(req, a, "APPROVAL_RESUBMIT", "approval", id); return { ok: true };
  }
  @Post("approvals/:id/recall") async recallApproval(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const d = await this.db.approvalDocument.findUnique({ where: { id: BigInt(id) } });
    if (!d || d.authorId !== a.id || !["PENDING", "IN_PROGRESS"].includes(d.status)) throw new BadRequestException("회수할 수 없는 문서입니다.");
    await this.db.approvalDocument.update({ where: { id: d.id }, data: { status: "RECALLED" } });
    await this.db.approvalHistory.create({ data: { documentId: d.id, actorId: a.id, action: "RECALL" } });
    await this.audit(req, a, "APPROVAL_RECALL", "approval", id); return { ok: true };
  }
  @Get("approval-templates") async templates(@Req() req: Request) { await this.actor(req); return this.db.approvalTemplate.findMany({ where: { active: true } }); }
  @Put("approval-templates/:id") async updateTemplate(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    const row = await this.db.approvalTemplate.update({ where: { id: BigInt(id) }, data: { name: b.name, description: b.description, schema: b.schema ?? undefined, active: b.active } });
    await this.audit(req, a, "APPROVAL_TEMPLATE_UPDATE", "approval_template", id); return row;
  }
  @Delete("approval-templates/:id") async deleteTemplate(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    await this.db.approvalTemplate.update({ where: { id: BigInt(id) }, data: { active: false } });
    await this.audit(req, a, "APPROVAL_TEMPLATE_DISABLE", "approval_template", id); return { ok: true };
  }
  @Post("approval-templates") async createTemplate(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    const row = await this.db.approvalTemplate.create({ data: { name: b.name, description: b.description, schema: b.schema ?? undefined } });
    await this.audit(req, a, "APPROVAL_TEMPLATE_CREATE", "approval_template", String(row.id)); return row;
  }

  @Post("chats") async createChat(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const ids: bigint[] = Array.from(new Set<bigint>([a.id, ...(b.userIds ?? []).map((x: any) => BigInt(x))]));
    await this.assertApprovedUsers(ids);
    const room = await this.db.chatRoom.create({ data: { name: b.name ?? null, createdBy: a.id, isGroup: ids.length > 2, members: { create: ids.map(userId => ({ userId })) } }, include: { members: { include: { user: { select: { id: true, displayName: true } } } } } });
    await this.audit(req, a, "CHAT_CREATE", "chat_room", String(room.id)); return room;
  }
  @Get("chats") async chats(@Req() req: Request) {
    const a = await this.actor(req); return this.db.chatRoom.findMany({ where: { members: { some: { userId: a.id } } }, include: { members: { include: { user: { select: { id: true, displayName: true } } } }, messages: { take: 1, orderBy: { createdAt: "desc" } } }, orderBy: { createdAt: "desc" } });
  }
  @Delete("chats/:id/members/:userId") async removeChatMember(@Param("id") id: string, @Param("userId") userId: string, @Req() req: Request) {
    const a = await this.actor(req); const roomId = BigInt(id), uid = BigInt(userId);
    const room = await this.db.chatRoom.findUnique({ where: { id: roomId } });
    const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId, userId: a.id } } });
    if (!room || (!member && room.createdBy !== a.id)) throw new ForbiddenException();
    if (uid !== a.id && room.createdBy !== a.id && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException();
    await this.db.chatMember.deleteMany({ where: { roomId, userId: uid } });
    await this.audit(req, a, "CHAT_MEMBER_REMOVE", "chat_room", id, null, { userId }); return { ok: true };
  }
  @Get("chats/:id/readers") async chatReaders(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const roomId = BigInt(id);
    const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId, userId: a.id } } });
    if (!member) throw new ForbiddenException();
    return this.db.chatMember.findMany({ where: { roomId }, include: { user: { select: { id: true, displayName: true } } } });
  }
  @Post("chats/:id/files") @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 25 * 1024 * 1024 } }))
  async uploadChatFile(@Param("id") id: string, @UploadedFile() file: any, @Req() req: Request) {
    const a = await this.actor(req); const roomId = BigInt(id);
    const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId, userId: a.id } } });
    if (!member) throw new ForbiddenException("채팅방 참여자가 아닙니다.");
    if (!file) throw new BadRequestException("파일이 없습니다.");
    if (file.size > 25 * 1024 * 1024) throw new BadRequestException("파일은 25MB 이하만 업로드할 수 있습니다.");
    if ([".exe",".dll",".bat",".cmd",".ps1",".sh",".msi",".scr",".com",".vbs",".jar"].includes(extname(file.originalname).toLowerCase()) || file.buffer.subarray(0,2).toString() === "MZ" || file.buffer.subarray(0,4).toString("hex") === "7f454c46") throw new BadRequestException("실행 파일 또는 위험한 형식은 업로드할 수 없습니다.");
    const dir = join(process.env.STORAGE_DIR ?? "storage", "chats", id); mkdirSync(dir, { recursive: true });
    const stored = randomBytes(24).toString("hex") + "-" + basename(file.originalname).replace(/[^\\w.\\-가-힣]/g, "_");
    writeFileSync(join(dir, stored), file.buffer);
    const message = await this.db.chatMessage.create({ data: { roomId, senderId: a.id, content: `[파일] ${file.originalname}` } });
    const row = await this.db.storedFile.create({ data: { originalName: file.originalname, storageName: stored, mimeType: file.mimetype, size: BigInt(file.size), uploaderId: a.id, chatMessageId: message.id } });
    await this.audit(req, a, "CHAT_FILE_UPLOAD", "file", String(row.id)); return { ...row, messageId: message.id };
  }
  @Get("chats/:id/messages") async chatMessages(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId: BigInt(id), userId: a.id } } });
    if (!member) throw new ForbiddenException("채팅방 참여자가 아닙니다.");
    await this.db.chatMember.update({ where: { roomId_userId: { roomId: BigInt(id), userId: a.id } }, data: { lastReadAt: new Date() } });
    return this.db.chatMessage.findMany({ where: { roomId: BigInt(id) }, include: { sender: { select: { id: true, displayName: true } } }, orderBy: { createdAt: "asc" }, take: 500 });
  }
  @Post("chats/:id/messages") async sendMessage(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const roomId = BigInt(id);
    const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId, userId: a.id } } });
    if (!member) throw new ForbiddenException("채팅방 참여자가 아닙니다.");
    if (!b.content) throw new BadRequestException("메시지를 입력하세요.");
    const row = await this.db.chatMessage.create({ data: { roomId, senderId: a.id, content: String(b.content) }, include: { sender: { select: { displayName: true } } } });
    await this.audit(req, a, "CHAT_MESSAGE_CREATE", "chat_message", String(row.id)); return row;
  }
  @Post("chats/:id/members") async addChatMembers(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const roomId = BigInt(id);
    const owner = await this.db.chatRoom.findUnique({ where: { id: roomId } });
    await this.assertApprovedUsers((b.userIds ?? []).map((x: any) => BigInt(x)));
    const isMember = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId, userId: a.id } } });
    if (!owner || (!isMember && owner.createdBy !== a.id)) throw new ForbiddenException();
    for (const uid of b.userIds ?? []) await this.db.chatMember.upsert({ where: { roomId_userId: { roomId, userId: BigInt(uid) } }, create: { roomId, userId: BigInt(uid) }, update: {} });
    await this.audit(req, a, "CHAT_MEMBERS_ADD", "chat_room", id, null, b); return { ok: true };
  }

  @Get("calendar") async calendar(@Req() req: Request) {
    const a = await this.actor(req);
    const where: any = { OR: [{ ownerId: a.id }, { participants: { some: { userId: a.id } } }, { scope: "COMPANY" }, ...(a.departmentId ? [{ scope: "DEPARTMENT", departmentId: a.departmentId }] : []), ...(a.teamId ? [{ scope: "TEAM", teamId: a.teamId }] : [])] };
    return this.db.calendarEvent.findMany({ where, include: { participants: { include: { user: { select: { id: true, displayName: true } } } } }, orderBy: { startsAt: "asc" } });
  }
  @Post("calendar") async createEvent(@Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); if (!b.title || !b.startsAt || !b.endsAt) throw new BadRequestException("일정 제목과 시작·종료 시간이 필요합니다.");
    const scope = b.scope ?? "PERSONAL";
    if (!["PERSONAL", "TEAM", "DEPARTMENT", "COMPANY"].includes(scope)) throw new BadRequestException("일정 공개 범위가 올바르지 않습니다.");
    if (scope === "COMPANY") this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    if (scope === "DEPARTMENT") this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN", "DEPARTMENT_HEAD");
    if (scope === "TEAM" && !a.teamId) throw new BadRequestException("팀에 소속된 계정만 팀 일정을 등록할 수 있습니다.");
    if (scope === "DEPARTMENT" && !a.departmentId) throw new BadRequestException("부서에 소속된 계정만 부서 일정을 등록할 수 있습니다.");
    if (new Date(b.endsAt) <= new Date(b.startsAt)) throw new BadRequestException("일정 종료 시간은 시작 시간보다 늦어야 합니다.");
    const participantIds: string[] = Array.from(new Set<string>((b.participantIds ?? []).map((x: any) => String(x))));
    await this.assertApprovedUsers(participantIds.map(x => BigInt(x)));
    const row = await this.db.calendarEvent.create({ data: { title: b.title, description: b.description, scope, ownerId: a.id, departmentId: scope === "DEPARTMENT" ? a.departmentId : b.departmentId ? BigInt(b.departmentId) : null, teamId: scope === "TEAM" ? a.teamId : b.teamId ? BigInt(b.teamId) : null, startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), location: b.location, participants: { create: participantIds.map((id: string) => ({ userId: BigInt(id) })) } }, include: { participants: true } });
    for (const participant of row.participants) await this.notify(participant.userId, "CALENDAR", "새 일정에 초대되었습니다.", row.title, "calendar_event", String(row.id));
    await this.audit(req, a, "CALENDAR_CREATE", "calendar_event", String(row.id)); return row;
  }
  @Put("calendar/:id") async updateEvent(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); const old = await this.db.calendarEvent.findUnique({ where: { id: BigInt(id) } });
    if (!old) throw new NotFoundException(); if (old.ownerId !== a.id && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException();
    const startsAt = b.startsAt ? new Date(b.startsAt) : old.startsAt;
    const endsAt = b.endsAt ? new Date(b.endsAt) : old.endsAt;
    if (endsAt <= startsAt) throw new BadRequestException("일정 종료 시간은 시작 시간보다 늦어야 합니다.");
    const row = await this.db.calendarEvent.update({ where: { id: old.id }, data: { title: b.title, description: b.description, startsAt, endsAt, location: b.location } });
    if (Array.isArray(b.participantIds)) {
      await this.assertApprovedUsers(b.participantIds.map((x: any) => BigInt(x)));
      await this.db.calendarParticipant.deleteMany({ where: { eventId: old.id } });
      const ids: string[] = Array.from(new Set<string>(b.participantIds.map((x: string) => String(x))));
      for (const uid of ids) {
        await this.db.calendarParticipant.create({ data: { eventId: old.id, userId: BigInt(uid) } });
        await this.notify(BigInt(uid), "CALENDAR", "일정 초대가 변경되었습니다.", row.title, "calendar_event", id);
      }
    }
    await this.audit(req, a, "CALENDAR_UPDATE", "calendar_event", id); return row;
  }
  @Delete("calendar/:id") async deleteEvent(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const old = await this.db.calendarEvent.findUnique({ where: { id: BigInt(id) } });
    if (!old) throw new NotFoundException(); if (old.ownerId !== a.id && !this.has(a, "SUPER_ADMIN", "COMPANY_ADMIN")) throw new ForbiddenException();
    await this.db.calendarEvent.delete({ where: { id: old.id } }); await this.audit(req, a, "CALENDAR_DELETE", "calendar_event", id); return { ok: true };
  }

  @Get("notifications") async notifications(@Req() req: Request) {
    const a = await this.actor(req); return this.db.notification.findMany({ where: { userId: a.id }, orderBy: { createdAt: "desc" }, take: 100 });
  }
  @Put("notifications/:id/read") async readNotification(@Param("id") id: string, @Req() req: Request) {
    const a = await this.actor(req); const n = await this.db.notification.updateMany({ where: { id: BigInt(id), userId: a.id }, data: { readAt: new Date() } });
    await this.audit(req, a, "NOTIFICATION_READ", "notification", id); return { ok: true, count: n.count };
  }
  @Put("notifications/read-all") async readAllNotifications(@Req() req: Request) {
    const a = await this.actor(req); const n = await this.db.notification.updateMany({ where: { userId: a.id, readAt: null }, data: { readAt: new Date() } });
    await this.audit(req, a, "NOTIFICATION_READ_ALL", "notification"); return { ok: true, count: n.count };
  }
  @Get("admin/settings") async settings(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    return this.db.systemSetting.findMany({ orderBy: { key: "asc" } });
  }
  @Put("admin/settings/:key") async updateSetting(@Param("key") key: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SUPER_ADMIN", "COMPANY_ADMIN");
    if (key.length > 120 || b.value === undefined) throw new BadRequestException("설정 키 또는 값이 올바르지 않습니다.");
    const row = await this.db.systemSetting.upsert({ where: { key }, create: { key, value: b.value }, update: { value: b.value } });
    await this.audit(req, a, "SYSTEM_SETTING_UPDATE", "system_setting", key, null, b.value); return row;
  }
  @Get("search") async search(@Req() req: Request) {
    const a = await this.actor(req); const q = String(req.query.q ?? "").trim(); if (!q) return { memos: [], approvals: [], users: [], departments: [] };
    const dateFilter: any = {}; if (req.query.from) dateFilter.gte = new Date(String(req.query.from)); if (req.query.to) dateFilter.lte = new Date(String(req.query.to));
    const [memos, approvals, users, departments] = await Promise.all([
      this.db.memo.findMany({ where: { deletedAt: null, AND: [{ OR: [{ title: { contains: q } }, { content: { contains: q } }, { author: { displayName: { contains: q } } }, { recipients: { some: { user: { displayName: { contains: q } } } } }] }, { OR: [{ authorId: a.id }, { recipients: { some: { userId: a.id } } }, ...(a.departmentId ? [{ departmentId: a.departmentId }] : [])] }, ...(Object.keys(dateFilter).length ? [{ createdAt: dateFilter }] : [])] }, select: { id: true, title: true, createdAt: true }, take: 30 }),
      this.db.approvalDocument.findMany({ where: { AND: [{ OR: [{ title: { contains: q } }, { content: { contains: q } }] }, { OR: [{ authorId: a.id }, { lines: { some: { approverId: a.id } } }] }, ...(Object.keys(dateFilter).length ? [{ createdAt: dateFilter }] : [])] }, select: { id: true, title: true, status: true, createdAt: true }, take: 30 }),
      this.db.user.findMany({ where: { status: "APPROVED", OR: [{ displayName: { contains: q } }, { username: { contains: q } }] }, select: { id: true, displayName: true, username: true }, take: 20 }),
      this.db.department.findMany({ where: { name: { contains: q } }, select: { id: true, name: true }, take: 20 })
    ]);
    await this.audit(req, a, "GLOBAL_SEARCH", "search", undefined, null, { query: q }); return { memos, approvals, users, departments };
  }

  @Get("admin/audit-logs") async auditLogs(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    return this.db.auditLog.findMany({ include: { actor: { select: { username: true, displayName: true } } }, orderBy: { createdAt: "desc" }, take: 500 });
  }
  @Get("admin/backups") async backupsList(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    return this.db.backupRecord.findMany({ orderBy: { createdAt: "desc" }, take: 100, select: { id: true, filename: true, size: true, status: true, error: true, createdAt: true } });
  }
  @Post("admin/backups") async createBackup(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    const result = await this.backups.run();
    await this.audit(req, a, "BACKUP_CREATE", "backup", String(result.id)); return result;
  }
  @Post("admin/backups/:id/restore") async restoreBackup(@Param("id") id: string, @Body() b: any, @Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    if (b.confirm !== "RESTORE_DATABASE") throw new BadRequestException("confirm 필드에 RESTORE_DATABASE를 입력해야 합니다.");
    const result = await this.backups.restore(BigInt(id));
    await this.audit(req, a, "BACKUP_RESTORE", "backup", id, null, { restored: result.filename }); return result;
  }
  @Get("admin/backups/:id/download") async downloadBackup(@Param("id") id: string, @Req() req: Request, @Res() res: Response) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    const backup = await this.db.backupRecord.findUnique({ where: { id: BigInt(id) } });
    if (!backup || backup.status !== "COMPLETED" || !existsSync(backup.filePath)) throw new NotFoundException("완료된 백업 파일을 찾을 수 없습니다.");
    await this.audit(req, a, "BACKUP_DOWNLOAD", "backup", id);
    return res.download(backup.filePath, backup.filename);
  }
  @Get("admin/errors") async systemErrors(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    return this.db.systemErrorLog.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  }
  @Get("admin/json-outbox") async jsonOutbox(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    return this.fallback.adminSnapshot();
  }

  @Get("admin/metrics") async metrics(@Req() req: Request) {
    const a = await this.actor(req); this.allow(a, "SERVER_ADMIN");
    const [users, pendingUsers, memos, approvals, messages, files, logs, stored, backups, errors] = await Promise.all([
      this.db.user.count(), this.db.user.count({ where: { status: "PENDING" } }), this.db.memo.count({ where: { deletedAt: null } }),
      this.db.approvalDocument.count(), this.db.chatMessage.count(), this.db.storedFile.count(), this.db.auditLog.count(), this.db.storedFile.aggregate({ _sum: { size: true } }),
      this.db.backupRecord.count(), this.db.systemErrorLog.count()
    ]);
    const storageDirectory = process.env.STORAGE_DIR ?? "./storage";
    return { database: this.db.storageStatus().mode, users, pendingUsers, memos, approvals, messages, files, auditLogs: logs, backups, errors,
      cpuCores: cpus().length, memoryTotalBytes: totalmem(), memoryFreeBytes: freemem(), uptimeSeconds: uptime(),
      storageBytes: this.directorySize(storageDirectory), storedFileBytes: String(stored._sum.size ?? 0n), storageDirectory };
  }

  @Post("memos/:id/files") @UseInterceptors(FileInterceptor("file"))
  async uploadMemoFile(@Param("id") id: string, @UploadedFile() file: any, @Req() req: Request) {
    const a = await this.actor(req); await this.memoAccess(BigInt(id), a);
    if (!file) throw new BadRequestException("파일이 없습니다.");
    if (file.size > 25 * 1024 * 1024) throw new BadRequestException("파일은 25MB 이하만 업로드할 수 있습니다.");
    if ([".exe",".dll",".bat",".cmd",".ps1",".sh",".msi",".scr",".com",".vbs",".jar"].includes(extname(file.originalname).toLowerCase()) || file.buffer.subarray(0,2).toString() === "MZ" || file.buffer.subarray(0,4).toString("hex") === "7f454c46") throw new BadRequestException("실행 파일 또는 위험한 형식은 업로드할 수 없습니다.");
    const dir = join(process.env.STORAGE_DIR ?? "storage", "memos", id); mkdirSync(dir, { recursive: true });
    const stored = randomBytes(24).toString("hex") + "-" + basename(file.originalname).replace(/[^\w.\-가-힣]/g, "_");
    writeFileSync(join(dir, stored), file.buffer);
    const row = await this.db.storedFile.create({ data: { originalName: file.originalname, storageName: stored, mimeType: file.mimetype, size: BigInt(file.size), uploaderId: a.id, memoId: BigInt(id) } });
    await this.audit(req, a, "FILE_UPLOAD", "file", String(row.id), null, { name: row.originalName, size: String(row.size) }); return row;
  }
  @Post("opinions/:id/files") @UseInterceptors(FileInterceptor("file"))
  async uploadOpinionFile(@Param("id") id: string, @UploadedFile() file: any, @Req() req: Request) {
    const a = await this.actor(req);
    const opinion = await this.db.memoOpinion.findUnique({ where: { id: BigInt(id) } });
    if (!opinion) throw new NotFoundException("의견을 찾을 수 없습니다.");
    await this.memoAccess(opinion.memoId, a);
    if (!file) throw new BadRequestException("파일이 없습니다.");
    if (file.size > 25 * 1024 * 1024) throw new BadRequestException("파일은 25MB 이하만 업로드할 수 있습니다.");
    if ([".exe",".dll",".bat",".cmd",".ps1",".sh",".msi",".scr",".com",".vbs",".jar"].includes(extname(file.originalname).toLowerCase()) || file.buffer.subarray(0,2).toString() === "MZ" || file.buffer.subarray(0,4).toString("hex") === "7f454c46") throw new BadRequestException("실행 파일 또는 위험한 형식은 업로드할 수 없습니다.");
    const dir = join(process.env.STORAGE_DIR ?? "storage", "memos", String(opinion.memoId)); mkdirSync(dir, { recursive: true });
    const stored = randomBytes(24).toString("hex") + "-" + basename(file.originalname).replace(/[^\\w.\\-가-힣]/g, "_");
    writeFileSync(join(dir, stored), file.buffer);
    const row = await this.db.storedFile.create({ data: { originalName: file.originalname, storageName: stored, mimeType: file.mimetype, size: BigInt(file.size), uploaderId: a.id, opinionId: opinion.id } });
    await this.audit(req, a, "OPINION_FILE_UPLOAD", "file", String(row.id)); return row;
  }
  @Get("files") async listFiles(@Req() req: Request) {
    const a = await this.actor(req);
    const memoVisible: any = { OR: [{ authorId: a.id }, { recipients: { some: { userId: a.id } } }, ...(a.departmentId ? [{ departmentId: a.departmentId }] : [])] };
    return this.db.storedFile.findMany({
      where: { OR: [
        { memo: memoVisible },
        { opinion: { memo: memoVisible } },
        { chatMessage: { room: { members: { some: { userId: a.id } } } } }
      ] },
      include: { uploader: { select: { id: true, displayName: true } }, memo: { select: { id: true, title: true } }, opinion: { select: { id: true, memo: { select: { id: true, title: true } } } }, chatMessage: { select: { id: true, roomId: true } } },
      orderBy: { createdAt: "desc" }, take: 500
    });
  }
  @Get("files/:id") async downloadFile(@Param("id") id: string, @Req() req: Request, @Res() res: Response) {
    const a = await this.actor(req); const file = await this.db.storedFile.findUnique({ where: { id: BigInt(id) } });
    if (!file) throw new NotFoundException("파일을 찾을 수 없습니다.");
    let parentMemoId = file.memoId;
    if (file.chatMessageId) { const msg = await this.db.chatMessage.findUnique({ where: { id: file.chatMessageId } }); if (!msg) throw new NotFoundException(); const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId: msg.roomId, userId: a.id } } }); if (!member) throw new ForbiddenException("채팅방 참여자가 아닙니다."); }
    if (file.opinionId) { const opinion = await this.db.memoOpinion.findUnique({ where: { id: file.opinionId } }); if (!opinion) throw new NotFoundException(); parentMemoId = opinion.memoId; }
    if (parentMemoId) await this.memoAccess(parentMemoId, a);
    const chatMessage = file.chatMessageId ? await this.db.chatMessage.findUnique({ where: { id: file.chatMessageId } }) : null;
    const dir = parentMemoId ? join(process.env.STORAGE_DIR ?? "storage", "memos", String(parentMemoId)) : chatMessage ? join(process.env.STORAGE_DIR ?? "storage", "chats", String(chatMessage.roomId)) : process.env.STORAGE_DIR ?? "storage";
    const path = join(dir, file.storageName); if (!existsSync(path)) throw new NotFoundException("저장 파일이 존재하지 않습니다.");
    await this.audit(req, a, "FILE_DOWNLOAD", "file", id, null, { name: file.originalName });
    return res.download(path, file.originalName);
  }
}
