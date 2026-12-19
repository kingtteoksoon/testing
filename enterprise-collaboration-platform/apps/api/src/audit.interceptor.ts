import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable, catchError, tap, throwError } from "rxjs";
import { createHash } from "crypto";
import { PrismaService } from "./prisma.service";

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly db: PrismaService) {}
  private hash(v: string) { return createHash("sha256").update(v).digest("hex"); }
  private async write(req: any, status: number, error?: any) {
    try {
      if (!(await this.db.databaseAvailable())) return;
      const cookie = String(req.headers?.cookie ?? "").split(";").map((x: string) => x.trim()).find((x: string) => x.startsWith("ecp_session="));
      const token = cookie?.slice("ecp_session=".length);
      const session = token ? await this.db.session.findUnique({ where: { tokenHash: this.hash(token) } }) : null;
      const blocked = new Set(["password", "passwordhash", "token", "secret", "authorization", "code", "otp", "resettoken", "idempotencykey", "email", "phone", "currentpassword", "newpassword", "content", "message", "description", "text", "body", "title", "username", "displayname", "comment", "file", "filename", "originalname"]);
      const sanitize = (value: any): any => {
        if (Array.isArray(value)) return value.map(sanitize);
        if (value && typeof value === "object") {
          const safe: Record<string, unknown> = {};
          for (const [key, item] of Object.entries(value)) if (!blocked.has(key.toLowerCase())) safe[key] = sanitize(item);
          return safe;
        }
        return typeof value === "string" ? value.slice(0, 500) : value;
      };
      const body = sanitize(req.body ?? {});
      const path = String(req.path ?? "");
      const privacyAccess = /^\/api\/(users|memos|approvals|files|chats|calendar|organization|search)(\/|$)/.test(path) ||
        /^\/api\/auth\/(me|login|logout|account|recovery)(\/|$)/.test(path);
      await this.db.auditLog.create({ data: {
        actorUserId: session?.userId ?? null,
        action: `HTTP_${String(req.method ?? "UNKNOWN").toUpperCase()}`,
        targetType: "http_request",
        targetId: String(req.path ?? req.url ?? "").slice(0, 100),
        ipAddress: req.ip,
        retentionClass: privacyAccess ? "PERSONAL_DATA_ACCESS" : "GENERAL",
        requestData: { method: req.method, path: req.path, queryKeys: Object.keys(req.query ?? {}), body, status, error: String(error?.message ?? "").slice(0, 500) }
      }});
      if (status >= 400) await this.db.systemErrorLog.create({ data: { method: String(req.method ?? "UNKNOWN").slice(0,12), path: String(req.path ?? req.url ?? "").slice(0,500), statusCode: status, message: String(error?.message ?? "Request failed"), stack: error?.stack ? String(error.stack).slice(0,60000) : undefined, ipAddress: req.ip } });
    } catch (e) { console.error("audit write failed", e); }
  }
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    return next.handle().pipe(
      tap(() => { void this.write(req, context.switchToHttp().getResponse()?.statusCode ?? 200); }),
      catchError(error => { void this.write(req, error?.status ?? 500, error); return throwError(() => error); })
    );
  }
}
