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
      const cookie = String(req.headers?.cookie ?? "").split(";").map((x: string) => x.trim()).find((x: string) => x.startsWith("ecp_session="));
      const token = cookie?.slice("ecp_session=".length);
      const session = token ? await this.db.session.findUnique({ where: { tokenHash: this.hash(token) } }) : null;
      const body = { ...(req.body ?? {}) };
      for (const key of ["password", "passwordHash", "token", "secret", "authorization"]) delete body[key];
      await this.db.auditLog.create({ data: {
        actorUserId: session?.userId ?? null,
        action: `HTTP_${String(req.method ?? "UNKNOWN").toUpperCase()}`,
        targetType: "http_request",
        targetId: String(req.originalUrl ?? req.url ?? "").slice(0, 100),
        ipAddress: req.ip,
        requestData: { method: req.method, path: req.path, query: req.query, body, status, error: error?.message }
      }});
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