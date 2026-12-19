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
const healthAtStart = await request("/api/health");
if (process.env.EXPECTED_STORAGE_MODE) assert(healthAtStart.payload.database === process.env.EXPECTED_STORAGE_MODE, "Unexpected storage mode: " + JSON.stringify(healthAtStart.payload));
let migrationSentinelId = null;
if (process.env.MIGRATION_SENTINEL_TITLE) {
  const sentinel = await request("/api/memos", { method: "POST", cookie: admin.cookie, body: { title: process.env.MIGRATION_SENTINEL_TITLE, content: "JSON to SQL migration sentinel", recipientIds: [] } });
  assert(sentinel.response.ok, "Could not create JSON migration sentinel: " + JSON.stringify(sentinel.payload));
  migrationSentinelId = String(sentinel.payload.id);
}
if (process.env.EXPECT_MIGRATION_SENTINEL_TITLE) {
  const memos = await request("/api/memos?box=all", { cookie: admin.cookie });
  const sentinel = memos.payload.find(x => x.title === process.env.EXPECT_MIGRATION_SENTINEL_TITLE);
  assert(memos.response.ok && sentinel, "JSON migration sentinel was not present after SQL migration.");
  migrationSentinelId = String(sentinel.id);
}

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
let recoveryCookie = "";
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
  assert(unlockedLogin.response.ok && unlockedLogin.cookie, "Password reset did not unlock the account.");
  recoveryCookie = unlockedLogin.cookie;
  const reusedOtp = await request("/api/auth/recovery/verify", { method: "POST", body: { challengeId: challenge.payload.challengeId, code: deliveredCode } });
  assert(reusedOtp.response.status === 400, "OTP challenge was reusable.");
  const reusedToken = await request("/api/auth/recovery/reset", { method: "POST", body: { resetToken: verified.payload.resetToken, password: "Another-Nexora-Password-2026!" } });
  assert(reusedToken.response.status === 400, "Password reset token was reusable.");
} finally {
  await new Promise(resolve => smsServer.close(resolve));
}


  // Organization and team membership persistence.
  const department = await request("/api/departments", { method: "POST", cookie: admin.cookie, body: { name: "NEXORA CI Department " + randomUUID().slice(0, 8) } });
  assert(department.response.ok, "JSON department create failed: " + JSON.stringify(department.payload));
  const team = await request("/api/teams", { method: "POST", cookie: admin.cookie, body: { name: "NEXORA CI Team", departmentId: String(department.payload.id) } });
  assert(team.response.ok, "JSON team create failed: " + JSON.stringify(team.payload));
  const teamMember = await request("/api/teams/" + team.payload.id + "/members", { method: "POST", cookie: admin.cookie, body: { userIds: [recoveryUser.id] } });
  assert(teamMember.response.ok, "JSON team membership failed: " + JSON.stringify(teamMember.payload));
  const organization = await request("/api/organization", { cookie: admin.cookie });
  assert(organization.response.ok && organization.payload.some(x => String(x.id) === String(department.payload.id)), "Organization relations were not returned.");

  // Memo forwarding, opinions, and filesystem attachments.
  assert(migrationSentinelId, "Migration sentinel ID is unavailable for workflow tests.");
  const forwarded = await request("/api/memos/" + migrationSentinelId + "/forward", { method: "POST", cookie: admin.cookie, body: { userId: recoveryUser.id } });
  assert(forwarded.response.ok, "Memo forwarding failed: " + JSON.stringify(forwarded.payload));
  const opinion = await request("/api/memos/" + migrationSentinelId + "/opinions", { method: "POST", cookie: admin.cookie, body: { content: "JSON adapter opinion test" } });
  assert(opinion.response.ok, "Memo opinion creation failed: " + JSON.stringify(opinion.payload));
  const memoForm = new FormData();
  memoForm.append("file", new Blob(["NEXORA JSON memo attachment"], { type: "text/plain" }), "memo-test.txt");
  const memoFileResponse = await fetch(base + "/api/memos/" + migrationSentinelId + "/files", { method: "POST", headers: { Cookie: admin.cookie }, body: memoForm, signal: AbortSignal.timeout(20000) });
  assert(memoFileResponse.ok, "Memo file upload failed: " + await memoFileResponse.text());

  // Approval creation, sequential action, and history.
  const approval = await request("/api/approvals", { method: "POST", cookie: admin.cookie, body: { title: "NEXORA JSON Approval", content: "Approval adapter test", approverIds: [recoveryUser.id] } });
  assert(approval.response.ok && approval.payload.lines?.length === 1, "Approval creation failed: " + JSON.stringify(approval.payload));
  const submitted = await request("/api/approvals/" + approval.payload.id + "/submit", { method: "POST", cookie: admin.cookie });
  assert(submitted.response.ok, "Approval submit failed: " + JSON.stringify(submitted.payload));
  const acted = await request("/api/approvals/" + approval.payload.id + "/act", { method: "POST", cookie: recoveryCookie, body: { action: "APPROVE" } });
  assert(acted.response.ok, "Approval action failed: " + JSON.stringify(acted.payload));
  const history = await request("/api/approvals/" + approval.payload.id + "/history", { cookie: recoveryCookie });
  assert(history.response.ok && history.payload.some(x => x.action === "APPROVE"), "Approval history was not persisted.");

  // Chat, read state, chat attachments, calendar, notifications, and search.
  const chat = await request("/api/chats", { method: "POST", cookie: admin.cookie, body: { name: "NEXORA JSON Chat", userIds: [recoveryUser.id] } });
  assert(chat.response.ok, "Chat creation failed: " + JSON.stringify(chat.payload));
  const message = await request("/api/chats/" + chat.payload.id + "/messages", { method: "POST", cookie: admin.cookie, body: { content: "NEXORA JSON chat message" } });
  assert(message.response.ok, "Chat message failed: " + JSON.stringify(message.payload));
  const chatMessages = await request("/api/chats/" + chat.payload.id + "/messages", { cookie: recoveryCookie });
  assert(chatMessages.response.ok && chatMessages.payload.some(x => x.content === "NEXORA JSON chat message"), "Chat messages or read state failed.");
  const chatForm = new FormData();
  chatForm.append("file", new Blob(["NEXORA JSON chat attachment"], { type: "text/plain" }), "chat-test.txt");
  const chatFileResponse = await fetch(base + "/api/chats/" + chat.payload.id + "/files", { method: "POST", headers: { Cookie: admin.cookie }, body: chatForm, signal: AbortSignal.timeout(20000) });
  assert(chatFileResponse.ok, "Chat file upload failed: " + await chatFileResponse.text());
  const startsAt = new Date(Date.now() + 60 * 60 * 1000);
  const endsAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const event = await request("/api/calendar", { method: "POST", cookie: admin.cookie, body: { title: "NEXORA JSON Calendar", startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), participantIds: [recoveryUser.id] } });
  assert(event.response.ok, "Calendar event creation failed: " + JSON.stringify(event.payload));
  const calendar = await request("/api/calendar", { cookie: recoveryCookie });
  assert(calendar.response.ok && calendar.payload.some(x => String(x.id) === String(event.payload.id)), "Calendar participant relation was not persisted.");
  const notifications = await request("/api/notifications", { cookie: recoveryCookie });
  assert(notifications.response.ok && notifications.payload.length > 0, "Notifications were not persisted.");
  const readAll = await request("/api/notifications/read-all", { method: "PUT", cookie: recoveryCookie });
  assert(readAll.response.ok, "Notification read state failed.");
  const search = await request("/api/search?q=NEXORA", { cookie: admin.cookie });
  assert(search.response.ok && search.payload.memos.length > 0 && search.payload.approvals.length > 0, "Global search failed.");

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


