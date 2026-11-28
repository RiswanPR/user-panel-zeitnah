import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { Types } from 'mongoose';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { User } from './schemas/user.schema';
import { LoginHistoryService } from '../login-history/login-history.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { UsernameService } from '../profile/services/username.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('Phase 4 Auth Remediation — Registration OTP, SHA-256 Refresh, Concurrency & Expired Logout', () => {
  const originalEnv = { ...process.env };
  let authService: AuthService;
  let authController: AuthController;
  let userModel: any;
  let jwtService: JwtService;

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'phase4-access-secret-key-32-chars!!';
    process.env.JWT_REFRESH_SECRET = 'phase4-refresh-secret-key-32-chars!';
    process.env.JWT_ACCESS_EXPIRES_IN = '30m';
    process.env.JWT_REFRESH_EXPIRES_IN = '7d';

    userModel = {
      findById: jest.fn(),
      findOne: jest.fn(),
      exists: jest.fn(),
      create: jest.fn(),
      updateOne: jest
        .fn()
        .mockResolvedValue({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        AuthService,
        JwtService,
        { provide: getModelToken(User.name), useValue: userModel },
        {
          provide: LoginHistoryService,
          useValue: { create: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: AuditLogsService,
          useValue: { record: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: UsernameService,
          useValue: {
            generateUniqueUsername: jest.fn().mockResolvedValue('new_learner_01'),
          },
        },
        {
          provide: NotificationsService,
          useValue: { createNotification: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();

    authService = module.get(AuthService);
    authController = module.get(AuthController);
    jwtService = module.get(JwtService);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it('registerVerifyOtp activates a newly registered unverified user (isVerified: false -> true)', async () => {
    const userId = new Types.ObjectId();
    const otpHash = await bcrypt.hash('123456', 4);

    userModel.findOne.mockResolvedValue({
      _id: userId,
      email: 'newbie@zeitnah.com',
      name: 'New User',
      username: 'newbie',
      usernameClaimed: false,
      role: 'student',
      primaryRole: 'STUDENT',
      otp: otpHash,
      otpExpiry: new Date(Date.now() + 300000),
      otpAttempts: 0,
      account_Status: {
        isVerified: false,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      },
      devices: [],
    });

    const result: any = await authService.registerVerifyOtp(
      {
        name: 'New User',
        email: 'newbie@zeitnah.com',
        otp: '123456',
        deviceId: 'dev-reg-1',
        deviceType: 'desktop',
        browser: 'Chrome',
        os: 'macOS',
      },
      '127.0.0.1',
    );

    expect(result.accessToken).toEqual(expect.any(String));
    expect(result.refreshToken).toEqual(expect.any(String));
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: userId },
      expect.objectContaining({
        $set: expect.objectContaining({
          'account_Status.isVerified': true,
        }),
      }),
    );
  });

  it('uses SHA-256 + jti for refresh tokens so >72-byte tokens sharing the same userId never collide', async () => {
    const userId = new Types.ObjectId().toString();
    const t1 = jwtService.sign(
      {
        jti: crypto.randomUUID(),
        userId,
        primaryRole: 'STUDENT',
        role: 'student',
        deviceId: 'dev-sha-1',
        tokenType: 'refresh',
      },
      { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
    );
    const t2 = jwtService.sign(
      {
        jti: crypto.randomUUID(),
        userId,
        primaryRole: 'STUDENT',
        role: 'student',
        deviceId: 'dev-sha-1',
        tokenType: 'refresh',
      },
      { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
    );

    const t2Hash = `sha256:${crypto.createHash('sha256').update(t2).digest('hex')}`;
    userModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: userId,
        email: 'sha@zeitnah.com',
        role: 'student',
        primaryRole: 'STUDENT',
        account_Status: {
          isBlocked: false,
          isDeleted: false,
          isActive: true,
          isVerified: true,
        },
        devices: [
          {
            deviceId: 'dev-sha-1',
            refreshToken: t2Hash,
            previousRefreshToken: null,
            tokenRotatedAt: null,
            refreshTokenExpiry: new Date(Date.now() + 86400000),
          },
        ],
      }),
    });

    // t1 is NOT accepted against t2's SHA-256 hash even though userId/headers are identical
    await expect(authService.refreshToken(t1)).rejects.toThrow(
      new UnauthorizedException('Invalid refresh token'),
    );

    // t2 IS accepted and stored as a sha256: digest with a unique jti claim
    const rotated = await authService.refreshToken(t2);
    expect(rotated.refreshToken).not.toBe(t2);
    const decodedRotated: any = jwtService.decode(rotated.refreshToken);
    expect(decodedRotated.jti).toEqual(expect.any(String));
  });

  it('concurrent refresh caller recovers cleanly when another tab rotated within the 15s grace window', async () => {
    const userId = new Types.ObjectId().toString();
    const rawToken = jwtService.sign(
      { jti: 'jti-1', userId, deviceId: 'dev-conc', tokenType: 'refresh' },
      { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
    );
    const rawHash = `sha256:${crypto.createHash('sha256').update(rawToken).digest('hex')}`;
    const winnerHash = `sha256:${crypto.createHash('sha256').update('winner').digest('hex')}`;

    userModel.findById
      .mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          _id: userId,
          email: 'conc@zeitnah.com',
          role: 'student',
          primaryRole: 'STUDENT',
          account_Status: { isBlocked: false, isDeleted: false, isActive: true, isVerified: true },
          devices: [
            {
              deviceId: 'dev-conc',
              refreshToken: rawHash,
              previousRefreshToken: null,
              tokenRotatedAt: null,
              refreshTokenExpiry: new Date(Date.now() + 86400000),
            },
          ],
        }),
      })
      .mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          _id: userId,
          email: 'conc@zeitnah.com',
          role: 'student',
          primaryRole: 'STUDENT',
          account_Status: { isBlocked: false, isDeleted: false, isActive: true, isVerified: true },
          devices: [
            {
              deviceId: 'dev-conc',
              refreshToken: winnerHash,
              previousRefreshToken: rawHash,
              tokenRotatedAt: new Date(Date.now() - 2000),
              refreshTokenExpiry: new Date(Date.now() + 86400000),
            },
          ],
        }),
      });

    userModel.updateOne
      .mockResolvedValueOnce({ acknowledged: true, matchedCount: 0, modifiedCount: 0 })
      .mockResolvedValueOnce({ acknowledged: true, matchedCount: 1, modifiedCount: 1 });

    const res = await authService.refreshToken(rawToken);
    expect(res.accessToken).toEqual(expect.any(String));
    expect(res.refreshToken).toEqual(expect.any(String));
  });

  it('re-logging in with an expired same deviceId pulls the stale subdoc instead of pushing behind it', async () => {
    const userId = new Types.ObjectId();
    const otpHash = await bcrypt.hash('654321', 4);

    userModel.findOne.mockResolvedValue({
      _id: userId,
      email: 'relogin@zeitnah.com',
      name: 'Relogin User',
      role: 'student',
      primaryRole: 'STUDENT',
      otp: otpHash,
      otpExpiry: new Date(Date.now() + 300000),
      otpAttempts: 0,
      account_Status: { isVerified: true, isActive: true, isBlocked: false, isDeleted: false },
      devices: [
        {
          deviceId: 'dev-same',
          deviceType: 'desktop',
          refreshToken: 'sha256:old',
          refreshTokenExpiry: new Date(Date.now() - 10000), // expired
          lastSeen: new Date(Date.now() - 10000),
        },
      ],
    });

    await authService.loginVerifyOtp(
      {
        email: 'relogin@zeitnah.com',
        otp: '654321',
        deviceId: 'dev-same',
        deviceType: 'desktop',
        browser: 'Chrome',
        os: 'macOS',
      },
      '127.0.0.1',
    );

    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: userId },
      { $pull: { devices: { deviceId: { $in: ['dev-same'] } } } },
    );
  });

  it('logout clears cookies and revokes device session from refreshToken cookie when access token expired', async () => {
    const userId = new Types.ObjectId();
    const refreshToken = jwtService.sign(
      { userId: userId.toString(), deviceId: 'dev-exp', tokenType: 'refresh' },
      { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
    );
    userModel.findById.mockResolvedValue({
      _id: userId,
      devices: [{ deviceId: 'dev-exp' }],
    });

    const clearCookie = jest.fn();
    const cookie = jest.fn();
    const req: any = {
      user: undefined,
      cookies: { refreshToken },
      headers: {},
      protocol: 'https',
      secure: true,
    };
    const res: any = { clearCookie, cookie };

    const out = await authController.logout(req, res);
    expect(out.success).toBe(true);
    expect(clearCookie).toHaveBeenCalledWith('token', expect.any(Object));
    expect(clearCookie).toHaveBeenCalledWith('refreshToken', expect.any(Object));
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: userId },
      { $pull: { devices: { deviceId: 'dev-exp' } } },
    );

    // Cookie maxAge derives from JWT_ACCESS_EXPIRES_IN (30m) & JWT_REFRESH_EXPIRES_IN (7d)
    (authController as any).setAuthCookies(res, 'acc', 'ref', req);
    expect(cookie).toHaveBeenCalledWith(
      'token',
      'acc',
      expect.objectContaining({ maxAge: 30 * 60 * 1000 }),
    );
    expect(cookie).toHaveBeenCalledWith(
      'refreshToken',
      'ref',
      expect.objectContaining({ maxAge: 7 * 24 * 60 * 60 * 1000 }),
    );
  });
});
