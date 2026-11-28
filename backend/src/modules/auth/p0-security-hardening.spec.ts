import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { User } from './schemas/user.schema';
import { LoginHistoryService } from '../login-history/login-history.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { UsernameService } from '../profile/services/username.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SignedUrlService } from '../../common/aws/signed-url.service';

describe('P0 Security Hardening: Secure HTTPS Cookies & Review OTP Scoping', () => {
  let controller: AuthController;
  let authService: AuthService;
  let userModel: any;

  const originalEnv = { ...process.env };
  const REVIEW_EMAIL = 'apple-review@zeitnahacademy.com';
  const REVIEW_OTP = '852660';

  beforeEach(async () => {
    process.env.JWT_SECRET = 'p0-access-secret-test-value-32chars!!';
    process.env.JWT_REFRESH_SECRET = 'p0-refresh-secret-test-value-32chars!!';

    userModel = {
      findOne: jest.fn(),
      findById: jest.fn(),
      exists: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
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
        {
          provide: JwtService,
          useValue: {
            sign: jest.fn().mockReturnValue('mock-jwt-token'),
            verify: jest.fn(),
          },
        },
        {
          provide: NotificationsService,
          useValue: { createNotification: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: SignedUrlService,
          useValue: { generateSignedImageUrl: jest.fn(async (k) => k) },
        },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
    authService = module.get<AuthService>(AuthService);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it('sets secure: true and sameSite: "lax" when proxied over HTTPS even if NODE_ENV is unset', () => {
    delete process.env.NODE_ENV;
    const mockRes: any = { cookie: jest.fn(), clearCookie: jest.fn() };
    const mockReq: any = {
      protocol: 'http',
      secure: false,
      headers: {
        'x-forwarded-proto': 'https',
        host: 'zeitnahacademy.com',
        origin: 'https://zeitnahacademy.com',
      },
    };

    (controller as any).setAuthCookies(
      mockRes,
      'access-jwt',
      'refresh-jwt',
      mockReq,
    );

    expect(mockRes.cookie).toHaveBeenCalledWith(
      'token',
      'access-jwt',
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
      }),
    );
    expect(mockRes.cookie).toHaveBeenCalledWith(
      'refreshToken',
      'refresh-jwt',
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
      }),
    );
  });

  it('uses sameSite: "none" with secure: true on cross-origin HTTPS requests and clears with matching options on logout', async () => {
    delete process.env.NODE_ENV;
    const mockRes: any = { cookie: jest.fn(), clearCookie: jest.fn() };
    const crossReq: any = {
      protocol: 'http',
      secure: false,
      headers: {
        'x-forwarded-proto': 'https',
        host: 'api.zeitnahacademy.com',
        origin: 'https://zeitnahacademy.com',
      },
      user: { userId: '507f1f77bcf86cd799439011', deviceId: 'dev_1' },
    };

    (controller as any).setAuthCookies(
      mockRes,
      'access-jwt',
      'refresh-jwt',
      crossReq,
    );
    expect(mockRes.cookie).toHaveBeenCalledWith(
      'token',
      'access-jwt',
      expect.objectContaining({
        secure: true,
        sameSite: 'none',
      }),
    );

    userModel.findById.mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      devices: [{ deviceId: 'dev_1' }],
    });
    await controller.logout(crossReq, mockRes);

    expect(mockRes.clearCookie).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'none' }),
    );
    expect(mockRes.clearCookie).toHaveBeenCalledWith(
      'refreshToken',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'none' }),
    );
  });

  it('rejects wildcard APP_REVIEW_EMAIL, non-bcrypt APP_REVIEW_OTP_HASH, and emails outside APP_REVIEW_ALLOWED_EMAILS', async () => {
    process.env.APP_REVIEW_ACCESS_ENABLED = 'true';
    process.env.APP_REVIEW_OTP_HASH = await bcrypt.hash(REVIEW_OTP, 10);

    process.env.APP_REVIEW_EMAIL = '*@zeitnahacademy.com';
    expect((authService as any).isAppReviewAccount(REVIEW_EMAIL)).toBe(false);

    process.env.APP_REVIEW_EMAIL = REVIEW_EMAIL;
    process.env.APP_REVIEW_OTP_HASH = 'plaintext-not-bcrypt';
    expect((authService as any).isAppReviewAccount(REVIEW_EMAIL)).toBe(false);

    process.env.APP_REVIEW_OTP_HASH = await bcrypt.hash(REVIEW_OTP, 10);
    process.env.APP_REVIEW_ALLOWED_EMAILS = 'other-review@zeitnahacademy.com';
    expect((authService as any).isAppReviewAccount(REVIEW_EMAIL)).toBe(false);

    process.env.APP_REVIEW_ALLOWED_EMAILS = REVIEW_EMAIL;
    expect((authService as any).isAppReviewAccount(REVIEW_EMAIL)).toBe(true);
  });

  it('enforces per-email failed OTP attempt lockout on App Review loginVerifyOtp and resets on loginSendOtp', async () => {
    process.env.APP_REVIEW_ACCESS_ENABLED = 'true';
    process.env.APP_REVIEW_EMAIL = REVIEW_EMAIL;
    process.env.APP_REVIEW_OTP_HASH = await bcrypt.hash(REVIEW_OTP, 10);

    const mockReviewUser: any = {
      _id: '507f1f77bcf86cd799439099',
      email: REVIEW_EMAIL,
      username: 'apple_review',
      role: 'student',
      primaryRole: 'STUDENT',
      otpAttempts: 4,
      account_Status: { isActive: true, isBlocked: false, isDeleted: false },
      devices: [],
    };

    userModel.findOne.mockResolvedValue(mockReviewUser);

    await expect(
      authService.loginVerifyOtp(
        {
          email: REVIEW_EMAIL,
          otp: '000000',
          deviceId: 'dev_review_1',
          deviceType: 'desktop',
          browser: 'Chrome',
          os: 'macOS',
        },
        '17.0.0.1',
      ),
    ).rejects.toThrow(
      new UnauthorizedException(
        'Too many invalid OTP attempts. Please request a new OTP.',
      ),
    );
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: mockReviewUser._id },
      { $set: { otpAttempts: 5 } },
    );

    // Even valid OTP is blocked once otpAttempts >= 5 until loginSendOtp resets
    await expect(
      authService.loginVerifyOtp(
        {
          email: REVIEW_EMAIL,
          otp: REVIEW_OTP,
          deviceId: 'dev_review_1',
          deviceType: 'desktop',
          browser: 'Chrome',
          os: 'macOS',
        },
        '17.0.0.1',
      ),
    ).rejects.toThrow(
      new UnauthorizedException(
        'Too many invalid OTP attempts. Please request a new OTP.',
      ),
    );

    // loginSendOtp resets otpAttempts back to 0
    await authService.loginSendOtp(REVIEW_EMAIL);
    expect(mockReviewUser.otpAttempts).toBe(0);
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: mockReviewUser._id },
      { $set: { otpAttempts: 0 } },
    );
  });
});
