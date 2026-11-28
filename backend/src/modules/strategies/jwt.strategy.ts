import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';

import { PassportStrategy } from '@nestjs/passport';

import { ExtractJwt, Strategy } from 'passport-jwt';

import { InjectModel } from '@nestjs/mongoose';

import { Model } from 'mongoose';

import { AuthenticatedUser } from '../auth/auth.service';
import { resolveJwtSecrets } from '../auth/jwt-secrets.util';
import { User, UserDocument } from '../../modules/auth/schemas/user.schema';
import { normalizeCanonicalPrimaryRole } from '../../common/utils/role-normalization.util';

type JwtPayload = {
  userId: string;
  primaryRole?: string;
  role?: string;
  deviceId: string;
  tokenType?: string;
};

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly logger = new Logger(JwtStrategy.name);

  constructor(
    @InjectModel(User.name)
    private userModel: Model<UserDocument>,
  ) {
    const { accessSecret } = resolveJwtSecrets();

    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        (req: any) => {
          if (req && req.cookies) {
            return req.cookies.token || req.cookies.accessToken || null;
          }
          return null;
        },
      ]),

      ignoreExpiration: false,

      // ENV JWT SECRET
      secretOrKey: accessSecret,

      // PIN SYMMETRIC ALGORITHM
      algorithms: ['HS256'],
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    if (payload?.tokenType && payload.tokenType !== 'access') {
      this.logAuthEvent('INVALID_TOKEN_TYPE', {
        userId: payload.userId,
        deviceId: payload.deviceId,
        tokenType: payload.tokenType,
      });
      throw new UnauthorizedException('Invalid access token');
    }

    if (!payload?.userId || !payload?.deviceId) {
      throw new UnauthorizedException('Invalid token payload');
    }

    // FIND USER
    const user = await this.userModel.findById(payload.userId);

    if (!user) {
      this.logAuthEvent('USER_NOT_FOUND', {
        userId: payload.userId,
        deviceId: payload.deviceId,
      });
      throw new UnauthorizedException('User not found');
    }

    // BLOCKED / DELETED / INACTIVE / UNVERIFIED ACCOUNT
    if (user.account_Status?.isBlocked || user.account_Status?.isDeleted) {
      this.logAuthEvent('ACCOUNT_RESTRICTED', {
        userId: payload.userId,
        deviceId: payload.deviceId,
      });
      throw new UnauthorizedException('Account restricted');
    }
    if (user.account_Status?.isActive === false) {
      this.logAuthEvent('ACCOUNT_INACTIVE', {
        userId: payload.userId,
        deviceId: payload.deviceId,
      });
      throw new UnauthorizedException('Account inactive');
    }
    if (user.account_Status?.isVerified === false) {
      this.logAuthEvent('ACCOUNT_UNVERIFIED', {
        userId: payload.userId,
        deviceId: payload.deviceId,
      });
      throw new UnauthorizedException('Account not verified');
    }

    // CHECK DEVICE SESSION
    const deviceExists = user.devices.find(
      (device) => device.deviceId === payload.deviceId,
    );

    // DEVICE REMOVED
    if (!deviceExists) {
      this.logAuthEvent('DEVICE_SESSION_EXPIRED', {
        userId: payload.userId,
        deviceId: payload.deviceId,
        reason: 'Device not found in user devices',
      });
      throw new UnauthorizedException('Device session expired');
    }

    if (
      !deviceExists.refreshTokenExpiry ||
      new Date() > new Date(deviceExists.refreshTokenExpiry)
    ) {
      await this.userModel.updateOne(
        {
          _id: payload.userId,
        },
        {
          $pull: {
            devices: {
              deviceId: payload.deviceId,
            },
          },
        },
      );

      this.logAuthEvent('SESSION_EXPIRED', {
        userId: payload.userId,
        deviceId: payload.deviceId,
        reason: 'Refresh token expiry exceeded',
      });
      throw new UnauthorizedException('Session expired');
    }

    // UPDATE LAST SEEN (Throttled to once every 5 minutes to prevent DB write contention)
    const now = Date.now();
    const lastSeenTime = deviceExists.lastSeen
      ? new Date(deviceExists.lastSeen).getTime()
      : 0;
    const FIVE_MINUTES_MS = 5 * 60 * 1000;
    if (now - lastSeenTime > FIVE_MINUTES_MS) {
      await this.userModel.updateOne(
        {
          _id: payload.userId,
          'devices.deviceId': payload.deviceId,
        },
        {
          $set: {
            'devices.$.lastSeen': new Date(now),
            'account_Status.lastSeen': new Date(now),
          },
        },
      );
    }

    // Canonical primary platform identity: Authoritative MongoDB primaryRole
    const rawRole =
      user.primaryRole ||
      payload.primaryRole ||
      (user.role === 'teacher'
        ? 'EDUCATOR'
        : user.role === 'recruiter'
          ? 'RECRUITER'
          : user.role === 'admin'
            ? 'ADMIN'
            : 'STUDENT');

    const canonicalPrimaryRole =
      normalizeCanonicalPrimaryRole(rawRole) ||
      (user.role === 'admin' ? 'ADMIN' : 'STUDENT');

    return {
      userId: payload.userId,
      id: payload.userId,

      name: user.name,
      email: user.email,
      username: user.username,
      usernameClaimed: user.usernameClaimed ?? false,
      usernameChangedAt: user.usernameChangedAt || null,

      primaryRole: canonicalPrimaryRole,
      role: user.role || payload.role || 'student',
      avatar: user.avatar || '',

      deviceId: payload.deviceId,
    };
  }

  private logAuthEvent(
    stage: string,
    details: Record<string, unknown> = {},
  ): void {
    const entry = {
      event: 'AUTH_GUARD',
      stage,
      timestamp: new Date().toISOString(),
      ...details,
    };
    this.logger.warn(JSON.stringify(entry));
  }
}