// Verify JSON-mode backup creation, download, and restore before SQL migration.
if (process.env.EXPECTED_STORAGE_MODE === "json" && process.env.BOOTSTRAP_SERVER_ADMIN_USERNAME && process.env.BOOTSTRAP_SERVER_ADMIN_PASSWORD) {
  const serverAdmin = await login(process.env.BOOTSTRAP_SERVER_ADMIN_USERNAME, process.env.BOOTSTRAP_SERVER_ADMIN_PASSWORD, "192.0.2.11");
  assert(serverAdmin.response.ok && serverAdmin.cookie, "Bootstrap server administrator login failed.");
  const backup = await request("/api/admin/backups", { method: "POST", cookie: serverAdmin.cookie });
  assert(backup.response.ok && backup.payload.status === "COMPLETED" && backup.payload.storage === "json", "JSON backup failed: " + JSON.stringify(backup.payload));
  const download = await fetch(base + "/api/admin/backups/" + backup.payload.id + "/download", { headers: { Cookie: serverAdmin.cookie }, signal: AbortSignal.timeout(20000) });
  assert(download.ok && Number(download.headers.get("content-length") ?? "0") > 0, "JSON backup archive could not be downloaded.");
  const restored = await request("/api/admin/backups/" + backup.payload.id + "/restore", { method: "POST", cookie: serverAdmin.cookie, body: { confirm: "RESTORE_DATABASE" } });
  assert(restored.response.ok && restored.payload.restored === true, "JSON backup restore failed: " + JSON.stringify(restored.payload));
  const afterRestore = await request("/api/memos?box=all", { cookie: admin.cookie });
  assert(afterRestore.response.ok && afterRestore.payload.some(x => x.title === (process.env.MIGRATION_SENTINEL_TITLE ?? process.env.EXPECT_MIGRATION_SENTINEL_TITLE)), "JSON backup restore did not preserve the migration sentinel: " + JSON.stringify(afterRestore.payload));
}
if (process.env.EXPECTED_STORAGE_MODE === "mysql" && process.env.BOOTSTRAP_SERVER_ADMIN_USERNAME && process.env.BOOTSTRAP_SERVER_ADMIN_PASSWORD) {
  const serverAdmin = await login(process.env.BOOTSTRAP_SERVER_ADMIN_USERNAME, process.env.BOOTSTRAP_SERVER_ADMIN_PASSWORD, "192.0.2.12");
  assert(serverAdmin.response.ok && serverAdmin.cookie, "Server administrator login failed after migration.");
  const backups = await request("/api/admin/backups", { cookie: serverAdmin.cookie });
  assert(backups.response.ok && backups.payload.some(x => String(x.filename).startsWith("ecp-json-")), "JSON backup metadata was not migrated to MySQL.");
}

console.log("NEXORA security smoke tests passed: storage mode, lockout, OTP recovery, author preservation and data retention.");
