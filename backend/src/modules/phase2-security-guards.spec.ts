import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import { validateCsrfRequest } from '../common/middleware/csrf-origin.middleware';
import { getTrustProxyConfig } from '../config/proxy.config';
import { JwtStrategy } from './strategies/jwt.strategy';
import { AuthService } from './auth/auth.service';
import { User } from './auth/schemas/user.schema';
import { LoginHistoryService } from './login-history/login-history.service';
import { AuditLogsService } from './audit-logs/audit-logs.service';
import { UsernameService } from './profile/services/username.service';
import { NotificationsService } from './notifications/notifications.service';
import { ErrorReportsController } from './error-reports/error-reports.controller';
import { ErrorReportsService } from './error-reports/error-reports.service';
import { LogClientErrorDto } from './audit-logs/dto/log-client-error.dto';
import { CoursesController } from './courses/courses.controller';
import { CoursesService } from './courses/courses.service';
import { Course } from './courses/schemas/course.schema';
import { ActiveStream } from './courses/schemas/active-stream.schema';
import { CourseEnquiry } from './courses/schemas/course-enquiry.schema';
import { SignedUrlService } from '../common/aws/signed-url.service';
import { HlsService } from './courses/hls.service';
import { EmailService } from '../common/email/email.service';
import { AnnouncementsService } from './announcements/announcements.service';
import { PlatformAnnouncement } from './announcements/platform-announcement.schema';
import { SupportController } from './support/support.controller';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';

