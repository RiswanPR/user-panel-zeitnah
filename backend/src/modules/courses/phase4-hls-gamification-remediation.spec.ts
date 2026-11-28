import {
  BadRequestException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Types, model } from 'mongoose';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';
import { HlsService } from './hls.service';
import { Course } from './schemas/course.schema';
import { ActiveStream } from './schemas/active-stream.schema';
import { CourseEnquiry } from './schemas/course-enquiry.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { EmailService } from '../../common/email/email.service';
import { User, UserSchema } from '../auth/schemas/user.schema';
import {
  calculateStreak,
  evaluateProfileMilestones,
} from '../../common/gamification.helpers';
import { LeaderboardService } from '../leaderboard/leaderboard.service';
import { MessagesGateway } from '../messaging/messages.gateway';
import { CommunityGateway } from '../community/gateways/community.gateway';
import { SubmitReportDto } from '../troubleshoot/dto/submit-report.dto';

describe('Phase 4 HLS, Duration, Gamification, Gateways & DTO Remediation', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it('HlsService.getSecurePlaylist rejects non-.m3u8 and oversized manifests, and proxies multi-bitrate variants', async () => {
    const mockSend = jest.fn();
    const mockSignedUrl = {
      generateSignedVideoUrl: jest.fn((key: string) =>
        Promise.resolve(`https://signed.example/${key}`),
      ),
    };
    const hlsService = new HlsService(
      { bucketName: 'zeitnah-media', s3Client: { send: mockSend } } as any,
      mockSignedUrl as any,
    );

    await expect(
      hlsService.getSecurePlaylist('/courses/101/video.mp4'),
    ).rejects.toThrow(BadRequestException);

    mockSend.mockResolvedValueOnce({
      ContentLength: 10 * 1024 * 1024,
      Body: { transformToString: jest.fn() },
    });
    await expect(
      hlsService.getSecurePlaylist('/courses/101/master.m3u8'),
    ).rejects.toThrow(BadRequestException);

    mockSend.mockResolvedValueOnce({
      ContentLength: 256,
      Body: {
        transformToString: jest
          .fn()
          .mockResolvedValue(
            '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n720p/index.m3u8\nseg.m4s',
          ),
      },
    });
    const masterOut = await hlsService.getSecurePlaylist(
      '/courses/101/master.m3u8',
      {
        rewriteVariantPlaylistUrl: (childKey) =>
          `https://api.example/courses/video/cls1/playlist.m3u8?key=${encodeURIComponent(childKey)}&pt=tick1`,
      },
    );
    expect(masterOut).toContain(
      'https://api.example/courses/video/cls1/playlist.m3u8?key=courses%2F101%2F720p%2Findex.m3u8&pt=tick1',
    );
    expect(masterOut).toContain('https://signed.example/courses/101/seg.m4s');
  });

  it('CoursesController.getSecurePlaylist & CoursesService support ?pt= native HLS tickets and multi-unit durations', async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'phase4-course-hls-secret-key-32chars';

    const courseId = new Types.ObjectId();
    const classId = new Types.ObjectId();
    const userId = new Types.ObjectId().toString();

    const mockCourseModel = {
      findOne: jest.fn().mockResolvedValue({
        _id: courseId,
        type: 'Recording',
        chapters: [
          {
            order: 1,
            classes: [
              {
                _id: classId,
                videoSource: 's3',
                videoUrl: 'hls/course-1/master.m3u8',
                duration: '1 hr 30 min',
              },
            ],
          },
        ],
      }),
    };
    const mockUserModel = {
      findById: jest.fn().mockResolvedValue({
        _id: userId,
        name: 'Safari Learner',
        email: 'safari@zeitnah.com',
        account_Status: { isBlocked: false, isDeleted: false },
        course: [{ courseId: courseId.toString(), status: 'active' }],
      }),
    };
    const mockHlsService = {
      normalizeObjectKey: (k: string) => k.replace(/^\/+/, ''),
      getSecurePlaylist: jest
        .fn()
        .mockResolvedValue('#EXTM3U\nhttps://signed.example/seg.ts'),
      convertVideoToHls: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CoursesController],
      providers: [
        CoursesService,
        { provide: getModelToken(Course.name), useValue: mockCourseModel },
        { provide: getModelToken(User.name), useValue: mockUserModel },
        { provide: getModelToken(ActiveStream.name), useValue: {} },
        { provide: getModelToken(CourseEnquiry.name), useValue: {} },
        {
          provide: SignedUrlService,
          useValue: { generateSignedVideoUrl: jest.fn() },
        },
        { provide: HlsService, useValue: mockHlsService },
        { provide: EmailService, useValue: {} },
        {
          provide: getConnectionToken(),
          useValue: {
            db: {
              collection: jest.fn().mockReturnValue({
                find: jest.fn().mockReturnValue({
                  toArray: jest.fn().mockResolvedValue([]),
                }),
              }),
            },
          },
        },
      ],
    }).compile();

    const coursesService = module.get(CoursesService);
    const coursesController = module.get(CoursesController);

    // Multi-unit duration parser check
    expect((coursesService as any).parseDurationToSeconds('1 hr 30 min')).toBe(
      5400,
    );
    expect(
      (coursesService as any).parseDurationToSeconds('10 min 30 sec'),
    ).toBe(630);

    const playback = await coursesService.getSecureVideoPlayback(
      classId.toString(),
      userId,
    );
    const parsedUrl = new URL(playback.playbackUrl);
    const pt = parsedUrl.searchParams.get('pt') || '';
    expect(pt).toBeTruthy();

    // Native iOS Safari/WKWebView request without Bearer header/cookies uses scoped ?pt= ticket
    const playlist = await coursesController.getSecurePlaylist(
      classId.toString(),
      { user: null },
      pt,
      'hls/course-1/720p/index.m3u8',
    );
    expect(playlist).toContain('#EXTM3U');
    expect(mockHlsService.getSecurePlaylist).toHaveBeenCalledWith(
      'hls/course-1/720p/index.m3u8',
      expect.any(Object),
    );

    // Path traversal outside root HLS prefix is rejected
    await expect(
      coursesController.getSecurePlaylist(
        classId.toString(),
        { user: null },
        pt,
        '../other-course/master.m3u8',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('UserSchema preserves admin finance hold properties and SubmitReportDto accepts sanitized troubleshoot payloads', async () => {
    const TestUserModel = model('Phase4UserSchemaCheck', UserSchema);
    const cid = new Types.ObjectId().toString();
    const doc = new TestUserModel({
      email: 'finance-hold@zeitnah.com',
      feeAccessDenied: true,
      feeBlocked: true,
      accessStatus: 'denied_pending_fee',
      feeAccessReason: 'Installment overdue',
      course: [
        {
          courseId: cid,
          feeAccessDenied: true,
          feeBlocked: true,
          accessStatus: 'denied_pending_fee',
          feeAccessReason: 'Installment overdue',
          holdReason: 'Installment overdue',
          endDate: new Date('2026-12-31T00:00:00.000Z'),
          canAccess: false,
        },
      ],
    });
    expect(doc.feeAccessDenied).toBe(true);
    expect(doc.course[0].holdReason).toBe('Installment overdue');
    expect(doc.course[0].canAccess).toBe(false);

    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const validated = await pipe.transform(
      {
        source: 'troubleshoot_user_report',
        severity: 'medium',
        title: '[Playback Issue] Lesson 1',
        description: 'Stalled at 05:10',
        pageUrl: 'https://zeitnahacademy.com/courses/class/123',
        consoleErrors: [],
        networkErrors: [
          {
            method: 'POST',
            url: '/courses/progress',
            status: 500,
            message: 'Server Error',
            timestamp: new Date().toISOString(),
          },
        ],
        unhandledErrors: [],
        browserInfo: {
          browser: 'Chrome',
          os: 'macOS',
          screenSize: '1440x900',
          userAgent: 'Mozilla/5.0',
        },
      },
      { type: 'body', metatype: SubmitReportDto },
    );
    expect(validated.title).toBe('[Playback Issue] Lesson 1');
  });

  it('calculateStreak resets stale dates, LeaderboardService aligns pagination/XP, and Gateways enforce userId & room membership', async () => {
    expect(calculateStreak(['2024-01-03', '2024-01-02', '2024-01-01'])).toBe(0);
    const todayUtc = new Date().toISOString().slice(0, 10);
    const yesterdayUtc = new Date(Date.now() - 86400000)
      .toISOString()
      .slice(0, 10);
    expect(calculateStreak([todayUtc, yesterdayUtc])).toBe(2);

    const lbService = new LeaderboardService(
      {
        aggregate: jest.fn().mockResolvedValue([]),
        countDocuments: jest.fn().mockResolvedValue(20),
        findById: jest.fn().mockResolvedValue(null),
      } as any,
      {} as any,
      {} as any,
    );
    const lbPage2 = await lbService.getGlobalLeaderboard(
      { page: 2, limit: 10 },
      'u1',
    );
    expect(lbPage2.page).toBe(2);
    expect(lbPage2.totalPages).toBe(2);

    // MessagesGateway enforces conversation membership
    const convId = new Types.ObjectId().toString();
    const mockConvModel = { exists: jest.fn().mockResolvedValue(false) };
    const msgGateway = new MessagesGateway(
      new JwtService({ secret: 's' }),
      mockConvModel as any,
    );
    const joinSpy = jest.fn();
    await msgGateway.handleJoinConversation(
      {
        data: { userId: new Types.ObjectId().toString() },
        join: joinSpy,
      } as any,
      { conversationId: convId },
    );
    expect(joinSpy).not.toHaveBeenCalled();

    // CommunityGateway joins payload.userId instead of sub/undefined
    const commJwt = new JwtService({ secret: 'comm-secret' });
    const commGateway = new CommunityGateway(commJwt);
    const commJoinSpy = jest.fn();
    const token = commJwt.sign({ userId: 'u-comm-42' });
    await commGateway.handleConnection({
      handshake: { auth: { token }, headers: {} },
      data: {},
      join: commJoinSpy,
      disconnect: jest.fn(),
    } as any);
    expect(commJoinSpy).toHaveBeenCalledWith('user_u-comm-42');

    // Refresh tokens must be rejected at socket handshake
    const refreshDisconnectSpy = jest.fn();
    const refreshJoinSpy = jest.fn();
    await commGateway.handleConnection({
      handshake: {
        auth: {
          token: commJwt.sign({ userId: 'u-comm-42', tokenType: 'refresh' }),
        },
        headers: {},
      },
      data: {},
      join: refreshJoinSpy,
      disconnect: refreshDisconnectSpy,
    } as any);
    expect(refreshJoinSpy).not.toHaveBeenCalled();
    expect(refreshDisconnectSpy).toHaveBeenCalled();
  });

  it('Rewrites multi-URI HLS tags, derives request API_URL when env is unset, aligns PROFILE_ABOUT_COMPLETED >= 20, and enforces canUserAccessCourse', async () => {
    delete process.env.API_URL;
    process.env.JWT_SECRET = 'phase4-course-hls-secret-key-32chars';

    const mockSend = jest.fn().mockResolvedValueOnce({
      ContentLength: 256,
      Body: {
        transformToString: jest
          .fn()
          .mockResolvedValue(
            '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio/a.m3u8",ALT-URI="audio/b.m3u8"\nseg0.ts',
          ),
      },
    });
    const hlsService = new HlsService(
      { bucketName: 'zeitnah-media', s3Client: { send: mockSend } } as any,
      {
        generateSignedVideoUrl: jest.fn((key: string) =>
          Promise.resolve(`https://signed.example/${key}`),
        ),
      } as any,
    );
    const playlist = await hlsService.getSecurePlaylist(
      '/courses/101/master.m3u8',
      {
        rewriteVariantPlaylistUrl: (childKey) =>
          `https://dynamic.example/api/courses/video/c1/playlist.m3u8?key=${encodeURIComponent(childKey)}`,
      },
    );
    expect(playlist).toContain(
      'URI="https://dynamic.example/api/courses/video/c1/playlist.m3u8?key=courses%2F101%2Faudio%2Fa.m3u8"',
    );
    expect(playlist).toContain(
      'ALT-URI="https://dynamic.example/api/courses/video/c1/playlist.m3u8?key=courses%2F101%2Faudio%2Fb.m3u8"',
    );

    const courseId = new Types.ObjectId();
    const classId = new Types.ObjectId();
    const studentId = new Types.ObjectId().toString();
    const coursesService = new CoursesService(
      {
        findById: jest
          .fn()
          .mockResolvedValue({ _id: courseId, type: 'Recording' }),
        findOne: jest.fn().mockResolvedValue({
          _id: courseId,
          type: 'Recording',
          chapters: [
            {
              classes: [
                {
                  _id: classId,
                  videoSource: 's3',
                  videoUrl: 'hls/c1/master.m3u8',
                },
              ],
            },
          ],
        }),
      } as any,
      {
        findById: jest.fn().mockResolvedValue({
          _id: studentId,
          role: 'student',
          course: [{ courseId: courseId.toString(), status: 'active' }],
          account_Status: { isActive: true },
        }),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      hlsService,
      {} as any,
      {} as any,
    );

    const controller = new CoursesController(coursesService);
    const playback = await controller.getSecureVideoPlayback(
      classId.toString(),
      {
        user: { userId: studentId },
        protocol: 'https',
        get: (header: string) =>
          header.toLowerCase() === 'host'
            ? 'api.staging.zeitnah.test'
            : undefined,
      },
    );
    expect(playback.playbackUrl).toContain(
      `https://api.staging.zeitnah.test/api/courses/video/${classId.toString()}/playlist.m3u8?pt=`,
    );

    expect(
      await coursesService.canUserAccessCourse(
        courseId.toString(),
        studentId,
        'student',
      ),
    ).toBe(true);
    expect(
      await coursesService.canUserAccessCourse(
        'invalid-id',
        studentId,
        'student',
      ),
    ).toBe(false);

    const shortBioUser: any = { bio: 'Too short bio' }; // < 20 chars
    const shortRes = evaluateProfileMilestones(shortBioUser);
    expect(
      shortRes.newlyAwarded.some((m) => m.id === 'PROFILE_ABOUT_COMPLETED'),
    ).toBe(false);

    const validBioUser: any = {
      bio: 'Civil engineer building bridges cleanly.',
    };
    const validRes = evaluateProfileMilestones(validBioUser);
    expect(
      validRes.newlyAwarded.some((m) => m.id === 'PROFILE_ABOUT_COMPLETED'),
    ).toBe(true);
  });
});
