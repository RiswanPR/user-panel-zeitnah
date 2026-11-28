import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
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

describe('Course Access Hold & Expiration Reason Resolution (Finance Panel Ledger)', () => {
  let service: CoursesService;
  let mockUserModel: any;
  let mockCourseModel: any;
  let mockLedgerDocs: any[];

  const courseId = new Types.ObjectId();
  const classId = new Types.ObjectId();
  const userId = new Types.ObjectId().toString();

  const makeCourse = (type = 'Recording') => ({
    _id: courseId,
    name: 'Site Surveying Masterclass',
    type,
    accessType: 'paid',
    Total_Fees: '12000',
    coverImage: 'courses/cover.jpg',
    chapters: [
      {
        _id: new Types.ObjectId(),
        uniqueCode: 'CH-1',
        title: 'Intro Module',
        order: 1,
        coverImage: 'chapters/ch1.jpg',
        toObject() {
          return { ...this };
        },
        classes: [
          {
            _id: classId,
            title: 'Lesson 1',
            order: 1,
            duration: '10:00',
            videoId: 'v-1',
            videoUrl: 'videos/v1.m3u8',
            videoSource: 's3',
            exercises: [],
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
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: getModelToken(Course.name), useValue: mockCourseModel },
        { provide: getModelToken(User.name), useValue: mockUserModel },
        {
          provide: getModelToken(ActiveStream.name),
          useValue: { findOne: jest.fn(), deleteMany: jest.fn() },
        },
        { provide: getModelToken(CourseEnquiry.name), useValue: { create: jest.fn() } },
        {
          provide: SignedUrlService,
          useValue: {
            generateSignedImageUrl: jest.fn().mockImplementation(async (u: string) => u),
            generateSignedVideoUrl: jest.fn(),
          },
        },
        { provide: HlsService, useValue: { generateSignedHlsPlaylist: jest.fn() } },
        { provide: EmailService, useValue: {} },
        { provide: AuthService, useValue: {} },
        { provide: JwtService, useValue: {} },
        { provide: LoginHistoryService, useValue: {} },
        { provide: AuditLogsService, useValue: {} },
        { provide: UsernameService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
      ],
    }).compile();

    service = module.get<CoursesService>(CoursesService);
  });

  it('reads feeAccessReason / lastAccessActionReason from student_fee_ledgers and strips HTML/XSS & ignores internal admin notes', async () => {
    const course = makeCourse('Online');
    const feeDeadline = new Date(Date.now() + 5 * 86400_000);
    mockLedgerDocs = [
      {
        userId,
        courseId: courseId.toString(),
        feeAccessDenied: true,
        accessStatus: 'denied_fee',
        feeAccessReason: '<b>Final installment</b> overdue since 10 Nov <script>alert(1)</script>',
        lastAccessActionReason: 'Secondary reason',
        adminNotes: 'INTERNAL SECRET STAFF NOTE',
        feeDeadline,
      },
    ];
    mockUserModel.findById.mockResolvedValue({
      _id: userId,
      course: [{ courseId: courseId.toString(), status: 'active', classProgress: [] }],
    });
    mockCourseModel.findById.mockResolvedValue(course);
    mockCourseModel.find.mockResolvedValue([course]);
    mockCourseModel.findOne.mockResolvedValue(course);

    const chaptersRes = await service.getCourseChapters(courseId.toString(), userId);
    expect(chaptersRes.purchased).toBe(false);
    expect(chaptersRes.feeBlocked).toBe(true);
    expect(chaptersRes.isExpired).toBe(false);
    expect(chaptersRes.accessStatus).toBe('denied_fee');
    expect(chaptersRes.feeDeadline).toBe(feeDeadline.toISOString());
    expect(chaptersRes.accessReason).toBe('Final installment overdue since 10 Nov alert(1)');
    expect(chaptersRes.accessReason).not.toContain('<script>');
    expect(JSON.stringify(chaptersRes)).not.toContain('INTERNAL SECRET STAFF NOTE');

    const myCourses = await service.getMyCourses(userId);
    expect(myCourses.courses[0].feeBlocked).toBe(true);
    expect(myCourses.courses[0].accessReason).toBe(
      'Final installment overdue since 10 Nov alert(1)',
    );
  });

  it('handles denied_expired and expired End_Date with accurate expiration status & fallback reason', async () => {
    const course = makeCourse('Recording');
    const pastEndDate = new Date('2026-10-15T00:00:00.000Z');
    mockLedgerDocs = [
      {
        userId,
        courseId: courseId.toString(),
        feeAccessDenied: true,
        accessStatus: 'denied_expired',
        lastAccessActionReason: 'Access auto-closed after 6-month batch window ended',
        enrollmentEndDate: pastEndDate,
      },
    ];
    mockUserModel.findById.mockResolvedValue({
      _id: userId,
      course: [{ courseId: courseId.toString(), status: 'active', classProgress: [] }],
    });
    mockCourseModel.findById.mockResolvedValue(course);

    const chaptersRes = await service.getCourseChapters(courseId.toString(), userId);
    expect(chaptersRes.purchased).toBe(false);
    expect(chaptersRes.feeBlocked).toBe(true);
    expect(chaptersRes.isExpired).toBe(true);
    expect(chaptersRes.accessStatus).toBe('denied_expired');
    expect(chaptersRes.enrollmentEndDate).toBe(pastEndDate.toISOString());
    expect(chaptersRes.accessReason).toBe(
      'Access auto-closed after 6-month batch window ended',
    );

    // Without custom reason, past End_Date falls back to expiration notice (not fee balance message)
    mockLedgerDocs = [
      {
        userId,
        courseId: courseId.toString(),
        accessStatus: 'denied_expired',
        End_Date: pastEndDate,
      },
    ];
    const noReasonRes = await service.getCourseChapters(courseId.toString(), userId);
    expect(noReasonRes.isExpired).toBe(true);
    expect(noReasonRes.accessReason).toContain('expired on 15 Oct 2026');
  });

  it('uses latest ledger entry when multiple ledger docs exist for a course', async () => {
    const course = makeCourse('Online');
    mockLedgerDocs = [
      {
        userId,
        courseId: courseId.toString(),
        feeAccessDenied: true,
        accessStatus: 'fee_blocked',
        feeAccessReason: 'Old reason',
        updatedAt: new Date('2026-10-01T00:00:00Z'),
      },
      {
        userId,
        courseId: courseId.toString(),
        feeAccessDenied: true,
        accessStatus: 'denied_manual',
        lastAccessActionReason: 'Updated Finance Hold: Verify cheque clearance',
        updatedAt: new Date('2026-11-20T00:00:00Z'),
      },
    ];
    mockUserModel.findById.mockResolvedValue({
      _id: userId,
      course: [{ courseId: courseId.toString(), status: 'active', classProgress: [] }],
    });
    mockCourseModel.findById.mockResolvedValue(course);

    const chaptersRes = await service.getCourseChapters(courseId.toString(), userId);
    expect(chaptersRes.accessReason).toBe('Updated Finance Hold: Verify cheque clearance');
  });

  it('getClassView handles malformed chapters without classes/_id and signs course coverImage', async () => {
    const course = makeCourse('Recording');
    (course.chapters as any).unshift({
      uniqueCode: 'CH-EMPTY',
      title: 'Malformed Chapter',
      classes: undefined,
    });
    (course.chapters[1].classes as any).unshift({
      title: 'Missing ID Class',
    });

    mockCourseModel.findOne.mockResolvedValue(course);
    mockUserModel.findById.mockResolvedValue({
      _id: userId,
      course: [{ courseId: courseId.toString(), status: 'active', classProgress: [] }],
    });

    const signedSpy = (service as any).signedUrlService.generateSignedImageUrl as jest.Mock;
    signedSpy.mockImplementation(async (u: string) => `https://signed.example/${u}`);

    const res = await service.getClassView(classId.toString(), userId);
    expect(res.class._id.toString()).toBe(classId.toString());
    expect(res.course.coverImage).toBe('https://signed.example/courses/cover.jpg');
  });
});