describe('Phase 2 Security Hardening — CSRF, OTP Caps, Proxy & Endpoint Guards', () => {
  describe('1. CSRF Protection (validateCsrfRequest)', () => {
    it('allows safe GET requests without Origin/Referer', () => {
      const req: any = { method: 'GET', headers: {}, cookies: {} };
      expect(validateCsrfRequest(req)).toEqual({ allowed: true });
    });

    it('blocks cross-origin POST requests from untrusted Origin or null Origin', () => {
      const evilReq: any = {
        method: 'POST',
        headers: { origin: 'https://evil-attacker.com' },
        cookies: { token: 'abc' },
      };
      expect(validateCsrfRequest(evilReq).allowed).toBe(false);

      const nullOriginReq: any = {
        method: 'POST',
        headers: { origin: 'null' },
        cookies: { token: 'abc' },
      };
      expect(validateCsrfRequest(nullOriginReq).allowed).toBe(false);
    });

    it('blocks cookie-authenticated mutations missing Origin/Referer or missing CSRF header/JSON content-type', () => {
      const missingOriginReq: any = {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        cookies: { refreshToken: 'cookie-val' },
      };
      expect(validateCsrfRequest(missingOriginReq).allowed).toBe(false);

      const simpleFormReq: any = {
        method: 'POST',
        headers: {
          origin: 'https://zeitnahacademy.com',
          'content-type': 'application/x-www-form-urlencoded',
        },
        cookies: { token: 'cookie-val' },
      };
      expect(validateCsrfRequest(simpleFormReq).allowed).toBe(false);
    });

    it('allows cookie-authenticated mutations from allowed Origin with X-Requested-With or application/json', () => {
      const req: any = {
        method: 'POST',
        headers: {
          origin: 'https://zeitnahacademy.com',
          'x-requested-with': 'XMLHttpRequest',
        },
        cookies: { refreshToken: 'cookie-val' },
      };
      expect(validateCsrfRequest(req)).toEqual({ allowed: true });
    });

    it('allows sendBeacon /courses/stop-stream from allowed Origin without custom header', () => {
      const beaconReq: any = {
        method: 'POST',
        originalUrl: '/api/courses/stop-stream',
        headers: {
          origin: 'https://zeitnahacademy.com',
          'content-type': 'application/json',
        },
        cookies: { token: 'cookie-val' },
      };
      expect(validateCsrfRequest(beaconReq)).toEqual({ allowed: true });
    });
  });

  describe('2. Trust Proxy Boundary & JwtStrategy Query Extraction Removal', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...originalEnv };
    });

    it('rejects TRUST_PROXY=true in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.TRUST_PROXY = 'true';
      expect(() => getTrustProxyConfig()).toThrow();
    });

    it('does not extract JWT from ?token= query parameter', () => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'phase2-test-secret';
      const strategy = new JwtStrategy({ findById: jest.fn() } as any);
      const extractor = (strategy as any)._jwtFromRequest;

      const queryReq: any = {
        headers: {},
        cookies: {},
        query: { token: 'leaked-query-jwt' },
      };
      expect(extractor(queryReq)).toBeNull();

      const headerReq: any = {
        headers: { authorization: 'Bearer valid-header-jwt' },
        cookies: {},
        query: {},
      };
      expect(extractor(headerReq)).toBe('valid-header-jwt');
    });
  });

  describe('3. AuthService OTP Brute-Force Cap, Login Metadata & Enumeration', () => {
    let authService: AuthService;
    let userModel: any;

    beforeEach(async () => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'phase2-access-secret-32-chars-min';
      process.env.JWT_REFRESH_SECRET = 'phase2-refresh-secret-32-chars-min';

      userModel = {
        findOne: jest.fn(),
        findById: jest.fn(),
        exists: jest.fn(),
        create: jest.fn(),
        updateOne: jest
          .fn()
          .mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AuthService,
          UsernameService,
          { provide: getModelToken(User.name), useValue: userModel },
          {
            provide: LoginHistoryService,
            useValue: { create: jest.fn().mockResolvedValue({}) },
          },
          {
            provide: AuditLogsService,
            useValue: { record: jest.fn().mockResolvedValue({}) },
          },
          { provide: JwtService, useValue: new JwtService({}) },
          {
            provide: NotificationsService,
            useValue: { createNotification: jest.fn().mockResolvedValue({}) },
          },
        ],
      }).compile();

      authService = module.get<AuthService>(AuthService);
    });

    it('invalidates OTP after 5 failed verification attempts', async () => {
      const hashedOtp = await bcrypt.hash('123456', 10);
      const mockUser: any = {
        _id: new Types.ObjectId(),
        email: 'learner@zeitnah.com',
        otp: hashedOtp,
        otpExpiry: new Date(Date.now() + 60000),
        otpAttempts: 4,
        devices: [],
        account_Status: { isBlocked: false, isDeleted: false },
      };

      userModel.findOne.mockResolvedValue(mockUser);

      await expect(
        authService.loginVerifyOtp(
          {
            email: 'learner@zeitnah.com',
            otp: '000000',
            deviceId: 'dev-1',
            deviceType: 'desktop',
            browser: 'Chrome',
            os: 'macOS',
          },
          '203.0.113.10',
        ),
      ).rejects.toThrow(/Too many invalid OTP attempts/);

      expect(userModel.updateOne).toHaveBeenCalledWith(
        { _id: mockUser._id },
        { $set: { otp: null, otpExpiry: null, otpAttempts: 0 } },
      );
    });

    it('ignores client-supplied ip and location in resolveLoginMetadata', () => {
      const metadata = (authService as any).resolveLoginMetadata(
        { ip: '8.8.8.8', location: 'Spoofed City' },
        '127.0.0.1',
      );
      expect(metadata).toEqual({ ip: '127.0.0.1', location: 'Unknown' });
    });

    it('does not leak account existence on loginSendOtp for unknown email', async () => {
      userModel.findOne.mockResolvedValue(null);
      const res = await authService.loginSendOtp('nonexistent@zeitnah.com');
      expect(res).toEqual({ message: 'OTP sent successfully' });
    });
  });

  describe('4. Hardened Endpoint Guards (ErrorReports, AuditLogs, StopStream, Announcements, Support)', () => {
    it('ErrorReportsController & ErrorReportsService derive userId strictly from req.user, never body', async () => {
      const mockModelInstance = { save: jest.fn().mockResolvedValue({}) };
      const MockErrorReportModel: any = jest
        .fn()
        .mockImplementation((doc) => Object.assign(mockModelInstance, doc));
      const service = new ErrorReportsService(MockErrorReportModel);
      const controller = new ErrorReportsController(service);

      // Forged authentication.userId in body with unauthenticated req.user = null
      const unauthReq: any = {
        headers: { authorization: 'Bearer forged-token' },
        user: null,
      };
      await controller.create(unauthReq, {
        message: 'Err',
        userId: '507f1f77bcf86cd799439011',
        authentication: { userId: '507f1f77bcf86cd799439011' },
      } as any);
      expect(MockErrorReportModel).toHaveBeenCalledWith(
        expect.objectContaining({ userId: undefined }),
      );

      // Authenticated req.user attaches verified ObjectId
      const authReq: any = {
        headers: {},
        user: { userId: '507f1f77bcf86cd799439022' },
      };
      await controller.create(authReq, {
        message: 'Err',
        authentication: { userId: '507f1f77bcf86cd799439011' },
      });
      expect(MockErrorReportModel).toHaveBeenLastCalledWith(
        expect.objectContaining({
          userId: new Types.ObjectId('507f1f77bcf86cd799439022'),
        }),
      );
    });

    it('LogClientErrorDto rejects non-whitelisted fields and oversized message strings', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      await expect(
        pipe.transform(
          { message: 'x'.repeat(1001) },
          { type: 'body', metatype: LogClientErrorDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { message: 'ok', extraMaliciousField: 'flood' },
          { type: 'body', metatype: LogClientErrorDto },
        ),
      ).rejects.toThrow();
    });

    it('CoursesController.stopStream rejects raw body.userId without session or valid stopToken, and accepts valid stopToken', async () => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'phase2-stop-stream-secret';

      const mockActiveStreamModel = {
        findOneAndUpdate: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };
      const coursesService = new CoursesService(
        {} as any,
        {} as any,
        mockActiveStreamModel as any,
        {} as any,
        {} as any,
        {} as any,
      );
      const coursesController = new CoursesController(coursesService);

      // Unauthenticated request with raw userId in body -> rejected
      expect(() =>
        coursesController.stopStream(
          { deviceId: 'dev-1', userId: 'victim-id' },
          { user: null },
        ),
      ).toThrow(UnauthorizedException);

      const classId = new Types.ObjectId().toString();
      const validToken = coursesService.generateStopStreamToken(
        'user-123',
        'dev-1',
        classId,
      );

      // Tampered or wrong deviceId token -> rejected
      expect(() =>
        coursesController.stopStream(
          { deviceId: 'dev-other', classId, stopToken: validToken },
          { user: null },
        ),
      ).toThrow(UnauthorizedException);

      // Valid stopToken matching deviceId & classId -> allowed
      const ok = await coursesController.stopStream(
        { deviceId: 'dev-1', classId, stopToken: validToken },
        { user: null },
      );
      expect(ok).toEqual({ success: true });
      expect(mockActiveStreamModel.updateMany).toHaveBeenCalledWith(
        { userId: 'user-123', deviceId: 'dev-1', status: 'ACTIVE', classId },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'ENDED' }),
        }),
      );
    });

    it('AnnouncementsService.getAnnouncementById enforces published/active state and audience eligibility', async () => {
      const annId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const mockAnnouncementModel = { findOne: jest.fn() };
      const mockUserModel = {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ _id: userId, course: [] }),
        }),
      };

      const service = new AnnouncementsService(
        mockAnnouncementModel as any,
        mockUserModel as any,
      );

      // Draft announcement -> NotFoundException for non-admin
      mockAnnouncementModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: annId,
          status: 'DRAFT',
          isPublished: false,
          audience: 'ALL_USERS',
        }),
      });
      await expect(
        service.getAnnouncementById(
          annId.toHexString(),
          userId.toHexString(),
          'student',
        ),
      ).rejects.toThrow(NotFoundException);

      // Published TEACHERS announcement requested by student -> ForbiddenException
      mockAnnouncementModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: annId,
          status: 'PUBLISHED',
          isPublished: true,
          audience: 'TEACHERS',
        }),
      });
      await expect(
        service.getAnnouncementById(
          annId.toHexString(),
          userId.toHexString(),
          'student',
        ),
      ).rejects.toThrow(ForbiddenException);

      // Published STUDENTS announcement requested by student -> allowed
      mockAnnouncementModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: annId,
          title: 'Student Update',
          status: 'PUBLISHED',
          isPublished: true,
          audience: 'STUDENTS',
        }),
      });
      const ann = await service.getAnnouncementById(
        annId.toHexString(),
        userId.toHexString(),
        'student',
      );
      expect(ann.title).toBe('Student Update');
    });

    it('SupportController.submitTicket applies OptionalJwtAuthGuard', () => {
      const submitTicketMethod = Object.getOwnPropertyDescriptor(
        SupportController.prototype,
        'submitTicket',
      )?.value;
      const guards = Reflect.getMetadata(GUARDS_METADATA, submitTicketMethod);
      expect(guards).toContain(OptionalJwtAuthGuard);
    });
  });
});
