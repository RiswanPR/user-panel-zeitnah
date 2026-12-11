import axios from 'axios';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { CoursesService } from './courses.service';
import { Course } from './schemas/course.schema';
import { User } from '../auth/schemas/user.schema';
import { ActiveStream } from './schemas/active-stream.schema';
import { CourseEnquiry } from './schemas/course-enquiry.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { HlsService } from './hls.service';
import { EmailService } from '../../common/email/email.service';

describe('CoursesService — My Learning & Role Resilience', () => {
  let service: CoursesService;
  let mockUserModel: any;
  let mockCourseModel: any;
  let mockSignedUrlService: any;
  let mockCourseEnquiryModel: any;
  let mockEmailService: any;

  beforeEach(async () => {
    mockUserModel = {
      findById: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn(),
      updateOne: jest
        .fn()
        .mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
      exists: jest.fn(),
    };

    mockCourseModel = {
      find: jest.fn(),
      findById: jest.fn(),
      findOne: jest.fn(),
    };

    mockSignedUrlService = {
      generateSignedImageUrl: jest
        .fn()
        .mockImplementation((url) => Promise.resolve(`signed-${url}`)),
      generateSignedUrl: jest
        .fn()
        .mockImplementation((key) => Promise.resolve(`signed-${key}`)),
    };

    mockCourseEnquiryModel = {
      create: jest
        .fn()
        .mockImplementation((dto) =>
          Promise.resolve({ ...dto, _id: 'enquiry-123' }),
        ),
    };

    mockEmailService = {
      sendEmail: jest
        .fn()
        .mockResolvedValue({ success: true, messageId: 'enquiry-msg-1' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoursesService,
        {
          provide: getModelToken(Course.name),
          useValue: mockCourseModel,
        },
        {
          provide: getModelToken(User.name),
          useValue: mockUserModel,
        },
        {
          provide: getModelToken(ActiveStream.name),
          useValue: {},
        },
        {
          provide: getModelToken(CourseEnquiry.name),
          useValue: mockCourseEnquiryModel,
        },
        {
          provide: SignedUrlService,
          useValue: mockSignedUrlService,
        },
        {
          provide: HlsService,
          useValue: {},
        },
        {
          provide: EmailService,
          useValue: mockEmailService,
        },
      ],
    }).compile();

    service = module.get<CoursesService>(CoursesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getMyLearningOverview()', () => {
    const courseId1 = new Types.ObjectId();
    const mockCourses = [
      {
        _id: courseId1,
        name: 'Infrastructure Modeling with Revit',
        coverImage: 'revit-course.png',
        type: 'recorded',
        chapters: [
          {
            chapterCode: 'CH1',
            classes: [
              {
                _id: new Types.ObjectId('6a4ff504ce1858ef121d4751'),
                duration: '10:00',
              },
              {
                _id: new Types.ObjectId('6a4ff504ce1858ef121d4752'),
                duration: '15:00',
              },
            ],
          },
        ],
        toObject: () => ({
          _id: courseId1,
          name: 'Infrastructure Modeling with Revit',
          coverImage: 'revit-course.png',
          type: 'recorded',
          chapters: [
            {
              chapterCode: 'CH1',
              classes: [
                {
                  _id: new Types.ObjectId('6a4ff504ce1858ef121d4751'),
                  duration: '10:00',
                },
                {
                  _id: new Types.ObjectId('6a4ff504ce1858ef121d4752'),
                  duration: '15:00',
                },
              ],
            },
          ],
        }),
      },
    ];

    it('returns learning overview for a student user with atomic updateOne (no full-doc save)', async () => {
      const mockStudentUser = {
        _id: new Types.ObjectId(),
        email: 'student@zeitnah.com',
        role: 'student',
        primaryRole: 'STUDENT',
        course: [
          {
            courseId: courseId1,
            classProgress: [
              { classId: 'cls_1', completed: true, watchedSeconds: 300 },
              { classId: 'cls_2', completed: false, watchedSeconds: 120 },
            ],
          },
        ],
        gamification: {
          totalPoints: 150,
          completedCourses: 0,
          completedClasses: 1,
          totalWatchMinutes: 7,
          activityDates: ['2026-10-01'],
        },
      };

      mockUserModel.findById.mockResolvedValue(mockStudentUser);
      mockCourseModel.find.mockResolvedValue(mockCourses);

      const result = await service.getMyLearningOverview(
        mockStudentUser._id.toString(),
      );

      expect(result).toBeDefined();
      expect(result.summary).toBeDefined();
      expect(result.summary.totalCourses).toBe(1);
      expect(result.courses).toBeDefined();
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('handles educator / instructor user without Mongoose role validation error', async () => {
      const mockEducatorUser = {
        _id: new Types.ObjectId(),
        email: 'elena.rostova@zeitnah.test',
        role: 'teacher', // Canonical legacy role
        primaryRole: 'EDUCATOR',
        course: [],
        gamification: {
          totalPoints: 500,
          completedCourses: 0,
          completedClasses: 0,
          totalWatchMinutes: 0,
          activityDates: [],
        },
      };

      mockUserModel.findById.mockResolvedValue(mockEducatorUser);
      mockCourseModel.find.mockResolvedValue([]);

      const result = await service.getMyLearningOverview(
        mockEducatorUser._id.toString(),
      );

      expect(result).toBeDefined();
      expect(result.summary.totalCourses).toBe(0);
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('handles user with unmigrated legacy role without validation failure', async () => {
      // User with legacy alias in role path that would previously crash user.save()
      const mockLegacyUser = {
        _id: new Types.ObjectId(),
        email: 'legacy.educator@zeitnah.test',
        role: 'educator', // non-enum legacy string
        primaryRole: 'EDUCATOR',
        course: [],
        gamification: {
          totalPoints: 200,
          completedCourses: 0,
          completedClasses: 0,
          totalWatchMinutes: 0,
          activityDates: [],
        },
      };

      mockUserModel.findById.mockResolvedValue(mockLegacyUser);
      mockCourseModel.find.mockResolvedValue([]);

      // GET overview endpoints remain read-only without mutating user documents
      const result = await service.getMyLearningOverview(
        mockLegacyUser._id.toString(),
      );

      expect(result).toBeDefined();
      expect(result.summary).toBeDefined();
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when user is not found', async () => {
      mockUserModel.findById.mockResolvedValue(null);

      await expect(
        service.getMyLearningOverview(new Types.ObjectId().toString()),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getMyPointsOverview()', () => {
    it('returns gamification points overview without mutating DB on GET', async () => {
      const mockUser = {
        _id: new Types.ObjectId(),
        email: 'user@zeitnah.com',
        role: 'student',
        primaryRole: 'STUDENT',
        course: [],
        gamification: {
          totalPoints: 350,
          level: 2,
          recentActivities: [],
        },
      };

      mockUserModel.findById.mockResolvedValue(mockUser);

      const result = await service.getMyPointsOverview(mockUser._id.toString());

      expect(result).toBeDefined();
      expect(result.gamification).toBeDefined();
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('getChapterById()', () => {
    it('resolves chapter by uniqueCode and returns chapter details with classes', async () => {
      const courseId = new Types.ObjectId();
      const mockCourse = {
        _id: courseId,
        name: 'Infrastructure Modeling with Revit',
        type: 'Recording',
        chapters: [
          {
            uniqueCode: 'CH-FOUNDATIONS',
            title: 'Foundations',
            classes: [
              {
                _id: new Types.ObjectId(),
                title: 'Introduction to Foundations',
                duration: '10:00',
              },
            ],
          },
        ],
      };

      mockCourseModel.findOne.mockResolvedValue(mockCourse);
      mockCourseModel.findById.mockResolvedValue(mockCourse);
      mockUserModel.findById.mockResolvedValue(null);

      const res = await service.getChapterById('CH-FOUNDATIONS');
      expect(res).toBeDefined();
      expect(res.chapter.title).toBe('Foundations');
      expect(res.classes.length).toBe(1);
    });

    it('throws NotFoundException when chapter does not exist', async () => {
      mockCourseModel.findOne.mockResolvedValue(null);
      await expect(service.getChapterById('NON-EXISTENT')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('createCourseEnquiry()', () => {
    it('creates enquiry record and dispatches notification via EmailService with plain-text fallback', async () => {
      process.env.ENQUIRY_NOTIFICATION_EMAILS = 'admissions@zeitnah.com';

      const dto = {
        courseId: '507f1f77bcf86cd799439011',
        courseName: 'Full Stack Web Development',
        name: 'Jane Smith',
        email: 'jane@example.com',
        phone: '+91 9876543210',
        message: 'Interested in the upcoming cohort.',
      };

      const result = await service.createCourseEnquiry(dto);

      expect(result.message).toBe('Course enquiry submitted successfully');
      expect(mockCourseEnquiryModel.create).toHaveBeenCalledTimes(1);
      expect(mockEmailService.sendEmail).toHaveBeenCalledTimes(1);

      const emailPayload = mockEmailService.sendEmail.mock.calls[0][0];
      expect(emailPayload.to).toEqual(['admissions@zeitnah.com']);
      expect(emailPayload.subject).toContain('Full Stack Web Development');
      expect(emailPayload.subject).toContain('Jane Smith');
      expect(emailPayload.html).toContain('Full Stack Web Development');
      expect(emailPayload.text).toBeDefined();
      expect(emailPayload.text).toContain('Course: Full Stack Web Development');
      expect(emailPayload.text).toContain('Student: Jane Smith');
      expect(emailPayload.text).toContain('Phone: +91 9876543210');
      expect(emailPayload.text).toContain('Interested in the upcoming cohort.');
    });
  });

  describe('Phase 2: Recorded Class Progress Persistence, Authorization & Validation (21 Scenarios)', () => {
    const courseId = new Types.ObjectId();
    const otherCourseId = new Types.ObjectId();
    const deletedCourseId = new Types.ObjectId();
    const classId1 = new Types.ObjectId().toString();
    const classId2 = new Types.ObjectId().toString();
    const classIdCh3 = new Types.ObjectId().toString();
    const userId = new Types.ObjectId().toString();
    const otherUserId = new Types.ObjectId().toString();

    const makeCourse = () => ({
      _id: courseId,
      name: 'Recorded Engineering Masterclass',
      type: 'recording',
      chapters: [
        {
          uniqueCode: 'CH-01',
          title: 'Chapter 1',
          classes: [
            {
              _id: new Types.ObjectId(classId1),
              title: 'Lesson 1',
              duration: '10:00', // 600s
              videoSource: 'vdocipher',
              videoId: 'vdo-1',
            },
            {
              _id: new Types.ObjectId(classId2),
              title: 'Lesson 2',
              duration: '0', // zero-duration class
              videoSource: 'vdocipher',
              videoId: 'vdo-2',
            },
          ],
        },
        {
          uniqueCode: 'CH-02',
          title: 'Chapter 2',
          classes: [],
        },
        {
          uniqueCode: 'CH-03',
          title: 'Chapter 3 (Paid)',
          classes: [
            {
              _id: new Types.ObjectId(classIdCh3),
              title: 'Lesson 3',
              duration: '20:00',
              videoSource: 'vdocipher',
              videoId: 'vdo-3',
            },
          ],
        },
      ],
    });

    const makeValidUser = (overrides: Record<string, any> = {}) => ({
      _id: new Types.ObjectId(userId),
      __v: 1,
      role: 'student',
      account_Status: { isBlocked: false, isDeleted: false },
      course: [
        {
          courseId: courseId.toString(),
          courseName: 'Recorded Engineering Masterclass',
          classProgress: [],
          activityDates: [],
          learningProgress: {
            totalClasses: 3,
            watchedClasses: 0,
            completedClasses: 0,
            completionPercent: 0,
            streak: 0,
            averageWatchTime: '',
            certificateEligible: false,
          },
        },
      ],
      gamification: {
        totalPoints: 0,
        level: 1,
        rank: 'Beginner',
        completedCourses: 0,
        completedClasses: 0,
        totalWatchMinutes: 0,
        profileCompletion: 0,
        achievements: [],
        rewardedClassIds: [],
        rewardedCourseIds: [],
        profileCompletionRewards: [],
        activityDates: [],
        recentActivities: [],
      },
      ...overrides,
    });

    // ── Authorization and enrollment (1-6) ──

    it('1. Authenticated user updates their own valid enrollment', async () => {
      const course = makeCourse();
      const user = makeValidUser();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 180,
        durationSeconds: 600,
        totalCoveredSeconds: 180,
        totalPlayedSeconds: 180,
        completed: false,
      });

      expect(res.classProgress).toBeDefined();
      expect(res.classProgress.progressPercent).toBe(30);
      expect(res.classProgress.completed).toBe(false);
      expect(mockUserModel.updateOne).toHaveBeenCalledTimes(1);
    });

    it('2. User attempts to update another user enrollment (no cross-user access)', async () => {
      const course = makeCourse();
      const otherUser = makeValidUser({
        _id: new Types.ObjectId(otherUserId),
        course: [], // otherUser does not own userId's enrollment
      });
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(otherUser);

      await expect(
        service.updateClassProgress(classIdCh3, otherUserId, {
          currentTimeSeconds: 100,
          durationSeconds: 1200,
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('3. Enrollment references a different course -> ForbiddenException', async () => {
      const course = makeCourse();
      const user = makeValidUser({
        course: [
          {
            courseId: otherCourseId.toString(),
            courseName: 'Different Course',
            classProgress: [],
          },
        ],
      });
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);

      await expect(
        service.updateClassProgress(classIdCh3, userId, {
          currentTimeSeconds: 100,
          durationSeconds: 1200,
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('4. Class does not belong to requested/enrolled course -> NotFoundException or ForbiddenException', async () => {
      // Case A: Class ID exists nowhere in courses collection
      mockCourseModel.findOne.mockResolvedValue(null);
      mockUserModel.findById.mockResolvedValue(makeValidUser());

      await expect(
        service.updateClassProgress(new Types.ObjectId().toString(), userId, {
          currentTimeSeconds: 60,
        }),
      ).rejects.toThrow(NotFoundException);

      // Case B: Class belongs to a different course than user's enrollment
      const alienCourse = {
        _id: otherCourseId,
        name: 'Other Course',
        type: 'recording',
        chapters: [
          {
            uniqueCode: 'X1',
            classes: [
              { _id: new Types.ObjectId(classIdCh3), duration: '10:00' },
            ],
          },
        ],
      };
      mockCourseModel.findOne.mockResolvedValue(alienCourse);
      mockUserModel.findById.mockResolvedValue(makeValidUser());

      await expect(
        service.updateClassProgress(classIdCh3, userId, {
          currentTimeSeconds: 60,
          durationSeconds: 600,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('5. Enrollment references a deleted course -> NotFoundException (and getClassView rejects)', async () => {
      const orphanedUser = makeValidUser({
        course: [
          {
            courseId: deletedCourseId.toString(),
            courseName: 'Deleted Course',
          },
        ],
      });
      mockCourseModel.findOne.mockResolvedValue(null);
      mockUserModel.findById.mockResolvedValue(orphanedUser);

      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: 60,
          durationSeconds: 600,
        }),
      ).rejects.toThrow(NotFoundException);
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('6. Enrollment does not grant access (free-preview without enrollment & revoked enrollment) -> ForbiddenException', async () => {
      const course = makeCourse();

      // 6a. Unenrolled user watching free-preview Chapter 1 of Recording course:
      // getClassView permits playback with purchased=false, isFreePreview=true
      const unenrolledUser = makeValidUser({ course: [] });
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(unenrolledUser);

      const viewRes = await service.getClassView(classId1, userId);
      expect(viewRes.purchased).toBe(false);
      expect(viewRes.isFreePreview).toBe(true);

      // updateClassProgress MUST NOT return HTTP 200 without persisting
      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: 120,
          durationSeconds: 600,
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();

      // 6b. Revoked / suspended enrollment
      const revokedUser = makeValidUser({
        course: [
          {
            courseId: courseId.toString(),
            status: 'revoked',
            classProgress: [],
          },
        ],
      });
      mockUserModel.findById.mockResolvedValue(revokedUser);

      await expect(
        service.updateClassProgress(classIdCh3, userId, {
          currentTimeSeconds: 120,
          durationSeconds: 1200,
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    // ── Persistence (7-10) ──

    it('7. First progress request creates a classProgress record', async () => {
      const course = makeCourse();
      const user = makeValidUser();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 90,
        durationSeconds: 600,
        totalCoveredSeconds: 90,
        totalPlayedSeconds: 90,
      });

      expect(user.course[0].classProgress).toHaveLength(1);
      expect(res.classProgress.coveredSeconds).toBe(90);
      expect(res.classProgress.progressPercent).toBe(15);
    });

    it('8. Subsequent progress request updates the existing record without creating duplicates', async () => {
      const course = makeCourse();
      const user = makeValidUser({
        course: [
          {
            courseId: courseId.toString(),
            classProgress: [
              {
                classId: classId1,
                watchedSeconds: 90,
                coveredSeconds: 90,
                lastPositionSeconds: 90,
                durationSeconds: 600,
                progressPercent: 15,
                completed: false,
                startedAt: new Date('2026-10-01T10:00:00Z'),
              },
            ],
            activityDates: [],
          },
        ],
      });
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 300,
        durationSeconds: 600,
        totalCoveredSeconds: 300,
        totalPlayedSeconds: 300,
      });

      expect(user.course[0].classProgress).toHaveLength(1);
      expect(res.classProgress.coveredSeconds).toBe(300);
      expect(res.classProgress.progressPercent).toBe(50);
    });

    it('9. Concurrent progress requests retry on optimistic version conflict and never duplicate records', async () => {
      const course = makeCourse();
      const staleUser = makeValidUser({ __v: 1 });
      const freshUser = makeValidUser({
        __v: 2,
        course: [
          {
            courseId: courseId.toString(),
            classProgress: [
              {
                classId: classId1,
                watchedSeconds: 200,
                coveredSeconds: 200,
                lastPositionSeconds: 200,
                durationSeconds: 600,
                progressPercent: 33,
                completed: false,
              },
            ],
            activityDates: [],
          },
        ],
      });

      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById
        .mockResolvedValueOnce(staleUser)
        .mockResolvedValueOnce(freshUser);
      mockUserModel.updateOne
        .mockResolvedValueOnce({
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
        })
        .mockResolvedValueOnce({
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: 1,
        });

      const res = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 240,
        durationSeconds: 600,
        totalCoveredSeconds: 240,
        totalPlayedSeconds: 240,
      });

      expect(mockUserModel.updateOne).toHaveBeenCalledTimes(2);
      expect(freshUser.course[0].classProgress).toHaveLength(1);
      expect(res.classProgress.coveredSeconds).toBe(240);
    });

    it('10. Database persistence failure does not return false success', async () => {
      const course = makeCourse();
      const user = makeValidUser();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);

      // Case A: updateOne unacknowledged
      mockUserModel.updateOne.mockResolvedValueOnce({ acknowledged: false });
      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: 60,
          durationSeconds: 600,
        }),
      ).rejects.toThrow(InternalServerErrorException);

      // Case B: updateOne throws DB error
      mockUserModel.updateOne.mockRejectedValueOnce(
        new Error('Mongo write failed'),
      );
      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: 60,
          durationSeconds: 600,
        }),
      ).rejects.toThrow('Mongo write failed');

      // Case C: updateOne never matches even after retries
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
      });
      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: 60,
          durationSeconds: 600,
        }),
      ).rejects.toThrow(InternalServerErrorException);
    });

    // ── Payload validation (11-15) ──

    it('11. Rejects negative playback position', async () => {
      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: -5,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateClassProgress(classId1, userId, {
          totalCoveredSeconds: -1,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('12. Rejects NaN and Infinity', async () => {
      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: Number.NaN,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateClassProgress(classId1, userId, {
          totalPlayedSeconds: Number.POSITIVE_INFINITY,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('13. Rejects invalid duration (negative, non-finite, or exceeding catalog duration)', async () => {
      await expect(
        service.updateClassProgress(classId1, userId, {
          durationSeconds: -10,
        }),
      ).rejects.toThrow(BadRequestException);

      const course = makeCourse();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(makeValidUser());

      await expect(
        service.updateClassProgress(classId1, userId, {
          durationSeconds: 9000, // catalog duration is 600s
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('14. Rejects playback position beyond permitted duration', async () => {
      const course = makeCourse();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(makeValidUser());

      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: 1500, // > 600s + tolerance
          durationSeconds: 600,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateClassProgress(classId1, userId, {
          totalCoveredSeconds: 1500,
          durationSeconds: 600,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('15. Rejects invalid or inconsistent completion payload (manipulated completed: true)', async () => {
      // Non-boolean completed
      await expect(
        service.updateClassProgress(classId1, userId, {
          completed: 'yes' as any,
        }),
      ).rejects.toThrow(BadRequestException);

      const course = makeCourse();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(makeValidUser());

      // Manipulated completed: true with only 5% watched
      await expect(
        service.updateClassProgress(classId1, userId, {
          currentTimeSeconds: 30,
          durationSeconds: 600,
          totalCoveredSeconds: 30,
          totalPlayedSeconds: 30,
          completed: true,
        }),
      ).rejects.toThrow(BadRequestException);

      // Zero-duration class cannot be marked completed with 0 progress
      await expect(
        service.updateClassProgress(classId2, userId, {
          currentTimeSeconds: 0,
          durationSeconds: 0,
          totalCoveredSeconds: 0,
          totalPlayedSeconds: 0,
          completed: true,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    // ── Completion (16-19) ──

    it('16. Completion is persisted successfully when legitimate playback reaches completion', async () => {
      const course = makeCourse();
      const user = makeValidUser();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 580,
        totalPlayedSeconds: 580,
        completed: true,
      });

      expect(res.classProgress.completed).toBe(true);
      expect(res.classProgress.progressPercent).toBe(100);
      expect(res.classProgress.completedAt).toBeTruthy();
      expect(res.rewards.some((r: any) => r.type === 'class_completed')).toBe(
        true,
      );
    });

    it('17-19. Repeated completion is idempotent, ordinary updates cannot downgrade completed progress, and rewards are not duplicated', async () => {
      const course = makeCourse();
      const user = makeValidUser();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      // 1st completion
      const first = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 600,
        totalPlayedSeconds: 600,
        completed: true,
      });
      const pointsAfterFirst = first.gamification.totalPoints;
      expect(
        first.rewards.filter((r: any) => r.type === 'class_completed'),
      ).toHaveLength(1);

      // 17 & 19: Repeated completion
      const repeat = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 600,
        totalPlayedSeconds: 600,
        completed: true,
      });
      expect(repeat.classProgress.completed).toBe(true);
      expect(
        repeat.rewards.filter((r: any) => r.type === 'class_completed'),
      ).toHaveLength(0);
      expect(repeat.gamification.totalPoints).toBe(pointsAfterFirst);

      // 18: Later ordinary progress update during rewatch cannot downgrade completed state
      const rewatch = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 45,
        durationSeconds: 600,
        totalCoveredSeconds: 45,
        totalPlayedSeconds: 600,
        completed: false,
      });
      expect(rewatch.classProgress.completed).toBe(true);
      expect(rewatch.classProgress.progressPercent).toBe(100);
      expect(rewatch.classProgress.lastPositionSeconds).toBe(45);
      expect(rewatch.gamification.totalPoints).toBe(pointsAfterFirst);
    });

    // ── Course calculation (20-21) ──

    it('20. Course percentage reflects persisted class progress', async () => {
      const course = makeCourse(); // 3 total classes
      const user = makeValidUser();
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(classId1, userId, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 600,
        totalPlayedSeconds: 600,
        completed: true,
      });

      expect(res.learningProgress.totalClasses).toBe(3);
      expect(res.learningProgress.completedClasses).toBe(1);
      expect(res.learningProgress.watchedClasses).toBe(1);
      expect(res.learningProgress.completionPercent).toBe(33); // Math.round(1/3 * 100)
    });

    it('21. Excludes deleted/unrelated class progress and deduplicates duplicate classProgress records in course calculation', async () => {
      const course = makeCourse(); // 3 valid classes: classId1, classId2, classIdCh3
      const deletedClassId = new Types.ObjectId().toString();
      const user = makeValidUser({
        course: [
          {
            courseId: courseId.toString(),
            classProgress: [
              // Duplicate entries for classId1
              {
                classId: classId1,
                watchedSeconds: 300,
                coveredSeconds: 300,
                durationSeconds: 600,
                progressPercent: 50,
                completed: false,
              },
              {
                classId: classId1,
                watchedSeconds: 600,
                coveredSeconds: 600,
                durationSeconds: 600,
                progressPercent: 100,
                completed: true,
              },
              // Unrelated / deleted class entry
              {
                classId: deletedClassId,
                watchedSeconds: 900,
                coveredSeconds: 900,
                durationSeconds: 900,
                progressPercent: 100,
                completed: true,
              },
            ],
            activityDates: [],
          },
        ],
      });
      mockCourseModel.findOne.mockResolvedValue(course);
      mockUserModel.findById.mockResolvedValue(user);
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(classIdCh3, userId, {
        currentTimeSeconds: 120,
        durationSeconds: 1200,
        totalCoveredSeconds: 120,
        totalPlayedSeconds: 120,
      });

      // Only classId1 (completed, deduplicated) + classIdCh3 (10% watched) count; deletedClassId is excluded
      expect(res.learningProgress.totalClasses).toBe(3);
      expect(res.learningProgress.completedClasses).toBe(1);
      expect(res.learningProgress.watchedClasses).toBe(2);
      expect(res.learningProgress.completionPercent).toBe(33);
    });
  });

  describe('Phase 2.2: Duration Mismatches, Targeted Persistence & Read-Side Deduplication', () => {
    const userId = new Types.ObjectId().toString();
    const courseId = new Types.ObjectId();
    const class600Id = new Types.ObjectId().toString();
    const class60Id = new Types.ObjectId().toString();
    const class900Id = new Types.ObjectId().toString();
    const classZeroId = new Types.ObjectId().toString();

    const makeMismatchCourse = () => ({
      _id: courseId,
      name: 'Duration Variance Course',
      type: 'recording',
      chapters: [
        {
          uniqueCode: 'CH1',
          title: 'Chapter 1',
          order: 1,
          toObject() {
            return { ...this };
          },
          classes: [
            {
              _id: new Types.ObjectId(class600Id),
              title: 'Class 600',
              order: 1,
              duration: '10:00', // 600s catalog
              videoSource: 'vdocipher',
              videoId: 'vdo-600',
            },
            {
              _id: new Types.ObjectId(class60Id),
              title: 'Class 60',
              order: 2,
              duration: '1:00', // 60s catalog
              videoSource: 'vdocipher',
              videoId: 'vdo-60',
            },
            {
              _id: new Types.ObjectId(class900Id),
              title: 'Class 900',
              order: 3,
              duration: '15:00', // 900s catalog
              videoSource: 'vdocipher',
              videoId: 'vdo-900',
            },
            {
              _id: new Types.ObjectId(classZeroId),
              title: 'Class Zero',
              order: 4,
              duration: '', // 0s unknown catalog
              videoSource: 'vdocipher',
              videoId: 'vdo-0',
            },
          ],
        },
      ],
      toObject() {
        return {
          _id: this._id,
          name: this.name,
          type: this.type,
          chapters: this.chapters.map((ch: any) => ({
            ...ch,
            classes: ch.classes.map((cls: any) => ({ ...cls })),
          })),
        };
      },
    });

    const makeMismatchUser = (overrides: Record<string, any> = {}) => ({
      _id: new Types.ObjectId(userId),
      __v: 3,
      role: 'student',
      account_Status: { isBlocked: false, isDeleted: false },
      course: [
        {
          courseId: courseId.toString(),
          courseName: 'Duration Variance Course',
          classProgress: [],
          activityDates: [],
        },
        {
          courseId: new Types.ObjectId().toString(),
          courseName: 'Second Enrolled Course',
          classProgress: [],
          activityDates: [],
        },
      ],
      gamification: {
        totalPoints: 100,
        level: 1,
        rank: 'Beginner',
        completedCourses: 0,
        completedClasses: 0,
        totalWatchMinutes: 0,
        profileCompletion: 50,
        achievements: [],
        rewardedClassIds: [],
        rewardedCourseIds: [],
        profileCompletionRewards: [50],
        rewardedMilestones: ['streak_7'],
        activityDates: [],
        recentActivities: [],
      },
      ...overrides,
    });

    it('22. Accepts CMS 600s / player 640s runtime duration variance for both progress and ended completion', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMismatchCourse());
      mockUserModel.findById.mockResolvedValue(makeMismatchUser());
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const progressRes = await service.updateClassProgress(
        class600Id,
        userId,
        {
          currentTimeSeconds: 320,
          durationSeconds: 640,
          totalCoveredSeconds: 320,
          totalPlayedSeconds: 320,
          completed: false,
        },
      );
      expect(progressRes.classProgress.durationSeconds).toBe(640);
      expect(progressRes.classProgress.progressPercent).toBe(50);

      const completedRes = await service.updateClassProgress(
        class600Id,
        userId,
        {
          currentTimeSeconds: 640,
          durationSeconds: 640,
          totalCoveredSeconds: 640,
          totalPlayedSeconds: 640,
          completed: true,
        },
      );
      expect(completedRes.classProgress.completed).toBe(true);
      expect(completedRes.classProgress.progressPercent).toBe(100);
    });

    it('23. Accepts CMS 60s / player 70s short-video runtime variance cleanly', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMismatchCourse());
      mockUserModel.findById.mockResolvedValue(makeMismatchUser());
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(class60Id, userId, {
        currentTimeSeconds: 70,
        durationSeconds: 70,
        totalCoveredSeconds: 70,
        totalPlayedSeconds: 70,
        completed: true,
      });

      expect(res.classProgress.durationSeconds).toBe(70);
      expect(res.classProgress.completed).toBe(true);
      expect(res.classProgress.progressPercent).toBe(100);
    });

    it('24. Accepts CMS 900s / player 600s genuine ended completion when runtime video ends', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMismatchCourse());
      mockUserModel.findById.mockResolvedValue(makeMismatchUser());
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const res = await service.updateClassProgress(class900Id, userId, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 600,
        totalPlayedSeconds: 600,
        completed: true,
      });

      expect(res.classProgress.durationSeconds).toBe(600);
      expect(res.classProgress.completed).toBe(true);
      expect(res.classProgress.progressPercent).toBe(100);
    });

    it('25. Rejects premature completion when client fabricates a tiny durationSeconds (30s on a 600s CMS video)', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMismatchCourse());
      mockUserModel.findById.mockResolvedValue(makeMismatchUser());

      await expect(
        service.updateClassProgress(class600Id, userId, {
          currentTimeSeconds: 30,
          durationSeconds: 30,
          totalCoveredSeconds: 30,
          totalPlayedSeconds: 30,
          completed: true,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('26. Handles zero/unknown catalog duration validly while still rejecting absurdly large durations and premature completion', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMismatchCourse());
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      // Valid playback + completion on unknown-duration class
      mockUserModel.findById.mockResolvedValueOnce(makeMismatchUser());
      const validRes = await service.updateClassProgress(classZeroId, userId, {
        currentTimeSeconds: 480,
        durationSeconds: 480,
        totalCoveredSeconds: 480,
        totalPlayedSeconds: 480,
        completed: true,
      });
      expect(validRes.classProgress.completed).toBe(true);

      // Premature completion (< 80% of reported runtime) fails
      mockUserModel.findById.mockResolvedValueOnce(makeMismatchUser());
      await expect(
        service.updateClassProgress(classZeroId, userId, {
          currentTimeSeconds: 20,
          durationSeconds: 480,
          totalCoveredSeconds: 20,
          totalPlayedSeconds: 20,
          completed: true,
        }),
      ).rejects.toThrow(BadRequestException);

      // Excessively large duration > 86400s fails
      mockUserModel.findById.mockResolvedValueOnce(makeMismatchUser());
      await expect(
        service.updateClassProgress(classZeroId, userId, {
          durationSeconds: 200000,
          currentTimeSeconds: 100,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('27. Uses targeted enrollment index course.<idx> update, preserves unrelated gamification fields, and handles absent/null __v', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMismatchCourse());
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      // Case A: Missing __v uses { $exists: false } filter and targeted $set
      const userMissingVersion = makeMismatchUser();
      delete (userMissingVersion as any).__v;
      mockUserModel.findById.mockResolvedValueOnce(userMissingVersion);

      await service.updateClassProgress(class600Id, userId, {
        currentTimeSeconds: 150,
        durationSeconds: 600,
        totalCoveredSeconds: 150,
        totalPlayedSeconds: 150,
      });

      const [filterMissingV, docMissingV] =
        mockUserModel.updateOne.mock.calls[0];
      expect(filterMissingV).toEqual({
        _id: userMissingVersion._id,
        'course.0.courseId': courseId.toString(),
        __v: { $exists: false },
      });
      expect(docMissingV.$inc).toEqual({ __v: 1 });
      expect(docMissingV.$set.course).toBeUndefined();
      expect(docMissingV.$set.gamification).toBeUndefined();
      expect(docMissingV.$set['course.0.classProgress']).toBeDefined();
      expect(docMissingV.$set['course.0.learningProgress']).toBeDefined();
      expect(
        docMissingV.$set['gamification.profileCompletionRewards'],
      ).toBeUndefined();
      expect(
        docMissingV.$set['gamification.rewardedMilestones'],
      ).toBeUndefined();

      // Case B: Explicit null __v sets __v: 1 instead of calling $inc on null
      const userNullVersion = makeMismatchUser({ __v: null });
      mockUserModel.findById.mockResolvedValueOnce(userNullVersion);

      await service.updateClassProgress(class600Id, userId, {
        currentTimeSeconds: 200,
        durationSeconds: 600,
        totalCoveredSeconds: 200,
        totalPlayedSeconds: 200,
      });

      const [filterNullV, docNullV] = mockUserModel.updateOne.mock.calls[1];
      expect(filterNullV.__v).toBeNull();
      expect(docNullV.$set.__v).toBe(1);
      expect(docNullV.$inc).toBeUndefined();
    });

    it('29. Duplicate course enrollments target the matched last-wins enrollment index rather than course.$', async () => {
      mockCourseModel.findOne.mockResolvedValue(makeMismatchCourse());
      mockUserModel.updateOne.mockResolvedValue({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
      });

      const dupUser = makeMismatchUser({
        course: [
          {
            courseId: courseId.toString(),
            courseName: 'Stale Duplicate',
            classProgress: [],
            activityDates: [],
          },
          {
            courseId: courseId.toString(),
            courseName: 'Authoritative Last Entry',
            classProgress: [],
            activityDates: [],
          },
        ],
      });
      mockUserModel.findById.mockResolvedValueOnce(dupUser);

      await service.updateClassProgress(class600Id, userId, {
        currentTimeSeconds: 180,
        durationSeconds: 600,
        totalCoveredSeconds: 180,
        totalPlayedSeconds: 180,
      });

      const [dupFilter, dupDoc] = mockUserModel.updateOne.mock.calls[0];
      expect(dupFilter['course.1.courseId']).toBe(courseId.toString());
      expect(dupDoc.$set['course.1.classProgress']).toBeDefined();
      expect(dupDoc.$set['course.0.classProgress']).toBeUndefined();
      expect(dupDoc.$set['course.$.classProgress']).toBeUndefined();
    });

    it('28. Read-side endpoints deduplicate classProgress entries consistently across course, chapters, chapter classes, and class view', async () => {
      const courseDoc = makeMismatchCourse();
      const duplicateEntriesUser = makeMismatchUser({
        course: [
          {
            courseId: courseId.toString(),
            courseName: 'Duration Variance Course',
            classProgress: [
              {
                classId: class600Id,
                watchedSeconds: 120,
                coveredSeconds: 120,
                durationSeconds: 600,
                progressPercent: 20,
                completed: false,
              },
              {
                classId: class600Id,
                watchedSeconds: 600,
                coveredSeconds: 600,
                durationSeconds: 600,
                progressPercent: 100,
                completed: true,
              },
            ],
            activityDates: [],
          },
        ],
      });

      mockCourseModel.findById.mockResolvedValue(courseDoc);
      mockCourseModel.findOne.mockResolvedValue(courseDoc);
      mockUserModel.findById.mockResolvedValue(duplicateEntriesUser);

      const courseRes = await service.getCourseById(
        courseId.toString(),
        userId,
      );
      const ch1ClassInCourse = courseRes.course.chapters[0].classes[0];
      expect(ch1ClassInCourse.completed).toBe(true);
      expect(ch1ClassInCourse.progressPercent).toBe(100);

      const chaptersRes = await service.getCourseChapters(
        courseId.toString(),
        userId,
      );
      expect(chaptersRes.chapters[0].completedClasses).toBe(1);
      expect(chaptersRes.chapters[0].watchedClasses).toBe(1);

      const classesRes = await service.getChapterClasses(
        courseId.toString(),
        'CH1',
        userId,
      );
      expect(classesRes.classes[0].completed).toBe(true);
      expect(classesRes.classes[0].progressPercent).toBe(100);

      const viewRes = await service.getClassView(class600Id, userId);
      expect(viewRes.progress.classProgress.completed).toBe(true);
      expect(viewRes.progress.classProgress.progressPercent).toBe(100);
    });
  });
});

describe('Playback credential contract and log privacy', () => {
  const service = Object.create(CoursesService.prototype);
  let originalSecret: string | undefined;
  beforeEach(() => {
    originalSecret = process.env.VDOCIPHER_API_SECRET;
    process.env.VDOCIPHER_API_SECRET = 'test-secret';
  });
  afterEach(() => {
    if (originalSecret === undefined) delete process.env.VDOCIPHER_API_SECRET;
    else process.env.VDOCIPHER_API_SECRET = originalSecret;
    jest.restoreAllMocks();
  });
  it.each([
    [{ otp: 'test-otp', playbackInfo: 'test-info' }, 'AVAILABLE'],
    [{ playbackInfo: 'test-info' }, 'INVALID_RESPONSE'],
    [{ otp: 'test-otp' }, 'INVALID_RESPONSE'],
    [{ otp: {}, playbackInfo: 23 }, 'INVALID_RESPONSE'],
    [null, 'INVALID_RESPONSE'],
  ])('validates provider response %j', async (data, expected) => {
    jest.spyOn(axios, 'post').mockResolvedValue({ data });
    const logger = jest.spyOn(console, 'info').mockImplementation();
    const result = await service.getVdoCipherPlaybackData('test-video');
    expect(result.availability.status).toBe(expected);
    expect(JSON.stringify(logger.mock.calls)).not.toMatch(
      /test-secret|test-otp|test-info|test-video/,
    );
  });
  it.each([403, 429, 502, 504])(
    'maps upstream %i without logging payload',
    async (status) => {
      jest
        .spyOn(axios, 'post')
        .mockRejectedValue({ response: { status, data: 'SECRET' } });
      const logger = jest.spyOn(console, 'info').mockImplementation();
      const result = await service.getVdoCipherPlaybackData('test-video');
      expect(result.credentials).toBeNull();
      expect(result.availability.status).toBe(
        status === 403
          ? 'PROVIDER_AUTHORIZATION_FAILED'
          : 'PROVIDER_UNAVAILABLE',
      );
      expect(JSON.stringify(logger.mock.calls)).not.toContain('SECRET');
    },
  );
  it('classifies bounded timeout', async () => {
    jest.spyOn(axios, 'post').mockRejectedValue({ code: 'ECONNABORTED' });
    jest.spyOn(console, 'info').mockImplementation();
    expect(
      (await service.getVdoCipherPlaybackData('test-video')).availability
        .status,
    ).toBe('UPSTREAM_TIMEOUT');
  });
});
