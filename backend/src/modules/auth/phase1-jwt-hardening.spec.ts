import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { resolveJwtSecrets } from './jwt-secrets.util';
import { AuthService } from './auth.service';
import { JwtStrategy } from '../strategies/jwt.strategy';
import { User } from './schemas/user.schema';
import { LoginHistoryService } from '../login-history/login-history.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { UsernameService } from '../profile/services/username.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('Phase 1 Auth Hardening — Separate Secrets & Token Types', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('resolveJwtSecrets()', () => {
    it('throws in production when JWT_SECRET is missing', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_SECRET;
      process.env.JWT_REFRESH_SECRET = 'distinct-refresh-secret-value';

      expect(() => resolveJwtSecrets()).toThrow(/JWT_SECRET/);
    });

    it('throws in production when JWT_REFRESH_SECRET is missing (no silent fallback)', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'distinct-access-secret-value';
      delete process.env.JWT_REFRESH_SECRET;

      expect(() => resolveJwtSecrets()).toThrow(/JWT_REFRESH_SECRET/);
    });

    it('throws in any environment when JWT_REFRESH_SECRET equals JWT_SECRET', () => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'identical-secret-value';
      process.env.JWT_REFRESH_SECRET = 'identical-secret-value';

      expect(() => resolveJwtSecrets()).toThrow(/distinct/);
    });

    it('returns distinct access and refresh secrets in non-production even if JWT_REFRESH_SECRET is omitted', () => {
      process.env.NODE_ENV = 'development';
      process.env.JWT_SECRET = 'dev-access-secret';
      delete process.env.JWT_REFRESH_SECRET;

      const secrets = resolveJwtSecrets();
      expect(secrets.accessSecret).toBe('dev-access-secret');
      expect(secrets.refreshSecret).toBeDefined();
      expect(secrets.refreshSecret).not.toBe(secrets.accessSecret);
    });
  });

  describe('AuthService tokenType & secret isolation', () => {
    let authService: AuthService;
    let userModel: any;
    let realJwtService: JwtService;

    beforeEach(async () => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'phase1-access-secret-key-32-chars';
      process.env.JWT_REFRESH_SECRET = 'phase1-refresh-secret-key-32-chars';

      realJwtService = new JwtService({});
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
          { provide: JwtService, useValue: realJwtService },
          {
            provide: NotificationsService,
            useValue: { createNotification: jest.fn().mockResolvedValue({}) },
          },
        ],
      }).compile();

      authService = module.get<AuthService>(AuthService);
    });

    it('signs access token with access secret + tokenType="access" and refresh token with refresh secret + tokenType="refresh"', async () => {
      const tokens = await (authService as any).generateAuthTokens(
        {
          _id: '507f1f77bcf86cd799439011',
          role: 'student',
          primaryRole: 'STUDENT',
        },
        'dev-1',
      );

      const accessDecoded = realJwtService.verify(tokens.accessToken, {
        secret: process.env.JWT_SECRET,
      });
      const refreshDecoded = realJwtService.verify(tokens.refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });

      expect(accessDecoded.tokenType).toBe('access');
      expect(refreshDecoded.tokenType).toBe('refresh');

      // Cross-secret verification must fail
      expect(() =>
        realJwtService.verify(tokens.refreshToken, {
          secret: process.env.JWT_SECRET,
        }),
      ).toThrow();
      expect(() =>
        realJwtService.verify(tokens.accessToken, {
          secret: process.env.JWT_REFRESH_SECRET,
        }),
      ).toThrow();
    });

    it('rejects an access token (or tokenType !== "refresh") submitted to refreshToken()', async () => {
      const forgedAccessSignedWithRefresh = realJwtService.sign(
        {
          userId: '507f1f77bcf86cd799439011',
          deviceId: 'dev-1',
          tokenType: 'access',
        },
        { secret: process.env.JWT_REFRESH_SECRET },
      );

      await expect(
        authService.refreshToken(forgedAccessSignedWithRefresh),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
      expect(userModel.findById).not.toHaveBeenCalled();
    });
  });

  describe('JwtStrategy tokenType enforcement', () => {
    let strategy: JwtStrategy;
    let mockUserModel: any;

    beforeEach(() => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'phase1-access-secret-key-32-chars';
      process.env.JWT_REFRESH_SECRET = 'phase1-refresh-secret-key-32-chars';

      mockUserModel = {
        findById: jest.fn(),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };
      strategy = new JwtStrategy(mockUserModel);
    });

    it('rejects tokens where tokenType is not "access" (e.g. tokenType="refresh")', async () => {
      await expect(
        strategy.validate({
          userId: 'user-1',
          deviceId: 'dev-1',
          tokenType: 'refresh',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid access token'));
      expect(mockUserModel.findById).not.toHaveBeenCalled();
    });

    it('accepts valid access tokens with tokenType="access"', async () => {
      mockUserModel.findById.mockResolvedValue({
        _id: 'user-1',
        name: 'Learner',
        email: 'learner@zeitnah.com',
        role: 'student',
        primaryRole: 'STUDENT',
        account_Status: { isBlocked: false, isDeleted: false },
        devices: [
          {
            deviceId: 'dev-1',
            refreshTokenExpiry: new Date(Date.now() + 86400000),
            lastSeen: new Date(),
          },
        ],
      });

      const user = await strategy.validate({
        userId: 'user-1',
        deviceId: 'dev-1',
        tokenType: 'access',
      });

      expect(user.userId).toBe('user-1');
      expect(user.deviceId).toBe('dev-1');
    });
  });
});
