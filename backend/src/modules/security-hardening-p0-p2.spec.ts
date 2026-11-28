import { BadRequestException, HttpException, ValidationPipe } from '@nestjs/common';
import { Types } from 'mongoose';
import * as jwt from 'jsonwebtoken';
import {
  IMAGE_MIME_TYPES,
  PDF_MIME_TYPES,
  validateUploadedFile,
} from '../common/utils/file-validation.util';
import { emitSessionRevoked, onSessionRevoked } from '../common/events/session-revocation.bus';
import {
  disconnectRevokedSockets,
  verifyAndValidateSocketUser,
} from '../common/utils/socket-auth.util';
import { TrustedIpThrottlerGuard } from '../common/guards/trusted-ip-throttler.guard';
import { HtmlSanitizerMiddleware } from './community/middlewares/html-sanitizer.middleware';
import { CreateErrorReportDto, UpdateErrorReportDto } from './error-reports/dto/error-report.dto';
import { AddSkillDto } from './skills/dto/add-skill.dto';
import { CreateProjectDto } from './projects/dto/project.dto';
import { ErrorReportsService } from './error-reports/error-reports.service';
import { HlsService } from './courses/hls.service';
import { CoursesController } from './courses/courses.controller';

describe('Security Hardening Regression Suite (P0-P2)', () => {
  describe('P0 Upload Magic-Byte, Extension & Content Validation', () => {
    it('rejects SVG/HTML payloads disguised as PNG or PDF and allows valid headers', () => {
      const svgSpoof: any = {
        originalname: 'avatar.png',
        mimetype: 'image/png',
        size: 32,
        buffer: Buffer.from('<svg onload=alert(1)>'),
      };
      expect(() =>
        validateUploadedFile(svgSpoof, {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          maxBytes: 5 * 1024 * 1024,
        }),
      ).toThrow(BadRequestException);

      const extMismatch: any = {
        originalname: 'malware.html',
        mimetype: 'image/jpeg',
        size: 16,
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      };
      expect(() =>
        validateUploadedFile(extMismatch, {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          maxBytes: 5 * 1024 * 1024,
        }),
      ).toThrow(BadRequestException);

      const validPng: any = {
        originalname: 'profile.png',
        mimetype: 'image/png',
        size: 16,
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      };
      const pngRes = validateUploadedFile(validPng, {
        allowedMimeTypes: IMAGE_MIME_TYPES,
        maxBytes: 5 * 1024 * 1024,
      });
      expect(pngRes.safeExtension).toBe('png');

      const validPdf: any = {
        originalname: 'cv.pdf',
        mimetype: 'application/pdf',
        size: 16,
        buffer: Buffer.from('%PDF-1.7\ncontent'),
      };
      const pdfRes = validateUploadedFile(validPdf, {
        allowedMimeTypes: PDF_MIME_TYPES,
        maxBytes: 10 * 1024 * 1024,
      });
      expect(pdfRes.safeExtension).toBe('pdf');
    });
  });

  describe('P0 Strict DTO Validation & Deep Redaction', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    it('rejects mass-assignment fields on CreateErrorReportDto and invalid UpdateErrorReportDto values', async () => {
      await expect(
        pipe.transform(
          {
            source: 'console_error',
            status: 'resolved',
            priority: 'critical',
            userId: '507f1f77bcf86cd799439011',
          },
          { type: 'body', metatype: CreateErrorReportDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { status: 'invalid-state' },
          { type: 'body', metatype: UpdateErrorReportDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { skillName: 'AutoCAD', extraField: 'blocked' },
          { type: 'body', metatype: AddSkillDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          {
            title: 'Bridge Project',
            startDate: '2025-01-01',
            links: { githubUrl: 'javascript:alert(1)' },
          },
          { type: 'body', metatype: CreateProjectDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('recursively redacts nested tokens, Bearer headers, and ?pt= query params in ErrorReportsService', async () => {
      let savedDoc: any = null;
      const mockModel: any = jest.fn().mockImplementation((doc) => {
        savedDoc = doc;
        return { _id: new Types.ObjectId(), save: jest.fn().mockResolvedValue(true) };
      });
      const service = new ErrorReportsService(mockModel);

      await service.create({
        source: 'video_player',
        authentication: {
          accessToken: 'jwt-access-secret',
          refreshToken: 'jwt-refresh-secret',
          header: 'Bearer abc.def.ghi',
        },
        application: {
          currentUrl: 'https://zeitnahacademy.com/api/courses/video/123/playlist.m3u8?pt=secret_ticket&v=1',
        },
      });

      expect(savedDoc.authentication.accessToken).toBe('[REDACTED]');
      expect(savedDoc.authentication.refreshToken).toBe('[REDACTED]');
      expect(savedDoc.authentication.header).toBe('Bearer [REDACTED]');
      expect(savedDoc.application.currentUrl).toContain('?pt=[REDACTED]&v=1');

      await expect(service.update('not-an-objectid', { status: 'resolved' as any })).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('P1 HLS Prefix Confinement & Host Header Allowlisting', () => {
    it('blocks root-relative, traversal, and external-scheme URIs inside HLS manifests', async () => {
      const hls = new HlsService(
        {
          bucketName: 'zeitnah-media',
          s3Client: {
            send: jest.fn().mockResolvedValue({
              Body: {
                transformToString: jest.fn().mockResolvedValue('#EXTM3U\n/courses/999/secret.ts'),
              },
            }),
          },
        } as any,
        { generateSignedVideoUrl: jest.fn() } as any,
      );

      await expect(hls.getSecurePlaylist('courses/101/master.m3u8')).rejects.toThrow(
        BadRequestException,
      );

      const hlsTraversal = new HlsService(
        {
          bucketName: 'zeitnah-media',
          s3Client: {
            send: jest.fn().mockResolvedValue({
              Body: {
                transformToString: jest.fn().mockResolvedValue('#EXTM3U\n../102/secret.ts'),
              },
            }),
          },
        } as any,
        { generateSignedVideoUrl: jest.fn() } as any,
      );

      await expect(hlsTraversal.getSecurePlaylist('courses/101/master.m3u8')).rejects.toThrow(
        BadRequestException,
      );

      const hlsHttp = new HlsService(
        {
          bucketName: 'zeitnah-media',
          s3Client: {
            send: jest.fn().mockResolvedValue({
              Body: {
                transformToString: jest.fn().mockResolvedValue('#EXTM3U\nhttps://evil.example/seg.ts'),
              },
            }),
          },
        } as any,
        { generateSignedVideoUrl: jest.fn() } as any,
      );

      await expect(hlsHttp.getSecurePlaylist('courses/101/master.m3u8')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects untrusted Host headers when extracting request API base URL', () => {
      const controller = new CoursesController({} as any);
      const evilBase = (controller as any).extractRequestApiBaseUrl({
        headers: { host: 'attacker.evil.com', 'x-forwarded-proto': 'https' },
      });
      expect(evilBase).toBeUndefined();

      const validBase = (controller as any).extractRequestApiBaseUrl({
        headers: { host: 'api.zeitnahacademy.com', 'x-forwarded-proto': 'https' },
      });
      expect(validBase).toBe('https://api.zeitnahacademy.com/api');
    });
  });

  describe('P1 Socket Revocation, Sanitizer & Trusted IP Throttling', () => {
    it('rejects revoked/missing devices and disconnects live sockets on SessionRevocationBus', async () => {
      const secret = 'test-hs256-secret-that-is-sufficiently-long';
      const token = jwt.sign(
        { userId: 'u1', deviceId: 'dev1', tokenType: 'access' },
        secret,
        { algorithm: 'HS256' },
      );

      const fakeJwtService: any = {
        verify: (tok: string, opts: any) => jwt.verify(tok, secret, opts),
      };

      const revokedUserModel: any = {
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({
              account_Status: { isActive: true, isBlocked: false, isDeleted: false },
              devices: [], // dev1 was revoked
            }),
          }),
        }),
      };

      const client: any = { data: {}, disconnect: jest.fn() };
      const denied = await verifyAndValidateSocketUser({
        client,
        token,
        jwtService: fakeJwtService,
        userModel: revokedUserModel,
      });
      expect(denied).toBeNull();

      const activeUserModel: any = {
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({
              account_Status: { isActive: true, isBlocked: false, isDeleted: false },
              devices: [{ deviceId: 'dev1', refreshTokenExpiry: new Date(Date.now() + 60000) }],
            }),
          }),
        }),
      };
      const accepted = await verifyAndValidateSocketUser({
        client,
        token,
        jwtService: fakeJwtService,
        userModel: activeUserModel,
      });
      expect(accepted?.userId).toBe('u1');
      expect(accepted?.deviceId).toBe('dev1');

      const disconnectSpy = jest.fn();
      const server: any = {
        sockets: {
          sockets: new Map([['s1', { data: { userId: 'u1', deviceId: 'dev1' }, disconnect: disconnectSpy }]]),
        },
      };
      const unsubscribe = onSessionRevoked((evt) => disconnectRevokedSockets(server, evt));
      emitSessionRevoked({ userId: 'u1', deviceId: 'dev1', reason: 'test' });
      unsubscribe();
      expect(disconnectSpy).toHaveBeenCalledWith(true);
    });

    it('strips img, style, and unsafe schemes in HtmlSanitizerMiddleware', () => {
      const middleware = new HtmlSanitizerMiddleware();
      const req: any = {
        body: {
          content:
            '<p style="color:red">Hello</p><img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a><a href="https://zeitnahacademy.com">ok</a>',
        },
      };
      const next = jest.fn();
      middleware.use(req, {} as any, next);

      expect(next).toHaveBeenCalled();
      expect(req.body.content).not.toContain('<img');
      expect(req.body.content).not.toContain('style=');
      expect(req.body.content).not.toContain('javascript:');
      expect(req.body.content).toContain('rel="noopener noreferrer"');
    });

    it('uses socket/trusted IP rather than spoofed X-Forwarded-For in TrustedIpThrottlerGuard', async () => {
      const guard = new (TrustedIpThrottlerGuard as any)();
      const tracker = await guard.getTracker({
        ip: '198.51.100.22',
        headers: { 'x-forwarded-for': '1.2.3.4' },
        socket: { remoteAddress: '198.51.100.22' },
      });
      expect(tracker).toBe('198.51.100.22');
      expect(tracker).not.toBe('1.2.3.4');
    });
  });
});
