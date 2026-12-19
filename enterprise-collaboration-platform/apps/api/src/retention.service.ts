import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { randomBytes } from "node:crypto";
import { PrismaService } from "./prisma.service";

@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);
  constructor(private readonly db: PrismaService) {}

  @Cron("0 15 3 * * *")
  async applyRetentionPolicies() {
    if (!(await this.db.databaseAvailable())) return;
    const sixMonths = new Date(); sixMonths.setMonth(sixMonths.getMonth() - 6);
    const oneYear = new Date(); oneYear.setFullYear(oneYear.getFullYear() - 1);
    try {
      const [general, privacy, errors, withdrawn] = await Promise.all([
        this.db.auditLog.deleteMany({ where: { retentionClass: "GENERAL", createdAt: { lt: sixMonths } } }),
        this.db.auditLog.deleteMany({ where: { retentionClass: "PERSONAL_DATA_ACCESS", createdAt: { lt: oneYear } } }),
        this.db.systemErrorLog.deleteMany({ where: { createdAt: { lt: sixMonths } } }),
        this.db.user.findMany({ where: { status: "WITHDRAWN", withdrawnAt: { lt: sixMonths }, withdrawnAnonymizedAt: null }, select: { id: true } })
      ]);
      for (const user of withdrawn) {
        const suffix = randomBytes(5).toString("hex");
        const authoredContent = await Promise.all([
          this.db.memo.count({ where: { authorId: user.id } }),
          this.db.memoOpinion.count({ where: { authorId: user.id } }),
          this.db.approvalDocument.count({ where: { authorId: user.id } }),
          this.db.approvalHistory.count({ where: { actorId: user.id } }),
          this.db.approvalLine.count({ where: { approverId: user.id } }),
          this.db.chatMessage.count({ where: { senderId: user.id } }),
          this.db.calendarEvent.count({ where: { ownerId: user.id } }),
          this.db.calendarParticipant.count({ where: { userId: user.id } }),
          this.db.memoRecipient.count({ where: { userId: user.id } }),
          this.db.chatMember.count({ where: { userId: user.id } }),
          this.db.teamMember.count({ where: { userId: user.id } }),
          this.db.notification.count({ where: { userId: user.id } }),
          this.db.auditLog.count({ where: { actorUserId: user.id } }),
          this.db.memoForward.count({ where: { OR: [{ fromUserId: user.id }, { toUserId: user.id }] } })
        ]);
        const preserveAuthorName = authoredContent.some(count => count > 0);
        await this.db.$transaction(async tx => {
          await tx.user.update({ where: { id: user.id }, data: {
            username: `withdrawn_${user.id}_${suffix}`,
            email: null,
            phone: null,
            displayName: preserveAuthorName ? undefined : "탈퇴 회원",
            withdrawnAnonymizedAt: new Date(),
            passwordHash: randomBytes(48).toString("hex"),
            failedLoginAttempts: 0,
            lockedAt: null
          }});
          await tx.verificationChallenge.deleteMany({ where: { userId: user.id } });
          await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
        });
      }
      this.logger.log(`Retention completed: general=${general.count}, personalAccess=${privacy.count}, errors=${errors.count}, anonymizedAccounts=${withdrawn.length}`);
    } catch (error: any) {
      this.logger.error(`Retention job failed: ${error?.message ?? "unknown"}`);
    }
  }
}
