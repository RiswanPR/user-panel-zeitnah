import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { LeaderboardService } from './leaderboard.service';
import { User } from '../auth/schemas/user.schema';
import { Course } from '../courses/schemas/course.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';

describe('LeaderboardService', () => {
  let service: LeaderboardService;
  let mockUserModel: any;
  let mockCourseModel: any;
  let mockSignedUrlService: any;
  let mockLedgerDocs: any[];
  let mockConnection: any;

  beforeEach(async () => {
    mockLedgerDocs = [];
    mockConnection = {
      db: {
        collection: jest.fn().mockImplementation((name: string) => {
          if (name === 'student_fee_ledgers') {
            return {
              find: jest.fn().mockImplementation((query: any) => ({
                toArray: jest.fn().mockImplementation(async () => {
                  const orList = Array.isArray(query?.$or) ? query.$or : [];
                  if (orList.length === 0) return mockLedgerDocs;
                  return mockLedgerDocs.filter((doc) =>
                    orList.some((clause: any) => {
                      const target = clause?.studentId ?? clause?.userId;
                      const owner = String(doc.studentId ?? doc.userId ?? '');
                      if (target && Array.isArray(target.$in)) {
                        return target.$in.map(String).includes(owner);
                      }
                      return target !== undefined && String(target) === owner;
                    }),
                  );
                }),
              })),
            };
          }
          return { find: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }) };
        }),
      },
    };

    mockUserModel = {
      find: jest.fn(),
      findById: jest.fn(),
      countDocuments: jest.fn(),
      aggregate: jest.fn(),
    };

    mockCourseModel = {
      find: jest.fn(),
      findById: jest.fn(),
    };

    mockSignedUrlService = {
      generateSignedImageUrl: jest
        .fn()
        .mockImplementation((url) => Promise.resolve(`signed-${url}`)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LeaderboardService,
        {
          provide: getModelToken(User.name),
          useValue: mockUserModel,
        },
        {
          provide: getModelToken(Course.name),
          useValue: mockCourseModel,
        },
        {
          provide: SignedUrlService,
          useValue: mockSignedUrlService,
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
      ],
    }).compile();

    service = module.get<LeaderboardService>(LeaderboardService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getGlobalLeaderboard', () => {
    it('should return global leaderboard with top podium and current student rank', async () => {
      const mockLearners = [
        {
          _id: 'user-1',
          name: 'Alice',
          username: 'alice',
          avatar: 'avatars/alice.jpg',
          gamification: {
            totalPoints: 5000,
            level: 7,
            rank: 'Master',
            completedClasses: 50,
            completedCourses: 2,
          },
          account_Status: { isVerified: true },
        },
        {
          _id: 'user-2',
          name: 'Bob',
          username: 'bob',
          avatar: 'avatars/bob.jpg',
          gamification: {
            totalPoints: 3500,
            level: 6,
            rank: 'Expert',
            completedClasses: 35,
            completedCourses: 1,
          },
          account_Status: { isVerified: false },
        },
      ];

      // mockUserModel.aggregate is called for learners, rawPodium, and ahead count in getStudentGlobalRank
      mockUserModel.aggregate
        .mockResolvedValueOnce(mockLearners) // learners
        .mockResolvedValueOnce(mockLearners) // rawPodium
        .mockResolvedValueOnce([{ count: 0 }]); // ahead count in getStudentGlobalRank

      mockUserModel.countDocuments
        .mockResolvedValueOnce(2) // total matching
        .mockResolvedValueOnce(2); // total eligible

      mockUserModel.findById.mockResolvedValue({
        _id: 'user-1',
        name: 'Alice',
        username: 'alice',
        gamification: {
          totalPoints: 5000,
          level: 7,
          rank: 'Master',
          completedClasses: 50,
          completedCourses: 2,
        },
      });

      const result = await service.getGlobalLeaderboard({}, 'user-1');

      expect(result.learners).toHaveLength(2);
      expect(result.topPodium).toHaveLength(2);
      expect(result.topPodium[0].points).toBe(5000);
      expect(result.topPodium[0].isYou).toBe(true);
      expect(result.topPodium[0].avatar).toBe('signed-avatars/alice.jpg');
      expect(result.currentStudent?.rank).toBe(1);
      expect(result.currentStudent?.points).toBe(5000);
    });
  });

  describe('getMyCoursesLeaderboard', () => {
    it('should compute course XP and rank for enrolled courses', async () => {
      const mockUser = {
        _id: 'user-1',
        course: [
          {
            courseId: 'course-101',
            learningProgress: {
              totalClasses: 10,
              completedClasses: 5,
              completionPercent: 50,
            },
            classProgress: [
              { classId: 'cls-1', watchedSeconds: 3600, completed: true },
              { classId: 'cls-2', watchedSeconds: 1800, completed: true },
            ],
          },
        ],
      };

      mockUserModel.findById.mockResolvedValue(mockUser);
      mockCourseModel.find.mockResolvedValue([
        {
          _id: 'course-101',
          name: 'Quantity Surveying',
          coverImage: 'course.jpg',
          type: 'Recording',
        },
      ]);

      const mockEnrolledStudents = [
        {
          _id: 'user-1',
          createdAt: new Date('2025-01-01'),
          course: mockUser.course,
        },
      ];

      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockEnrolledStudents),
      });

      const result = await service.getMyCoursesLeaderboard('user-1');

      expect(result.courses).toHaveLength(1);
      const c = result.courses[0];
      expect(c.courseName).toBe('Quantity Surveying');
      expect(c.currentStudent.completedClasses).toBe(5);
      // watch minutes = (3600 + 1800)/60 = 90 min = 90 XP
      // completed classes = 5 * 25 = 125 XP
      // Total course XP = 90 + 125 = 215 XP
      expect(c.currentStudent.courseXp).toBe(215);
      expect(c.currentStudent.rank).toBe(1);
    });

    it('should exclude revoked/fee-blocked courses and use last-wins duplicate enrollment', async () => {
      const mockUser = {
        _id: 'user-1',
        course: [
          {
            courseId: 'course-101',
            learningProgress: { totalClasses: 10, completedClasses: 1 },
            classProgress: [
              { classId: 'cls-1', watchedSeconds: 60, completed: false },
            ],
          },
          {
            courseId: 'course-101',
            status: 'active',
            learningProgress: { totalClasses: 10, completedClasses: 2 },
            classProgress: [
              { classId: 'cls-1', watchedSeconds: 600, completed: true },
            ],
          },
          {
            courseId: 'course-202',
            accessRevoked: true,
            learningProgress: { totalClasses: 5, completedClasses: 5 },
            classProgress: [],
          },
        ],
      };

      mockUserModel.findById.mockResolvedValue(mockUser);
      mockCourseModel.find.mockResolvedValue([
        {
          _id: 'course-101',
          name: 'Active Course',
          coverImage: '',
          type: 'Recording',
        },
      ]);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'user-1',
            createdAt: new Date('2025-01-01'),
            course: mockUser.course,
          },
          {
            _id: 'user-revoked',
            createdAt: new Date('2025-01-01'),
            course: [
              { courseId: 'course-101', feeBlocked: true, classProgress: [] },
            ],
          },
        ]),
      });

      const result = await service.getMyCoursesLeaderboard('user-1');
      expect(result.courses).toHaveLength(1);
      expect(result.courses[0].courseId).toBe('course-101');
      expect(result.courses[0].learnerCount).toBe(1);
      // Last-wins entry has 600s = 10 min (10 XP) + 2 completed classes (50 XP) = 60 XP
      expect(result.courses[0].currentStudent.courseXp).toBe(60);
    });

    it('should exclude learners whose enrollment is deactivated or blocked in student_fee_ledgers', async () => {
      const courseId = '507f1f77bcf86cd799439011';
      mockUserModel.findById.mockResolvedValue({
        _id: 'student-active',
        course: [
          {
            courseId,
            learningProgress: { totalClasses: 4, completedClasses: 2 },
            classProgress: [{ classId: 'c1', watchedSeconds: 120, completed: true }],
          },
        ],
      });
      mockCourseModel.findById.mockResolvedValue({
        _id: courseId,
        name: 'Structural Engineering',
        coverImage: '',
        type: 'Recording',
      });
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'student-active',
            name: 'Active',
            createdAt: new Date('2025-01-01'),
            course: [
              {
                courseId,
                learningProgress: { totalClasses: 4, completedClasses: 2 },
                classProgress: [{ classId: 'c1', watchedSeconds: 120, completed: true }],
              },
            ],
          },
          {
            _id: 'student-ledger-hold',
            name: 'Fee Hold',
            createdAt: new Date('2025-01-01'),
            course: [
              {
                courseId,
                learningProgress: { totalClasses: 4, completedClasses: 4 },
                classProgress: [{ classId: 'c1', watchedSeconds: 300, completed: true }],
              },
            ],
          },
          {
            _id: 'student-inactive-enrollment',
            name: 'Deactivated',
            createdAt: new Date('2025-01-01'),
            course: [
              {
                courseId,
                isActive: false,
                learningProgress: { totalClasses: 4, completedClasses: 4 },
                classProgress: [],
              },
            ],
          },
          {
            _id: 'student-user-blocked',
            name: 'Access Blocked',
            accessBlocked: true,
            createdAt: new Date('2025-01-01'),
            course: [
              {
                courseId,
                learningProgress: { totalClasses: 4, completedClasses: 4 },
                classProgress: [],
              },
            ],
          },
        ]),
      });
      mockLedgerDocs = [
        {
          studentId: 'student-ledger-hold',
          courseId,
          feeBlocked: true,
        },
      ];

      const board = await service.getCourseLeaderboard(
        courseId,
        {},
        'student-active',
      );
      expect(board.learners.map((l) => l.id)).toEqual(['student-active']);

      mockLedgerDocs = [
        {
          studentId: 'student-active',
          courseId,
          accessRevoked: true,
        },
      ];
      await expect(
        service.getCourseLeaderboard(courseId, {}, 'student-active'),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
