import { ConflictException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join } from "node:path";

export type CachedActor = {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  status: string;
  roles: string[];
  departmentId: string | null;
  teamId: string | null;
};
export type CachedSession = {
  actor: CachedActor;
  token: string;
  expiresAt: string;
  idleExpiresAt: string;
};
type QueueItem = {
  id: string;
  idempotencyKey: string;
  requestHash: string;
  userId: string;
  token: string;
  path: string;
  method: "POST";
  body: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  status: "PENDING" | "COMPLETED" | "CONFLICT";
  lastError?: string;
  completedAt?: string;
};
type State = {
  version: 1;
  sessions: Record<string, CachedSession>;
  outbox: QueueItem[];
  conflicts: QueueItem[];
};

@Injectable()
export class JsonFallbackStore {
  private tail: Promise<void> = Promise.resolve();
  private readonly filePath = join(process.env.STORAGE_DIR ?? "./storage", "json-fallback", "state.enc");

  isEnabled() {
    return /^[a-f0-9]{64}$/i.test(process.env.JSON_FALLBACK_ENCRYPTION_KEY ?? "");
  }

  private key() {
    const raw = process.env.JSON_FALLBACK_ENCRYPTION_KEY ?? "";
    if (!/^[a-f0-9]{64}$/i.test(raw)) {
      throw new ServiceUnavailableException("서버 JSON 오프라인 저장소 암호화 키가 설정되지 않았습니다.");
    }
    return Buffer.from(raw, "hex");
  }

  private async serial<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await work(); } finally { release(); }
  }

  private empty(): State {
    return { version: 1, sessions: {}, outbox: [], conflicts: [] };
  }

  private async readState(): Promise<State> {
    try {
      const envelope = JSON.parse(await readFile(this.filePath, "utf8")) as { iv: string; tag: string; data: string };
      const decipher = createDecipheriv("aes-256-gcm", this.key(), Buffer.from(envelope.iv, "hex"));
      decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
      const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
      const parsed = JSON.parse(plain) as State;
      if (parsed.version !== 1 || !parsed.sessions || !Array.isArray(parsed.outbox) || !Array.isArray(parsed.conflicts)) return this.empty();
      return parsed;
    } catch (error: any) {
      if (error?.code === "ENOENT") return this.empty();
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException("서버 JSON 오프라인 저장소를 읽을 수 없습니다.");
    }
  }

  private async writeState(state: State) {
    const directory = join(process.env.STORAGE_DIR ?? "./storage", "json-fallback");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
    const envelope = JSON.stringify({ iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: encrypted.toString("base64") });
    const temporary = this.filePath + "." + randomBytes(8).toString("hex") + ".tmp";
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(envelope, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, this.filePath);
    try {
      const directoryHandle = await open(directory, "r");
      try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
    } catch { /* Directory fsync is not supported on every filesystem. */ }
  }

  private tokenHash(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }

  async cacheSession(token: string, session: CachedSession) {
    if (!this.isEnabled()) return;
    await this.serial(async () => {
      const state = await this.readState();
      const now = Date.now();
      for (const [hash, cached] of Object.entries(state.sessions)) {
        if (Date.parse(cached.expiresAt) <= now || Date.parse(cached.idleExpiresAt) <= now) delete state.sessions[hash];
      }
      state.sessions[this.tokenHash(token)] = session;
      await this.writeState(state);
    });
  }

  async getSession(token: string): Promise<CachedSession | null> {
    if (!this.isEnabled()) return null;
    return this.serial(async () => {
      const state = await this.readState();
      return state.sessions[this.tokenHash(token)] ?? null;
    });
  }

  async removeSession(token: string) {
    if (!this.isEnabled()) return;
    await this.serial(async () => {
      const state = await this.readState();
      delete state.sessions[this.tokenHash(token)];
      await this.writeState(state);
    });
  }

  async removeUserSessions(userId: string) {
    if (!this.isEnabled()) return;
    await this.serial(async () => {
      const state = await this.readState();
      for (const [hash, session] of Object.entries(state.sessions)) {
        if (session.actor.id === userId) delete state.sessions[hash];
      }
      await this.writeState(state);
    });
  }

  async enqueue(input: Omit<QueueItem, "id" | "requestHash" | "createdAt" | "attempts" | "status">) {
    if (!this.isEnabled()) throw new ServiceUnavailableException("JSON 오프라인 저장소가 비활성화되어 있습니다.");
    return this.serial(async () => {
      const state = await this.readState();
      const requestHash = createHash("sha256").update(JSON.stringify({ userId: input.userId, path: input.path, method: input.method, body: input.body })).digest("hex");
      const duplicate = state.outbox.find(x => x.idempotencyKey === input.idempotencyKey) ??
        state.conflicts.find(x => x.idempotencyKey === input.idempotencyKey);
      if (duplicate) {
        if (duplicate.requestHash !== requestHash) throw new ConflictException("동일한 오프라인 작업 키에 다른 요청이 전달되었습니다.");
        return { id: duplicate.id, duplicate: true };
      }
      if (state.outbox.length >= 10_000) throw new ServiceUnavailableException("서버 JSON Outbox 용량 한도에 도달했습니다.");
      const item: QueueItem = {
        ...input,
        requestHash,
        id: randomBytes(16).toString("hex"),
        createdAt: new Date().toISOString(),
        attempts: 0,
        status: "PENDING"
      };
      state.outbox.push(item);
      await this.writeState(state);
      return { id: item.id, duplicate: false };
    });
  }

  async pending(): Promise<QueueItem[]> {
    if (!this.isEnabled()) return [];
    return this.serial(async () => (await this.readState()).outbox.filter(x => x.status === "PENDING"));
  }

  async finish(id: string, result: { ok: boolean; error?: string; attempts?: number }) {
    if (!this.isEnabled()) return;
    await this.serial(async () => {
      const state = await this.readState();
      const index = state.outbox.findIndex(x => x.id === id);
      if (index < 0) return;
      const [item] = state.outbox.splice(index, 1);
      item.attempts = result.attempts ?? item.attempts + 1;
      if (result.ok) {
        item.status = "COMPLETED";
        item.completedAt = new Date().toISOString();
      } else {
        item.status = "CONFLICT";
        item.lastError = (result.error ?? "동기화 실패").slice(0, 500);
        state.conflicts.push(item);
        if (state.conflicts.length > 10_000) state.conflicts.splice(0, state.conflicts.length - 10_000);
      }
      await this.writeState(state);
    });
  }

  async adminSnapshot() {
    if (!this.isEnabled()) return { enabled: false, pending: [], conflicts: [] };
    return this.serial(async () => {
      const state = await this.readState();
      const safe = (item: QueueItem) => ({
        id: item.id,
        idempotencyKey: item.idempotencyKey,
        userId: item.userId,
        path: item.path,
        createdAt: item.createdAt,
        attempts: item.attempts,
        status: item.status,
        lastError: item.lastError,
        completedAt: item.completedAt
      });
      return { enabled: true, pending: state.outbox.map(safe), conflicts: state.conflicts.map(safe) };
    });
  }

  async stats() {
    if (!this.isEnabled()) return { enabled: false, pending: 0, conflicts: 0 };
    return this.serial(async () => {
      const state = await this.readState();
      return { enabled: true, pending: state.outbox.length, conflicts: state.conflicts.length };
    });
  }
}
