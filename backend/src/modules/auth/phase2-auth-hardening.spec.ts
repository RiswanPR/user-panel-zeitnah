import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import { Types, model } from 'mongoose';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from '../strategies/jwt.strategy';
import { User, UserSchema } from './schemas/user.schema';
import { LoginHistoryService } from '../login-history/login-history.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { UsernameService } from '../profile/services/username.service';
import { NotificationsService } from '../notifications/notifications.service';
import { validateCsrfRequest } from '../../common/middleware/csrf-origin.middleware';

describe('Phase 2 Auth Concurrency, Grace Window, Role Enum & CSRF Hardening', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe('AuthService.refreshToken()', () => {
    let authService: AuthService;
    let userModel: any;
    let jwtService: JwtService;

    beforeEach(async () => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'phase2-access-secret-key-32-chars';
      process.env.JWT_REFRESH_SECRET = 'phase2-refresh-secret-key-32-chars';

      userModel = {
        findById: jest.fn(),
        findOne: jest.fn(),
        updateOne: jest
          .fn()
          .mockResolvedValue({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
      };

      const module: TestingModule = await Test.createTestingModule({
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
              generateUniqueUsername: jest.fn().mockResolvedValue('learner_p2'),
            },
          },
          {
            provide: NotificationsService,
            useValue: { createNotification: jest.fn().mockResolvedValue(undefined) },
          },
        ],
      }).compile();

      authService = module.get(AuthService);
      jwtService = module.get(JwtService);
    });

    it('rejects losing concurrent refreshToken call when CAS update matches 0 rows', async () => {
      const userId = new Types.ObjectId().toString();
      const refreshToken = jwtService.sign(
        { userId, deviceId: 'dev-race', tokenType: 'refresh' },
        { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
      );
      const hashedRefreshToken = await bcrypt.hash(refreshToken, 4);

      userModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: userId,
          email: 'race@zeitnah.com',
          role: 'student',
          primaryRole: 'STUDENT',
          account_Status: { isBlocked: false, isDeleted: false, isActive: true, isVerified: true },
          devices: [
            {
              deviceId: 'dev-race',
              refreshToken: hashedRefreshToken,
              previousRefreshToken: null,
              tokenRotatedAt: null,
              refreshTokenExpiry: new Date(Date.now() + 86400000),
              lastSeen: new Date(),
            },
          ],
        }),
      });

      userModel.updateOne.mockResolvedValueOnce({
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
      });

      await expect(authService.refreshToken(refreshToken)).rejects.toThrow(
        new UnauthorizedException('Refresh token already rotated'),
      );

      expect(userModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: userId,
          devices: {
            $elemMatch: {
              deviceId: 'dev-race',
              refreshToken: hashedRefreshToken,
            },
          },
        }),
        expect.any(Object),
      );
    });

    it('does not extend previousRefreshToken 15s grace window when lastSeen is recently updated', async () => {
      const userId = new Types.ObjectId().toString();
      const oldRefreshToken = jwtService.sign(
        { jti: 'old-jti', userId, deviceId: 'dev-grace', tokenType: 'refresh' },
        { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
      );
      const currentRefreshToken = jwtService.sign(
        { jti: 'new-jti', userId, deviceId: 'dev-grace', tokenType: 'refresh' },
        { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
      );

      userModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: userId,
          email: 'grace@zeitnah.com',
          role: 'student',
          primaryRole: 'STUDENT',
          account_Status: { isBlocked: false, isDeleted: false, isActive: true, isVerified: true },
          devices: [
            {
              deviceId: 'dev-grace',
              refreshToken: await bcrypt.hash(currentRefreshToken, 4),
              previousRefreshToken: await bcrypt.hash(oldRefreshToken, 4),
              tokenRotatedAt: new Date(Date.now() - 25000), // 25s ago (> 15s grace window)
              lastSeen: new Date(), // 0s ago from JwtStrategy heartbeat
              refreshTokenExpiry: new Date(Date.now() + 86400000),
            },
          ],
        }),
      });

      await expect(authService.refreshToken(oldRefreshToken)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(userModel.updateOne).toHaveBeenCalledWith(
        { _id: userId },
        { $pull: { devices: { deviceId: 'dev-grace' } } },
      );
    });

    it('accepts previousRefreshToken within 15s of tokenRotatedAt', async () => {
      const userId = new Types.ObjectId().toString();
      const oldRefreshToken = jwtService.sign(
        { jti: 'old-jti-2', userId, deviceId: 'dev-grace-ok', tokenType: 'refresh' },
        { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
      );
      const currentRefreshToken = jwtService.sign(
        { jti: 'new-jti-2', userId, deviceId: 'dev-grace-ok', tokenType: 'refresh' },
        { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '7d' },
      );

      userModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: userId,
          email: 'grace2@zeitnah.com',
          role: 'student',
          primaryRole: 'STUDENT',
          account_Status: { isBlocked: false, isDeleted: false, isActive: true, isVerified: true },
          devices: [
            {
              deviceId: 'dev-grace-ok',
              refreshToken: await bcrypt.hash(currentRefreshToken, 4),
              previousRefreshToken: await bcrypt.hash(oldRefreshToken, 4),
              tokenRotatedAt: new Date(Date.now() - 5000), // 5s ago (< 15s)
              lastSeen: new Date(Date.now() - 5000),
              refreshTokenExpiry: new Date(Date.now() + 86400000),
            },
          ],
        }),
      });

      const res = await authService.refreshToken(oldRefreshToken);
      expect(res.refreshToken).toEqual(expect.any(String));
      expect(res.accessToken).toEqual(expect.any(String));
    });
  });

  describe('JwtStrategy.validate() active/verified enforcement', () => {
    let strategy: JwtStrategy;
    let mockUserModel: any;

    beforeEach(() => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'phase2-access-secret-key-32-chars';
      process.env.JWT_REFRESH_SECRET = 'phase2-refresh-secret-key-32-chars';
      mockUserModel = {
        findById: jest.fn(),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };
      strategy = new JwtStrategy(mockUserModel);
    });

    it('rejects inactive or unverified users even with an unexpired token', async () => {
      mockUserModel.findById.mockResolvedValueOnce({
        _id: 'user-inactive',
        role: 'student',
        primaryRole: 'STUDENT',
        account_Status: { isBlocked: false, isDeleted: false, isActive: false, isVerified: true },
        devices: [{ deviceId: 'dev-1', refreshTokenExpiry: new Date(Date.now() + 86400000) }],
      });

      await expect(
        strategy.validate({ userId: 'user-inactive', deviceId: 'dev-1', tokenType: 'access' }),
      ).rejects.toThrow(new UnauthorizedException('Account inactive'));

      mockUserModel.findById.mockResolvedValueOnce({
        _id: 'user-unverified',
        role: 'student',
        primaryRole: 'STUDENT',
        account_Status: { isBlocked: false, isDeleted: false, isActive: true, isVerified: false },
        devices: [{ deviceId: 'dev-1', refreshTokenExpiry: new Date(Date.now() + 86400000) }],
      });

      await expect(
        strategy.validate({ userId: 'user-unverified', deviceId: 'dev-1', tokenType: 'access' }),
      ).rejects.toThrow(new UnauthorizedException('Account not verified'));
    });
  });

  describe('UserSchema ADMIN primaryRole & CSRF exact path & cookie precedence', () => {
    it('allows primaryRole="ADMIN" in UserSchema validation', () => {
      const TestUserModel = model('Phase2UserSchemaCheck', UserSchema);
      const doc = new TestUserModel({
        email: 'admin@zeitnah.com',
        role: 'admin',
        primaryRole: 'ADMIN',
      });
      const validationErr = doc.validateSync();
      expect(validationErr?.errors?.primaryRole).toBeUndefined();
    });

    it('blocks query-string smuggling of /courses/stop-stream in CSRF middleware', () => {
      const smuggledReq: any = {
        method: 'POST',
        originalUrl: '/api/courses/class/123/progress?redirect=/courses/stop-stream',
        url: '/api/courses/class/123/progress?redirect=/courses/stop-stream',
        cookies: { accessToken: 'cookie-jwt' },
        headers: {
          origin: 'https://zeitnahacademy.com',
          // missing x-requested-with custom header
        },
      };

      const smuggledRes = validateCsrfRequest(smuggledReq);
      expect(smuggledRes.allowed).toBe(false);

      const legitimateBeaconReq: any = {
        method: 'POST',
        originalUrl: '/api/courses/stop-stream?t=1',
        url: '/api/courses/stop-stream?t=1',
        cookies: { accessToken: 'cookie-jwt' },
        headers: {
          origin: 'https://zeitnahacademy.com',
        },
      };

      const beaconRes = validateCsrfRequest(legitimateBeaconReq);
      expect(beaconRes.allowed).toBe(true);
    });

    it('uses SameSite=none in production when COOKIE_CROSS_SITE=true even over HTTPS req', () => {
      process.env.NODE_ENV = 'production';
      process.env.COOKIE_CROSS_SITE = 'true';

      const controller = new AuthController({} as AuthService);

      const mockReq: any = {
        secure: true,
        headers: { 'x-forwarded-proto': 'https' },
      };

      const opts = (controller as any).getAuthCookieOptions(mockReq);
      expect(opts.sameSite).toBe('none');
      expect(opts.secure).toBe(true);
    });
  });
});
