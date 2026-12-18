import {
  ConflictException, HttpException, Injectable, ServiceUnavailableException
} from "@nestjs/common";
import { CallHandler, ExecutionContext, NestInterceptor } from "@nestjs/common";
import { Observable, from, of, throwError } from "rxjs";
import { catchError, mergeMap } from "rxjs/operators";
import { createHash } from "node:crypto";
import { PrismaService } from "./prisma.service";

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly db: PrismaService) {}

  private hash(value: string) {
    return createHash("sha256").update(value).digest("hex");
  }

  private async reserve(req: any, key: string) {
    const cookie = String(req.headers?.cookie ?? "").split(";")
      .map((part: string) => part.trim()).find((part: string) => part.startsWith("ecp_session="));
    const token = cookie?.slice("ecp_session=".length);
    const session = token
      ? await this.db.session.findUnique({ where: { tokenHash: this.hash(token) } })
      : null;
    const requestHash = this.hash(JSON.stringify({
      userId: session?.userId?.toString() ?? null,
      method: req.method,
      path: req.originalUrl ?? req.url,
      body: req.body ?? {}
    }));

    const existing = await this.db.idempotencyRecord.findUnique({ where: { key } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictException("동일한 작업 키에 다른 요청이 전달되었습니다.");
      if (existing.state === "COMPLETED") return { record: existing, replay: true };
      if (existing.state === "FAILED") {
        throw new HttpException((existing.response ?? { message: "이전 동기화 요청이 실패했습니다." }) as any, existing.statusCode ?? 500);
      }
      throw new ServiceUnavailableException("동일한 동기화 작업이 처리 중입니다. 잠시 후 다시 시도하십시오.");
    }

    try {
      const record = await this.db.idempotencyRecord.create({
        data: { key, requestHash, userId: session?.userId ?? null, state: "PROCESSING" }
      });
      return { record, replay: false };
    } catch (error: any) {
      if (error?.code !== "P2002") throw error;
      const raced = await this.db.idempotencyRecord.findUnique({ where: { key } });
      if (!raced || raced.requestHash !== requestHash) throw new ConflictException("동기화 작업 키가 충돌했습니다.");
      if (raced.state === "COMPLETED") return { record: raced, replay: true };
      if (raced.state === "FAILED") {
        throw new HttpException((raced.response ?? { message: "이전 동기화 요청이 실패했습니다." }) as any, raced.statusCode ?? 500);
      }
      throw new ServiceUnavailableException("동일한 동기화 작업이 처리 중입니다. 잠시 후 다시 시도하십시오.");
    }
  }

  private async complete(key: string, result: any, statusCode: number) {
    const response = JSON.parse(JSON.stringify(result ?? null));
    await this.db.idempotencyRecord.update({
      where: { key },
      data: { state: "COMPLETED", statusCode, response }
    });
  }

  private async fail(key: string, error: any) {
    const statusCode = Number(error?.status ?? 500);
    if (statusCode === 401) {
      // Expired sessions must be allowed to retry the same queued operation after login.
      await this.db.idempotencyRecord.deleteMany({ where: { key, state: "PROCESSING" } });
      return;
    }
    const response = JSON.parse(JSON.stringify({ message: error?.message ?? "요청 처리에 실패했습니다." }));
    await this.db.idempotencyRecord.updateMany({
      where: { key, state: "PROCESSING" },
      data: { state: "FAILED", statusCode, response }
    });
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const method = String(req.method ?? "").toUpperCase();
    const key = String(req.headers?.["idempotency-key"] ?? "").trim();
    if (!key || !["POST", "PUT", "PATCH", "DELETE"].includes(method) || String(req.path ?? "").startsWith("/api/auth")) {
      return next.handle();
    }
    if (key.length > 128) throw new ConflictException("동기화 작업 키가 너무 깁니다.");

    const response = context.switchToHttp().getResponse();
    return from(this.reserve(req, key)).pipe(
      mergeMap(({ record, replay }) => {
        if (replay) {
          if (record.statusCode) response.status(record.statusCode);
          return of(record.response);
        }
        return next.handle().pipe(
          mergeMap(result => from(this.complete(key, result, response.statusCode)).pipe(mergeMap(() => of(result)))),
          catchError(error => from(this.fail(key, error)).pipe(mergeMap(() => throwError(() => error))))
        );
      })
    );
  }
}
