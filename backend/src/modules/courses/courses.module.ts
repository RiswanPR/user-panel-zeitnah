import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';
import { HlsService } from './hls.service';
import { Course, CourseSchema } from './schemas/course.schema';
import { User, UserSchema } from '../auth/schemas/user.schema';
import {
  ActiveStream,
  ActiveStreamSchema,
} from './schemas/active-stream.schema';
import {
  CourseEnquiry,
  CourseEnquirySchema,
} from './schemas/course-enquiry.schema';
import { AwsModule } from '../../common/aws/aws.module';
import { EmailModule } from '../../common/email/email.module';

@Module({
  imports: [
    AwsModule,
    EmailModule,
    MongooseModule.forFeature([
      {
        name: Course.name,
        schema: CourseSchema,
      },
      {
        name: User.name,
        schema: UserSchema,
      },
      {
        name: ActiveStream.name,
        schema: ActiveStreamSchema,
      },
      {
        name: CourseEnquiry.name,
        schema: CourseEnquirySchema,
      },
    ]),
  ],
  controllers: [CoursesController],
  providers: [CoursesService, HlsService],
  exports: [CoursesService],
})
export class CoursesModule {}
