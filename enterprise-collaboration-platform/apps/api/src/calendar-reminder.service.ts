import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "./prisma.service";

@Injectable()
export class CalendarReminderService {
  private readonly logger = new Logger(CalendarReminderService.name);
  constructor(private readonly db: PrismaService) {}
  @Cron(CronExpression.EVERY_MINUTE)
  async sendUpcomingReminders() {
    const now = new Date();
    const until = new Date(now.getTime() + 15 * 60 * 1000);
    const events = await this.db.calendarEvent.findMany({
      where: { startsAt: { gt: now, lte: until } },
      include: { participants: true }
    });
    for (const event of events) {
      const ids = [...new Set([event.ownerId, ...event.participants.map(p => p.userId)])];
      for (const userId of ids) {
        try {
          await this.db.calendarReminder.create({ data: { eventId: event.id, userId } });
          await this.db.notification.create({ data: {
            userId, type: "CALENDAR", title: "일정 시작 알림",
            body: `${event.title} 일정이 15분 이내에 시작됩니다.`,
            targetType: "calendar_event", targetId: String(event.id)
          }});
        } catch (error: any) {
          if (error?.code !== "P2002") this.logger.error("Calendar reminder failed", error?.stack);
        }
      }
    }
  }
}