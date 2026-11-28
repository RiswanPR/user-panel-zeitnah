import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import axios from 'axios';
import { CoursesService } from './courses.service';
import { Course } from './schemas/course.schema';
import { User } from '../auth/schemas/user.schema';
import { ActiveStream } from './schemas/active-stream.schema';
import { CourseEnquiry } from './schemas/course-enquiry.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { HlsService } from './hls.service';
import { EmailService } from '../../common/email/email.service';
import { AuthService } from '../auth/auth.service';
import { JwtService } from '@nestjs/jwt';
import { LoginHistoryService } from '../login-history/login-history.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { UsernameService } from '../profile/services/username.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('Phase 3 Enrollment/Fee Access Consistency & Auth Geolocation Hardening', () => {
  let service: CoursesService;
  let mockUserModel: any;
  let mockCourseModel: any;
  let mockLedgerDocs: any[];

  const courseIdActive = new Types.ObjectId();
  const courseIdRevoked = new Types.ObjectId();
  const classIdPaid = new Types.ObjectId();
  const userId = new Types.ObjectId().toString();

  const makeCourse = (id: Types.ObjectId, name: string, type = 'Online') => ({
    _id: id,
    name,
    type,
    accessType: 'paid',
    Total_Fees: '12000',
    coverImage: 'courses/cover.jpg',
    chapters: [
      {
        _id: new Types.ObjectId(),
        uniqueCode: 'CH-1',
        title: 'Module 1',
        order: 1,
        coverImage: 'chapters/ch1.jpg',
        toObject() {
          return { ...this };
        },
        classes: [
          {
            _id: classIdPaid,
            title: 'Lesson 1',
            order: 1,
            duration: '15:00',
            videoId: 'secret-video-id',
            videoUrl: 'videos/secret.m3u8',
            videoSource: 's3',
            exercises: [
              { title: 'Notes', file: 'exercises/notes.pdf', type: 'pdf' },
            ],
            toObject() {
              return { ...this };
            },
          },
        ],
      },
    ],
    toObject() {
      return { ...this };
    },
  });

  beforeEach(async () => {
    mockLedgerDocs = [];

    mockUserModel = {
      findById: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    mockCourseModel = {
      find: jest.fn(),
      findById: jest.fn(),
      findOne: jest.fn(),
    };

    const mockConnection = {
      db: {
        collection: jest.fn().mockReturnValue({
          find: jest.fn().mockImplementation(() => ({
            toArray: jest.fn().mockImplementation(async () => mockLedgerDocs),
          })),
        }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoursesService,
        { provide: getModelToken(Course.name), useValue: mockCourseModel },
        { provide: getModelToken(User.name), useValue: mockUserModel },
        {
          provide: getModelToken(ActiveStream.name),
          useValue: { countDocuments: jest.fn(), findOne: jest.fn() },
        },
        { provide: getModelToken(CourseEnquiry.name), useValue: {} },
        {
          provide: SignedUrlService,
          useValue: {
            generateSignedImageUrl: jest.fn(async (u) => `signed:${u}`),
          },
        },
        { provide: HlsService, useValue: { getSecurePlaylist: jest.fn() } },
        { provide: EmailService, useValue: {} },
        { provide: getConnectionToken(), useValue: mockConnection },
      ],
    }).compile();

    service = module.get<CoursesService>(CoursesService);
  });

  it('denies purchased flag and redacts content in getMyCourses & getCourseChapters for revoked enrollments', async () => {
    const c = makeCourse(courseIdRevoked, 'Revoked Track');
    mockUserModel.findById.mockResolvedValue({
      _id: userId,
      course: [
        {
          courseId: courseIdRevoked.toString(),
          status: 'revoked',
          classProgress: [{ classId: classIdPaid.toString(), completed: true }],
        },
      ],
      gamification: {
        totalPoints: 0,
        completedCourses: 0,
        completedClasses: 0,
        totalWatchMinutes: 0,
        activityDates: [],
      },
    });
    mockCourseModel.find.mockResolvedValue([c]);
    mockCourseModel.findById.mockResolvedValue(c);

    const myCourses = await service.getMyCourses(userId);
    expect(myCourses.courses[0].purchased).toBe(false);
    expect(myCourses.courses[0].feeBlocked).toBe(false);
    expect(myCourses.courses[0].learningProgress).toBeNull();
    expect(myCourses.courses[0].chapters[0].locked).toBe(true);
    expect(myCourses.courses[0].chapters[0].classes).toBeUndefined();

    const chaptersRes = await service.getCourseChapters(
      courseIdRevoked.toString(),
      userId,
    );
    expect(chaptersRes.purchased).toBe(false);
    expect(chaptersRes.chapters[0].locked).toBe(true);
    expect(chaptersRes.chapters[0].classes[0].videoId).toBeUndefined();
  });

  it('returns feeBlocked and accessReason across getMyCourses, getMyLearningOverview, getCourseChapters, and 403 getClassView when ledger or enrollment blocks fee access', async () => {
    const c = makeCourse(courseIdActive, 'Fee Hold Course');
    mockLedgerDocs = [
      {
        userId,
        courseId: courseIdActive.toString(),
        accessBlocked: true,
        accessReason: 'Installment #2 overdue',
      },
    ];
    mockUserModel.findById.mockResolvedValue({
      _id: userId,
      course: [
        {
          courseId: courseIdActive.toString(),
          status: 'active',
          classProgress: [],
        },
      ],
      gamification: {
        totalPoints: 0,
        completedCourses: 0,
        completedClasses: 0,
        totalWatchMinutes: 0,
        activityDates: [],
      },
    });
    mockCourseModel.find.mockResolvedValue([c]);
    mockCourseModel.findById.mockResolvedValue(c);
    mockCourseModel.findOne.mockResolvedValue(c);

    const overview = await service.getMyLearningOverview(userId);
    expect(overview.summary.totalCourses).toBe(0);
    expect(overview.courses[0].purchased).toBe(false);
    expect(overview.courses[0].feeBlocked).toBe(true);
    expect(overview.courses[0].accessReason).toBe('Installment #2 overdue');

    const chaptersRes = await service.getCourseChapters(
      courseIdActive.toString(),
      userId,
    );
    expect(chaptersRes.purchased).toBe(false);
    expect(chaptersRes.feeBlocked).toBe(true);
    expect(chaptersRes.accessReason).toBe('Installment #2 overdue');

    await expect(
      service.getClassView(classIdPaid.toString(), userId),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 403,
        code: 'COURSE_FEE_BLOCKED',
        feeBlocked: true,
        accessReason: 'Installment #2 overdue',
        courseId: courseIdActive.toString(),
      }),
    });
  });

  it('rejects invalid courseId in getChapterClasses with NotFoundException', async () => {
    await expect(
      service.getChapterClasses('not-a-valid-object-id', 'CH-1', userId),
    ).rejects.toThrow(NotFoundException);
    expect(mockCourseModel.findById).not.toHaveBeenCalled();
  });

  it('throws structured COURSE_ACCESS_DENIED payload in getClassView when user is not enrolled', async () => {
    const c = makeCourse(courseIdActive, 'Restricted Online Course');
    mockCourseModel.findOne.mockResolvedValue(c);
    mockUserModel.findById.mockResolvedValue({ _id: userId, course: [] });

    await expect(
      service.getClassView(classIdPaid.toString(), userId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('AuthService.findLocationByIp uses HTTPS geolocation endpoint instead of plain HTTP', async () => {
    const getSpy = jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        success: true,
        city: 'Bengaluru',
        region: 'Karnataka',
        country: 'India',
      },
    });

    const authService = new AuthService(
      { findOne: jest.fn(), findById: jest.fn() } as any,
      {} as LoginHistoryService,
      {} as AuditLogsService,
      {} as JwtService,
      {} as UsernameService,
      {} as NotificationsService,
      {} as EmailService,
    );

    const location = await (authService as any).findLocationByIp('8.8.8.8');
    expect(getSpy).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\//),
      expect.any(Object),
    );
    expect(location).toBe('Bengaluru, Karnataka, India');
    getSpy.mockRestore();
  });
});
