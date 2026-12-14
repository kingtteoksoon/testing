import { PrismaClient } from "@prisma/client";
import { randomBytes, scryptSync } from "crypto";

const db = new PrismaClient();
const hashPassword = (value: string) => {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(value, salt, 64).toString("hex");
};
async function provision(username: string | undefined, password: string | undefined, displayName: string, roleCode: "SUPER_ADMIN" | "SERVER_ADMIN") {
  if (!username || !password) return;
  if (password.length < 14) throw new Error(`${roleCode} bootstrap password must be at least 14 characters.`);
  const role = await db.role.upsert({ where: { code: roleCode }, create: { code: roleCode, name: roleCode === "SERVER_ADMIN" ? "서버 관리자" : "최고 관리자" }, update: {} });
  const user = await db.user.upsert({
    where: { username },
    create: { username, displayName, passwordHash: hashPassword(password), status: "APPROVED" },
    update: { status: "APPROVED" }
  });
  await db.userRole.upsert({ where: { userId_roleId: { userId: user.id, roleId: role.id } }, create: { userId: user.id, roleId: role.id }, update: {} });
}
async function main() {
  for (const [code,name] of [["MEMBER","일반 회원"],["COMPANY_ADMIN","기업 관리자"],["DEPARTMENT_HEAD","부서장"],["TEAM_LEADER","팀장"],["SUPER_ADMIN","최고 관리자"],["SERVER_ADMIN","서버 관리자"]] as const) {
    await db.role.upsert({ where: { code }, create: { code, name }, update: { name } });
  }
  await provision(process.env.BOOTSTRAP_ADMIN_USERNAME, process.env.BOOTSTRAP_ADMIN_PASSWORD, process.env.BOOTSTRAP_ADMIN_NAME ?? "최고 관리자", "SUPER_ADMIN");
  await provision(process.env.BOOTSTRAP_SERVER_ADMIN_USERNAME, process.env.BOOTSTRAP_SERVER_ADMIN_PASSWORD, "서버 관리자", "SERVER_ADMIN");
  for (const name of ["일반 기안서","구매 요청서","업무 협조 요청서"]) {
    await db.approvalTemplate.upsert({ where: { id: BigInt(0) }, create: { name }, update: {} }).catch(async () => {
      if (!(await db.approvalTemplate.findFirst({ where: { name } }))) await db.approvalTemplate.create({ data: { name } });
    });
  }
}
main().finally(async () => db.$disconnect());