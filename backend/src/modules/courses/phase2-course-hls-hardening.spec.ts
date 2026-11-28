import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { CoursesService } from './courses.service';
import { HlsService } from './hls.service';
import { Course } from './schemas/course.schema';
import { User } from '../auth/schemas/user.schema';
import { ActiveStream } from './schemas/active-stream.schema';
import { CourseEnquiry } from './schemas/course-enquiry.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { S3Service } from '../../common/aws/s3.service';
import { EmailService } from '../../common/email/email.service';

describe('Phase 2 Courses Access, Ledger ObjectId, Chapter Sort & HLS Hardening', () => {
  let service: CoursesService;
  let mockUserModel: any;
  let mockCourseModel: any;
  let mockSignedUrlService: any;
  let mockLedgerFind: jest.Mock;

  const userId = new Types.ObjectId().toString();
  const courseId = new Types.ObjectId();

  beforeEach(async () => {
    mockUserModel = {
      findById: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    mockCourseModel = {
      find: jest.fn(),
      findById: jest.fn(),
      findOne: jest.fn(),
    };
    mockSignedUrlService = {
      generateSignedImageUrl: jest.fn((k: string) => Promise.resolve(`https://cdn/${k}`)),
      generateSignedVideoUrl: jest.fn((k: string) => Promise.resolve(`https://cdn-video/${k}?sig=1`)),
    };
    mockLedgerFind = jest.fn().mockReturnValue({
      toArray: jest.fn().mockResolvedValue([]),
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoursesService,
        { provide: getModelToken(Course.name), useValue: mockCourseModel },
        { provide: getModelToken(User.name), useValue: mockUserModel },
        {
          provide: getModelToken(ActiveStream.name),
          useValue: {
            findOne: jest.fn(),
            create: jest.fn(),
            updateOne: jest.fn(),
            updateMany: jest.fn(),
          },
        },
        {
          provide: getModelToken(CourseEnquiry.name),
          useValue: { create: jest.fn(), find: jest.fn() },
        },
        { provide: SignedUrlService, useValue: mockSignedUrlService },
        {
          provide: HlsService,
          useValue: {
            getSecurePlaylist: jest.fn(),
            convertVideoToHls: jest.fn(),
          },
        },
        {
          provide: EmailService,
          useValue: { sendEnquiryConfirmation: jest.fn() },
        },
        {
          provide: getConnectionToken(),
          useValue: {
            db: {
              collection: jest.fn().mockReturnValue({
                find: mockLedgerFind,
              }),
            },
          },
        },
      ],
    }).compile();

    service = module.get(CoursesService);
  });

  it('getStudentFeeLedgerMap queries with Types.ObjectId in addition to strings', async () => {
    const map = await (service as any).getStudentFeeLedgerMap({ _id: userId });
    expect(map).toBeInstanceOf(Map);
    expect(mockLedgerFind).toHaveBeenCalledTimes(1);
    const query = mockLedgerFind.mock.calls[0][0];
    const hasObjectIdFilter = query.$or.some(
      (clause: any) =>
        (clause.studentId instanceof Types.ObjectId && clause.studentId.toString() === userId) ||
        (clause.userId instanceof Types.ObjectId && clause.userId.toString() === userId),
    );
    expect(hasObjectIdFilter).toBe(true);
  });

  it('evaluateEnrollmentAccess blocks enrollment.accessBlocked=true and ledger status="revoked"', () => {
    const blockedByFlag = (service as any).evaluateEnrollmentAccess(
      { courseId: courseId.toString(), status: 'active', accessBlocked: true },
      {},
      null,
    );
    expect(blockedByFlag.hasAccess).toBe(false);

    const blockedByLedgerStatus = (service as any).evaluateEnrollmentAccess(
      { courseId: courseId.toString(), status: 'active' },
      {},
      { status: 'revoked' },
    );
    expect(blockedByLedgerStatus.hasAccess).toBe(false);
    expect(blockedByLedgerStatus.accessStatus).toBe('revoked');
  });

  it('sorts chapters by order before granting Recording free-preview access to first two chapters', async () => {
    const ch3FirstInDbId = new Types.ObjectId();
    const ch1LastInDbId = new Types.ObjectId();
    const course = {
      _id: courseId,
      name: 'Recording Out-of-Order Course',
      type: 'Recording',
      chapters: [
        {
          _id: new Types.ObjectId(),
          uniqueCode: 'CH-3',
          order: 3,
          classes: [{ _id: ch3FirstInDbId, title: 'Paid Ch3 Class', videoSource: 's3', videoUrl: 'a.mp4' }],
        },
        {
          _id: new Types.ObjectId(),
          uniqueCode: 'CH-2',
          order: 2,
          classes: [{ _id: new Types.ObjectId(), title: 'Preview Ch2', videoSource: 's3', videoUrl: 'b.mp4' }],
        },
        {
          _id: new Types.ObjectId(),
          uniqueCode: 'CH-1',
          order: 1,
          classes: [{ _id: ch1LastInDbId, title: 'Preview Ch1', videoSource: 's3', videoUrl: 'c.mp4' }],
        },
      ],
    };

    expect((service as any).isFreePreviewClass(course, ch1LastInDbId.toString())).toBe(true);
    expect((service as any).isFreePreviewClass(course, ch3FirstInDbId.toString())).toBe(false);
  });

  it('getSecureVideoPlayback does not sign VdoCipher videoId for non-s3 classes', async () => {
    const vdoClassId = new Types.ObjectId();
    const s3ClassId = new Types.ObjectId();
    const course = {
      _id: courseId,
      type: 'Recording',
      chapters: [
        {
          order: 1,
          classes: [
            { _id: vdoClassId, videoSource: 'vdocipher', videoId: 'vdo-opaque-id-123' },
            { _id: s3ClassId, videoSource: 's3', videoId: 'videos/lesson-2.mp4' },
          ],
        },
      ],
    };

    mockCourseModel.findOne.mockResolvedValue(course);
    mockUserModel.findById.mockResolvedValue({
      _id: userId,
      name: 'Learner',
      email: 'learner@zeitnah.com',
      account_Status: { isBlocked: false, isDeleted: false },
      course: [{ courseId: courseId.toString(), status: 'active' }],
    });

    await expect(service.getSecureVideoPlayback(vdoClassId.toString(), userId)).rejects.toThrow(
      NotFoundException,
    );
    expect(mockSignedUrlService.generateSignedVideoUrl).not.toHaveBeenCalled();

    const s3Res = await service.getSecureVideoPlayback(s3ClassId.toString(), userId);
    expect(s3Res.playbackUrl).toContain('videos/lesson-2.mp4');
    expect(mockSignedUrlService.generateSignedVideoUrl).toHaveBeenCalledWith(
      'videos/lesson-2.mp4',
      86400,
    );
  });

  describe('HlsService.getSecurePlaylist()', () => {
    it('throws NotFoundException on NoSuchKey and signs variant manifests, segments, and URI attributes', async () => {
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

      mockSend.mockRejectedValueOnce({ name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
      await expect(hlsService.getSecurePlaylist('/courses/missing/master.m3u8')).rejects.toThrow(
        NotFoundException,
      );

      const rawPlaylist = [
        '#EXTM3U',
        '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"',
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXT-X-STREAM-INF:BANDWIDTH=800000',
        '720p/index.m3u8',
        'seg-001.m4s',
      ].join('\n');

      mockSend.mockResolvedValueOnce({
        Body: {
          transformToString: jest.fn().mockResolvedValue(rawPlaylist),
        },
      });

      const signedPlaylist = await hlsService.getSecurePlaylist('/courses/101/master.m3u8');
      expect(signedPlaylist).toContain(
        '#EXT-X-KEY:METHOD=AES-128,URI="https://signed.example/courses/101/keys/enc.key"',
      );
      expect(signedPlaylist).toContain(
        '#EXT-X-MAP:URI="https://signed.example/courses/101/init.mp4"',
      );
      expect(signedPlaylist).toContain('https://signed.example/courses/101/720p/index.m3u8');
      expect(signedPlaylist).toContain('https://signed.example/courses/101/seg-001.m4s');
    });
  });

  it('getAllCourses applies case-insensitive regex filter for course type', async () => {
    mockCourseModel.find.mockReturnValue({
      sort: jest.fn().mockResolvedValue([]),
    });

    await service.getAllCourses({ type: 'recording' });

    expect(mockCourseModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        type: {
          $regex: '^recording$',
          $options: 'i',
        },
      }),
    );
  });
});
