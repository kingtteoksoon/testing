import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const base = process.env.API_BASE_URL ?? "http://127.0.0.1:4000";
const adminUsername = process.env.BOOTSTRAP_ADMIN_USERNAME;
const adminPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD;
if (!adminUsername || !adminPassword) throw new Error("Bootstrap administrator credentials are required.");

async function request(path, { method = "GET", body, cookie, ip } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  if (ip) headers["X-Forwarded-For"] = ip;
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}
function assert(condition, message) { if (!condition) throw new Error(message); }
async function login(username, password, ip) {
  const { response, payload } = await request("/api/auth/login", { method: "POST", body: { username, password }, ip });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  return { response, payload, cookie };
}
async function registerAndApprove(adminCookie, displayName, phone) {
  const username = "ci_" + randomUUID().replaceAll("-", "").slice(0, 18);
  const password = "Nexora-CI-Passphrase-2026!";
  const created = await request("/api/auth/register", { method: "POST", cookie: adminCookie, body: { username, password, displayName, ...(phone ? { phone } : {}) } });
  assert(created.response.ok, "Test account registration failed: " + JSON.stringify(created.payload));
  const approved = await request("/api/users/" + created.payload.id + "/status", { method: "PUT", cookie: adminCookie, body: { status: "APPROVED" } });
  assert(approved.response.ok, "Test account approval failed: " + JSON.stringify(approved.payload));
  return { username, password, id: String(created.payload.id), displayName };
}

const admin = await login(adminUsername, adminPassword, "192.0.2.10");
assert(admin.response.ok && admin.cookie, "Bootstrap administrator login failed: " + JSON.stringify(admin.payload));

// Verify 5-failure lockout and that a correct password cannot bypass the lock.
const locked = await registerAndApprove(admin.cookie, "NEXORA Lockout Test");
for (let attempt = 1; attempt <= 5; attempt++) {
  const result = await login(locked.username, "wrong-password", `198.51.100.${attempt}`);
  assert(result.response.status === (attempt === 5 ? 423 : 401), `Unexpected lockout status on attempt ${attempt}: ${result.response.status}`);
}
const lockedCorrect = await login(locked.username, locked.password, "203.0.113.20");
assert(lockedCorrect.response.status === 423, "Correct password bypassed account lock.");

// Verify phone OTP recovery unlocks the account and the verification artifacts are single-use.
const smsPhone = "+8210" + randomUUID().replaceAll("-", "").slice(0, 8);
const recoveryUser = await registerAndApprove(admin.cookie, "NEXORA OTP Recovery Test", smsPhone);
let deliveredCode = "";
const smsServer = createServer((req, res) => {
  let raw = "";
  req.on("data", chunk => { raw += chunk; });
  req.on("end", () => {
    if (req.url !== "/sms" || req.headers.authorization !== "Bearer ci-sms-token") {
      res.writeHead(403); res.end("forbidden"); return;
    }
    try {
      const payload = JSON.parse(raw);
      deliveredCode = String(payload.message ?? "").match(/\d{6}/)?.[0] ?? "";
      res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true }));
    } catch {
      res.writeHead(400); res.end("bad request");
    }
  });
});
await new Promise((resolve, reject) => {
  smsServer.once("error", reject);
  smsServer.listen(4500, "0.0.0.0", resolve);
});
try {
  const challenge = await request("/api/auth/recovery/request", { method: "POST", body: { username: recoveryUser.username, channel: "PHONE" } });
  assert(challenge.response.ok && challenge.payload.challengeId, "Phone OTP request failed: " + JSON.stringify(challenge.payload));
  for (let i = 0; i < 20 && !deliveredCode; i++) await new Promise(resolve => setTimeout(resolve, 250));
  assert(/^\d{6}$/.test(deliveredCode), "SMS adapter did not receive a six-digit OTP.");
  const verified = await request("/api/auth/recovery/verify", { method: "POST", body: { challengeId: challenge.payload.challengeId, code: deliveredCode } });
  assert(verified.response.ok && verified.payload.resetToken, "OTP verification failed: " + JSON.stringify(verified.payload));
  const newPassword = "Nexora-Unlocked-Password-2026!";
  const reset = await request("/api/auth/recovery/reset", { method: "POST", body: { resetToken: verified.payload.resetToken, password: newPassword } });
  assert(reset.response.ok, "Password reset failed: " + JSON.stringify(reset.payload));
  const unlockedLogin = await login(recoveryUser.username, newPassword, "203.0.113.22");
  assert(unlockedLogin.response.ok, "Password reset did not unlock the account.");
  const reusedOtp = await request("/api/auth/recovery/verify", { method: "POST", body: { challengeId: challenge.payload.challengeId, code: deliveredCode } });
  assert(reusedOtp.response.status === 400, "OTP challenge was reusable.");
  const reusedToken = await request("/api/auth/recovery/reset", { method: "POST", body: { resetToken: verified.payload.resetToken, password: "Another-Nexora-Password-2026!" } });
  assert(reusedToken.response.status === 400, "Password reset token was reusable.");
} finally {
  await new Promise(resolve => smsServer.close(resolve));
}

