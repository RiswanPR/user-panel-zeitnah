import { Module, forwardRef } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { NotificationsGateway } from './notifications.gateway';
import { Notification, NotificationSchema } from './notification.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './notification-preference.schema';
import { User, UserSchema } from '../auth/schemas/user.schema';
import {
  Announcement,
  AnnouncementSchema,
} from '../announcements/schemas/announcement.schema';
import {
  PlatformAnnouncement,
  PlatformAnnouncementSchema,
} from '../announcements/platform-announcement.schema';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { AnnouncementsModule } from '../announcements/announcements.module';
import { resolveJwtSecrets } from '../auth/jwt-secrets.util';

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: resolveJwtSecrets().accessSecret,
        signOptions: { algorithm: 'HS256' },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Notification.name, schema: NotificationSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: Announcement.name, schema: AnnouncementSchema },
      { name: PlatformAnnouncement.name, schema: PlatformAnnouncementSchema },
    ]),
    forwardRef(() => AnnouncementsModule),
  ],
  controllers: [NotificationsController],
  providers: [NotificationsGateway, NotificationsService],
  exports: [NotificationsGateway, NotificationsService, MongooseModule],
})
export class NotificationsModule {}
