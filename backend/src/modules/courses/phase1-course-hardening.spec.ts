import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { CoursesService } from './courses.service';
import { Course } from './schemas/course.schema';
import { User } from '../auth/schemas/user.schema';
import { ActiveStream, ActiveStreamSchema } from './schemas/active-stream.schema';
import { CourseEnquiry } from './schemas/course-enquiry.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { HlsService } from './hls.service';
import { EmailService } from '../../common/email/email.service';
import { GetCoursesDto } from './dto/get-courses.dto';
import { StartStreamDto, HeartbeatDto } from './dto/stream-lifecycle.dto';
import { UpdateClassProgressDto } from './dto/update-class-progress.dto';

describe('Phase 1 Course Data Redaction, Regex Escaping & Stream Access Hardening', () => {
  let service: CoursesService;
  let mockUserModel: any;
  let mockCourseModel: any;
  let mockActiveStreamModel: any;
  let mockSignedUrlService: any;

  const courseId = new Types.ObjectId();
  const otherCourseId = new Types.ObjectId();
  const ch1ClassId = new Types.ObjectId();
  const ch3PaidClassId = new Types.ObjectId();
  const otherCourseClassId = new Types.ObjectId();
  const userId = new Types.ObjectId().toString();

  const makeMockCourse = (type = 'Recording') => ({
    _id: courseId,
    name: 'BIM & Survey Engineering (2026)',
    accessType: 'paid',
    Total_Fees: '15000',
    type,
    description: 'Comprehensive course',
    coverImage: 'courses/cover.jpg',
    order: 1,
    chapters: [
      {
        _id: new Types.ObjectId(),
        uniqueCode: 'CH-1',
        title: 'Chapter 1 (Free Preview for Recording)',
        order: 1,
        coverImage: 'chapters/ch1.jpg',
        toObject() {
          return { ...this };
        },
        classes: [
          {
            _id: ch1ClassId,
            title: 'Lesson 1',
            order: 1,
            duration: '10:00',
            coverImage: 'classes/c1.jpg',
            videoId: 'secret-vdo-ch1',
            videoUrl: 'videos/ch1.m3u8',
            videoSource: 's3',
            exercises: [
              { title: 'Ex 1', file: 'exercises/ex1.pdf', type: 'pdf', order: 1 },
            ],
            toObject() {
              return { ...this };
            },
          },
        ],
      },
      {
        _id: new Types.ObjectId(),
        uniqueCode: 'CH-2',
        title: 'Chapter 2 (Free Preview for Recording)',
        order: 2,
        classes: [],
        toObject() {
          return { ...this };
        },
      },
      {
        _id: new Types.ObjectId(),
        uniqueCode: 'CH-3',
        title: 'Chapter 3 (Paid Only)',
        order: 3,
        coverImage: 'chapters/ch3.jpg',
        toObject() {
          return { ...this };
        },
        classes: [
          {
            _id: ch3PaidClassId,
            title: 'Paid Lesson 3',
            order: 1,
            duration: '25:00',
            coverImage: 'classes/c3.jpg',
            videoId: 'secret-vdo-ch3-paid',
            videoUrl: 'videos/ch3-secret.m3u8',
            videoSource: 's3',
            exercises: [
              {
                title: 'Paid Exercise',
                file: 'exercises/paid-secret.pdf',
                type: 'pdf',
                order: 1,
              },
            ],
            toObject() {
              return { ...this };
            },
          },
        ],
      },
    ],
    toObject() {
      return {
        _id: this._id,
        name: this.name,
        accessType: this.accessType,
        Total_Fees: this.Total_Fees,
        type: this.type,
        description: this.description,
        coverImage: this.coverImage,
        order: this.order,
        chapters: this.chapters.map((ch: any) => ({
          ...ch,
          classes: ch.classes.map((cls: any) => ({ ...cls })),
        })),
      };
    },
  });

  beforeEach(async () => {
    mockUserModel = {
      findById: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    mockCourseModel = {
      find: jest.fn(),
      findById: jest.fn(),
      findOne: jest.fn(),
    };
    mockActiveStreamModel = {
      updateMany: jest.fn().mockResolvedValue({}),
      findOne: jest.fn().mockResolvedValue(null),
      findOneAndUpdate: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    };
    mockSignedUrlService = {
      generateSignedImageUrl: jest
        .fn()
        .mockImplementation((key: string) => Promise.resolve(`signed:${key}`)),
      generateSignedVideoUrl: jest
        .fn()
        .mockImplementation((key: string) => Promise.resolve(`signed:${key}`)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoursesService,
        { provide: getModelToken(Course.name), useValue: mockCourseModel },
        { provide: getModelToken(User.name), useValue: mockUserModel },
        {
          provide: getModelToken(ActiveStream.name),
          useValue: mockActiveStreamModel,
        },
        { provide: getModelToken(CourseEnquiry.name), useValue: {} },
        { provide: SignedUrlService, useValue: mockSignedUrlService },
        { provide: HlsService, useValue: {} },
        { provide: EmailService, useValue: {} },
      ],
    }).compile();

    service = module.get<CoursesService>(CoursesService);
  });

  describe('1. getAllCourses() catalog redaction & regex escaping', () => {
    it('strips nested classes, videoId, videoUrl, videoSource, and exercises on GET /courses', async () => {
      const mockCourse = makeMockCourse('Recording');
      mockCourseModel.find.mockReturnValue({
        sort: jest.fn().mockResolvedValue([mockCourse]),
      });

      const res = await service.getAllCourses({}, undefined);
      expect(res.courses).toHaveLength(1);
      const item: any = res.courses[0];
      expect(item.purchased).toBe(false);
      expect(item.learningProgress).toBeNull();
      expect(item.chapterCount).toBe(3);
      expect(item.chapters).toHaveLength(3);
      for (const ch of item.chapters) {
        expect(ch.classes).toBeUndefined();
      }
      const serialized = JSON.stringify(item);
      expect(serialized).not.toContain('secret-vdo-ch3-paid');
      expect(serialized).not.toContain('videos/ch3-secret.m3u8');
      expect(serialized).not.toContain('exercises/paid-secret.pdf');
    });

    it('computes purchased via hasActiveEnrollmentAccess (false when revoked)', async () => {
      const mockCourse = makeMockCourse('Recording');
      mockCourseModel.find.mockReturnValue({
        sort: jest.fn().mockResolvedValue([mockCourse]),
      });
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            course: [{ courseId: courseId.toString(), status: 'revoked' }],
          }),
        }),
      });

      const res = await service.getAllCourses({}, userId);
      expect(res.courses[0].purchased).toBe(false);
      expect(res.courses[0].learningProgress).toBeNull();
    });

    it('escapes regex metacharacters in search query before MongoDB $regex', async () => {
      mockCourseModel.find.mockReturnValue({
        sort: jest.fn().mockResolvedValue([]),
      });

      await service.getAllCourses({ search: 'C++ (2026) .*[a-z]+' });

      expect(mockCourseModel.find).toHaveBeenCalledWith({
        name: {
          $regex: 'C\\+\\+ \\(2026\\) \\.\\*\\[a-z\\]\\+',
          $options: 'i',
        },
      });
    });
  });

  describe('2. getCourseChapters() redaction & S3 signing scope', () => {
    it('redacts videoId, videoUrl, videoSource, and exercises (and skips S3 signing) on locked chapters', async () => {
      const mockCourse = makeMockCourse('Recording');
      mockCourseModel.findById.mockResolvedValue(mockCourse);
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        course: [],
      });

      const res = await service.getCourseChapters(courseId.toString(), userId);
      expect(res.purchased).toBe(false);

      // Chapter 0 is free preview for Recording -> unlocked
      const ch1 = res.chapters[0];
      expect(ch1.locked).toBe(false);
      expect(ch1.classes[0].videoId).toBe('secret-vdo-ch1');
      expect(ch1.classes[0].exercises[0].file).toBe('signed:exercises/ex1.pdf');

      // Chapter 2 (index 2) is paid -> locked & redacted
      const ch3 = res.chapters[2];
      expect(ch3.locked).toBe(true);
      expect(ch3.classes[0].locked).toBe(true);
      expect(ch3.classes[0].videoId).toBeUndefined();
      expect(ch3.classes[0].videoUrl).toBeUndefined();
      expect(ch3.classes[0].videoSource).toBeUndefined();
      expect(ch3.classes[0].exercises).toBeUndefined();
      expect(ch3.classes[0].exerciseCount).toBe(1);

      expect(mockSignedUrlService.generateSignedImageUrl).not.toHaveBeenCalledWith(
        'exercises/paid-secret.pdf',
      );
    });
  });

  describe('3. Stream lifecycle (startStream & heartbeat) enrollment enforcement', () => {
    it('startStream rejects unenrolled/revoked user before creating ActiveStream', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMockCourse('online'));
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false },
        course: [{ courseId: otherCourseId.toString(), status: 'active' }],
      });

      await expect(
        service.startStream(userId, ch3PaidClassId.toString(), 'dev-1'),
      ).rejects.toThrow(ForbiddenException);
      expect(mockActiveStreamModel.create).not.toHaveBeenCalled();
    });

    it('startStream permits active enrollment and Recording free-preview chapters 0-1', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMockCourse('Recording'));
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false },
        course: [],
      });

      const res = await service.startStream(
        userId,
        ch1ClassId.toString(),
        'dev-1',
      );
      expect(res).toEqual({
        success: true,
        stopToken: expect.any(String),
      });
      expect(mockActiveStreamModel.create).toHaveBeenCalledTimes(1);
    });

    it('heartbeat rejects classId for unpurchased course even when user is enrolled in a different course', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMockCourse('online'));
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false },
        devices: [
          {
            deviceId: 'dev-1',
            refreshTokenExpiry: new Date(Date.now() + 86400000),
          },
        ],
        course: [{ courseId: otherCourseId.toString() }],
      });

      await expect(
        service.heartbeat(userId, 'dev-1', ch3PaidClassId.toString()),
      ).rejects.toThrow(ForbiddenException);
      expect(mockActiveStreamModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('heartbeat TTL-recovery checks active enrollment for resolved course (cannot bypass with unrelated enrollment)', async () => {
      // Simulate no classId in body, purged stream, fallback targetClassId from revoked enrollment
      mockCourseModel.findOne.mockResolvedValue({
        _id: otherCourseId,
        type: 'online',
        chapters: [
          {
            uniqueCode: 'O1',
            classes: [{ _id: otherCourseClassId }],
          },
        ],
      });
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false },
        devices: [
          {
            deviceId: 'dev-1',
            refreshTokenExpiry: new Date(Date.now() + 86400000),
          },
        ],
        course: [
          {
            courseId: courseId.toString(), // unrelated active course
            classProgress: [],
          },
          {
            courseId: otherCourseId.toString(),
            status: 'revoked', // revoked enrollment had prior classProgress
            classProgress: [{ classId: otherCourseClassId.toString() }],
          },
        ],
      });

      await expect(service.heartbeat(userId, 'dev-1')).rejects.toThrow(
        /Session expired|Purchase course/,
      );
      expect(mockActiveStreamModel.create).not.toHaveBeenCalled();
    });
  });

  describe('4. DTO validation (GetCoursesDto, StartStreamDto, HeartbeatDto)', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    it('enforces @MaxLength(100) on GetCoursesDto.search', async () => {
      await expect(
        pipe.transform(
          { search: 'a'.repeat(101) },
          { type: 'query', metatype: GetCoursesDto },
        ),
      ).rejects.toThrow();
    });

    it('validates StartStreamDto MongoId and rejects unknown fields', async () => {
      await expect(
        pipe.transform(
          { classId: 'not-a-mongo-id' },
          { type: 'body', metatype: StartStreamDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { classId: ch1ClassId.toString(), userId: 'spoofed' },
          { type: 'body', metatype: StartStreamDto },
        ),
      ).rejects.toThrow();
    });

    it('validates HeartbeatDto classId when provided', async () => {
      await expect(
        pipe.transform(
          { classId: 'bad-id' },
          { type: 'body', metatype: HeartbeatDto },
        ),
      ).rejects.toThrow();
    });

    it('rejects spoofed totalPlayedSeconds > 86400 in UpdateClassProgressDto', async () => {
      await expect(
        pipe.transform(
          { totalPlayedSeconds: 60000000 },
          { type: 'body', metatype: UpdateClassProgressDto },
        ),
      ).rejects.toThrow();
    });
  });

  describe('5. Phase 1 Stream & Progress Security Hardening', () => {
    it('updateClassProgress rejects spoofed totalPlayedSeconds and completion without coveredSeconds', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMockCourse('Recording'));
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false },
        course: [{ courseId: courseId.toString(), status: 'active', classProgress: [] }],
        gamification: { totalPoints: 0, rewardedClassIds: [], rewardedCourseIds: [], activityDates: [] },
      });

      await expect(
        service.updateClassProgress(ch3PaidClassId.toString(), userId, {
          currentTimeSeconds: 0,
          durationSeconds: 1500,
          totalCoveredSeconds: 0,
          totalPlayedSeconds: 60000000,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateClassProgress(ch3PaidClassId.toString(), userId, {
          currentTimeSeconds: 0,
          durationSeconds: 1500,
          totalCoveredSeconds: 0,
          totalPlayedSeconds: 1400,
          completed: true,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('heartbeat rejects reactivation of ENDED stream when user is inactive or device is revoked', async () => {
      // Inactive account
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false, isActive: false },
        devices: [{ deviceId: 'dev-1', refreshTokenExpiry: new Date(Date.now() + 86400000) }],
        course: [{ courseId: courseId.toString(), status: 'active', classProgress: [{ classId: ch3PaidClassId.toString() }] }],
      });
      await expect(service.heartbeat(userId, 'dev-1')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockActiveStreamModel.findOneAndUpdate).toHaveBeenCalledTimes(1); // Only Step 1 check, never Step 3 reactivation

      // Revoked device (not in user.devices) with prior ENDED stream
      mockActiveStreamModel.findOne.mockImplementation((query: any) => {
        if (query.status === 'ACTIVE') return Promise.resolve(null);
        return Promise.resolve({
          _id: new Types.ObjectId(),
          userId,
          deviceId: 'dev-revoked',
          classId: ch3PaidClassId.toString(),
          status: 'ENDED',
        });
      });
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false, isActive: true },
        devices: [{ deviceId: 'dev-active', refreshTokenExpiry: new Date(Date.now() + 86400000) }],
        course: [{ courseId: courseId.toString(), status: 'active' }],
      });

      await expect(service.heartbeat(userId, 'dev-revoked')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('startStream rejects unregistered devices, handles duplicate active stream (11000), and stopStream uses updateMany', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMockCourse('Recording'));
      mockUserModel.findById.mockResolvedValue({
        _id: userId,
        account_Status: { isBlocked: false, isDeleted: false },
        devices: [{ deviceId: 'dev-1', refreshTokenExpiry: new Date(Date.now() + 86400000) }],
        course: [],
      });

      await expect(
        service.startStream(userId, ch1ClassId.toString(), 'dev-unknown'),
      ).rejects.toThrow(UnauthorizedException);

      // Concurrent 11000 from another device -> ForbiddenException
      mockActiveStreamModel.create.mockRejectedValueOnce({ code: 11000 });
      mockActiveStreamModel.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ userId, deviceId: 'dev-other', status: 'ACTIVE' });

      await expect(
        service.startStream(userId, ch1ClassId.toString(), 'dev-1'),
      ).rejects.toThrow(ForbiddenException);

      // stopStream uses updateMany
      await service.stopStream(userId, 'dev-1', ch1ClassId.toString());
      expect(mockActiveStreamModel.updateMany).toHaveBeenCalledWith(
        { userId, deviceId: 'dev-1', status: 'ACTIVE', classId: ch1ClassId.toString() },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'ENDED' }),
        }),
      );

      // ActiveStreamSchema defines unique partial index for ACTIVE user stream
      const indexes = ActiveStreamSchema.indexes();
      expect(
        indexes.some(
          ([fields, opts]: any) =>
            fields.userId === 1 &&
            opts?.unique === true &&
            opts?.partialFilterExpression?.status === 'ACTIVE',
        ),
      ).toBe(true);
    });
  });
});