// Verify authored records survive withdrawal and author display names cannot be changed afterward.
const author = await registerAndApprove(admin.cookie, "NEXORA Author Snapshot");
const authorLogin = await login(author.username, author.password, "203.0.113.21");
assert(authorLogin.response.ok && authorLogin.cookie, "Author test account login failed.");
const authoredTitle = "NEXORA_AUTHOR_RETENTION_" + randomUUID();
const authored = await request("/api/memos", {
  method: "POST",
  cookie: authorLogin.cookie,
  body: { title: authoredTitle, content: "CI verifies author preservation after account withdrawal.", recipientIds: [String(admin.payload.id)] }
});
assert(authored.response.ok, "Author memo creation failed: " + JSON.stringify(authored.payload));
const rename = await request("/api/users/me/profile", { method: "PUT", cookie: authorLogin.cookie, body: { displayName: "Changed Author Name" } });
assert(rename.response.status === 400, "Display name changed after authored content was created.");
const withdrawn = await request("/api/auth/account", { method: "DELETE", cookie: authorLogin.cookie, body: { password: author.password } });
assert(withdrawn.response.ok, "Account withdrawal failed: " + JSON.stringify(withdrawn.payload));
const afterWithdrawal = await request("/api/memos?box=all", { cookie: admin.cookie });
const retainedMemo = afterWithdrawal.payload.find(x => x.title === authoredTitle);
assert(retainedMemo && retainedMemo.author?.displayName === author.displayName, "Authored record or original author display was not preserved.");

// Verify encrypted server JSON Outbox accepts a memo while SQL is unavailable and replays it after recovery.
const offlineTitle = "NEXORA_SERVER_JSON_OUTBOX_" + randomUUID();
execFileSync("docker", ["compose", "stop", "mysql"], { stdio: "inherit" });
let disconnected = false;
try {
  for (let i = 0; i < 40; i++) {
    const health = await request("/api/health");
    if (health.response.ok && health.payload.database === "disconnected") { disconnected = true; break; }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert(disconnected, "API did not enter disconnected SQL state.");
  const queued = await request("/api/offline/outbox", {
    method: "POST",
    cookie: admin.cookie,
    body: {
      path: "/api/memos",
      method: "POST",
      body: { title: offlineTitle, content: "Persisted in encrypted server JSON Outbox.", recipientIds: [] },
      idempotencyKey: randomUUID()
    }
  });
  assert(queued.response.ok && queued.payload.queued, "Server JSON Outbox did not accept the offline memo: " + JSON.stringify(queued.payload));
} finally {
  execFileSync("docker", ["compose", "start", "mysql"], { stdio: "inherit" });
}

let replayed = false;
for (let i = 0; i < 90; i++) {
  const health = await request("/api/health");
  if (health.response.ok && health.payload.database === "connected" && health.payload.serverOutbox?.pending === 0) {
    const list = await request("/api/memos?box=all", { cookie: admin.cookie });
    if (list.response.ok && list.payload.some(x => x.title === offlineTitle)) { replayed = true; break; }
  }
  await new Promise(resolve => setTimeout(resolve, 2000));
}
assert(replayed, "Server JSON Outbox did not replay its memo after MySQL recovery.");
console.log("NEXORA security smoke tests passed: lockout, author preservation, withdrawal, encrypted JSON Outbox recovery.");
