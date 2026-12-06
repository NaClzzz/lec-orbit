import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RosterModule } from '../roster/roster.module.js';
import { MemberBusySnapshotEntity } from './entities/member-busy-snapshot.entity.js';
import { StudioCalendarEventEntity } from './entities/studio-calendar-event.entity.js';
import { StudioCalendarController } from './studio-calendar.controller.js';
import { StudioCalendarService } from './studio-calendar.service.js';

import { CalendarOccurrenceEntity } from './entities/calendar-occurrence.entity.js';
import { CalendarOccurrenceService } from './calendar-occurrence.service.js';
import { NotificationEntity } from '../notifications/entities/notification.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([StudioCalendarEventEntity, MemberBusySnapshotEntity, CalendarOccurrenceEntity, NotificationEntity]),
    RosterModule,
  ],
  controllers: [StudioCalendarController],
  providers: [StudioCalendarService, CalendarOccurrenceService],
  exports: [StudioCalendarService],
})
export class StudioCalendarModule {}
