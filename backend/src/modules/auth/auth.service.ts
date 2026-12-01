import {
  Injectable,
  Logger,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  Optional,
  HttpException,
  HttpStatus,
} from '@nestjs/common';

import { InjectModel } from '@nestjs/mongoose';

import { Model } from 'mongoose';

import * as bcrypt from 'bcrypt';

import * as crypto from 'crypto';
import type { StringValue } from 'ms';

import axios from 'axios';

import { JwtService } from '@nestjs/jwt';

import { EmailService } from '../../common/email/email.service';
import { ResendEmailProvider } from '../../common/email/resend-email.provider';
import { isReservedDocumentationDomain } from '../../common/utils/email-validation.util';
import { normalizeCanonicalPrimaryRole } from '../../common/utils/role-normalization.util';
import { resolveJwtSecrets } from './jwt-secrets.util';
import { emitSessionRevoked } from '../../common/events/session-revocation.bus';
import {
  generateOtpEmailHtml,
  generateOtpEmailText,
  generateSuspiciousLoginEmailHtml,
  generateSuspiciousLoginEmailText,
} from '../../common/templates/email-templates';

import { User, UserDevice, UserDocument } from './schemas/user.schema';

import { LoginVerifyOtpDto } from './dto/login-verify-otp.dto';

import { RegisterSendOtpDto } from './dto/register-send-otp.dto';

import { RegisterVerifyOtpDto } from './dto/register-verify-otp.dto';
import { LoginHistoryService } from '../login-history/login-history.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { UsernameService } from '../profile/services/username.service';
import { NotificationsService } from '../notifications/notifications.service';

type LoginDeviceSnapshot = {
  deviceId?: string;
  deviceType?: string;
  browser?: string;
  os?: string;
  ip?: string;
  location?: string;
};

type SuspiciousLoginResult = {
  isSuspicious: boolean;
  reasons: string[];
};

type LoginRequestMetadata = {
  ip: string;
  location: string;
};

export type AuthenticatedUser = {
  userId: string;
  id?: string;
  name?: string;
  email: string;
  username?: string;
  usernameClaimed?: boolean;
  usernameChangedAt?: Date | null;
  avatar?: string;
  primaryRole: string;
  role: string;
  deviceId: string;
};

type RefreshTokenPayload = {
  userId: string;
  primaryRole?: string;
  role?: string;
  deviceId: string;
  tokenType?: string;
};

type IpApiResponse = {
  success?: boolean;
  status?: string;
  city?: string;
  region?: string;
  regionName?: string;
  country?: string;
};

type PublicIpResponse = {
  ip?: string;
};

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
const DEFAULT_SESSION_EXPIRY_MS = NINETY_DAYS_MS;

function parseDurationToMs(value?: string | number | null): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  const duration = (value || '').trim();

  if (!duration) {
    return null;
  }

  if (/^\d+$/.test(duration)) {
    const seconds = Number(duration);

    return seconds > 0 ? seconds * 1000 : null;
  }

  const match = duration.match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i);

  if (!match) {
    return null;
  }

  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const unitToMs: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };

  return amount > 0 ? amount * unitToMs[unit] : null;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly isDev = process.env.NODE_ENV !== 'production';

  private readonly accessTokenExpiresIn = (process.env.JWT_ACCESS_EXPIRES_IN ||
    '15m') as StringValue;

  private readonly refreshTokenExpiresIn = (process.env
    .JWT_REFRESH_EXPIRES_IN || '90d') as StringValue;

  private readonly accessTokenExpiryMs =
    Number(process.env.JWT_ACCESS_EXPIRES_IN_MS) ||
    parseDurationToMs(this.accessTokenExpiresIn) ||
    15 * 60 * 1000;

  private readonly refreshTokenExpiryMs =
    Number(process.env.JWT_SESSION_EXPIRES_IN_MS) ||
    Number(process.env.JWT_REFRESH_EXPIRES_IN_MS) ||
    parseDurationToMs(this.refreshTokenExpiresIn) ||
    DEFAULT_SESSION_EXPIRY_MS;

  public getAccessTokenExpiryMs(): number {
    return this.accessTokenExpiryMs;
  }

  public getRefreshTokenExpiryMs(): number {
    return this.refreshTokenExpiryMs;
  }

  public getRefreshTokenExpiresIn(): string {
    return this.refreshTokenExpiresIn;
  }

  private static readonly REFRESH_GRACE_WINDOW_MS = 15000;
  private static readonly MAX_GRACE_CACHE_SIZE = 2048;

  private readonly accessTokenSecret: string;
  private readonly refreshTokenSecret: string;
  private readonly recentGraceRotations = new Map<
    string,
    { response: Record<string, any>; expiresAt: number }
  >();

  constructor(
    @InjectModel(User.name)
    private userModel: Model<UserDocument>,
    private loginHistoryService: LoginHistoryService,
    private auditLogsService: AuditLogsService,
    private jwtService: JwtService,
    private usernameService: UsernameService,
    private notificationsService: NotificationsService,
    @Optional()
    private emailService?: EmailService,
  ) {
    const secrets = resolveJwtSecrets();
    this.accessTokenSecret = secrets.accessSecret;
    this.refreshTokenSecret = secrets.refreshSecret;
  }

  private getEmailService(): EmailService {
    if (!this.emailService) {
      this.emailService = new EmailService(new ResendEmailProvider());
    }
    return this.emailService;
  }

  private normalizeSecurityValue(value?: string | null) {
    return (value || '').trim().toLowerCase();
  }

  private escapeHtml(value?: string | null) {
    return (value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  private isPrivateOrLocalIp(ip?: string | null) {
    const value = (ip || '').trim().toLowerCase();

    if (!value) {
      return true;
    }

    if (
      value === '::1' ||
      value === 'localhost' ||
      value.startsWith('fe80:') ||
      value.startsWith('fc') ||
      value.startsWith('fd')
    ) {
      return true;
    }

    const ipv4 = value.startsWith('::ffff:')
      ? value.replace('::ffff:', '')
      : value;
    const parts = ipv4.split('.').map(Number);

    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) {
      return false;
    }

    const [first, second] = parts;

    return (
      first === 10 ||
      first === 127 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 169 && second === 254)
    );
  }

  private normalizeLocation(value?: string | null) {
    const location = (value || '').trim();

    return location && location.toLowerCase() !== 'unknown' ? location : '';
  }

  private async findLocationByIp(ip: string) {
    if (!ip || this.isPrivateOrLocalIp(ip)) {
      return '';
    }

    try {
      const response = await axios.get<IpApiResponse>(
        `https://ipwho.is/${encodeURIComponent(ip)}`,
        {
          params: {
            fields: 'success,city,region,country',
          },
          timeout: 2500,
        },
      );

      const data = response.data;
      if (!data || data.success === false || (data.status && data.status !== 'success')) {
        return '';
      }

      return [data.city, data.region || data.regionName, data.country]
        .filter(Boolean)
        .join(', ');
    } catch {
      return '';
    }
  }

  private async findPublicIp() {
    try {
      const response = await axios.get<PublicIpResponse>(
        'https://api.ipify.org',
        {
          params: {
            format: 'json',
          },
          timeout: 2500,
        },
      );

      return typeof response.data.ip === 'string'
        ? response.data.ip.trim()
        : '';
    } catch {
      return '';
    }
  }

  private resolveLoginMetadata(
    _data: Pick<LoginVerifyOtpDto | RegisterVerifyOtpDto, 'ip' | 'location'>,
    requestIp: string,
  ): LoginRequestMetadata {
    const serverIp = (requestIp || '').trim();
    const ip = serverIp || '127.0.0.1';

    return {
      ip,
      location: 'Unknown',
    };
  }

  private async verifyReviewOtpOrThrow(
    user: UserDocument,
    candidateOtp: string,
    reviewOtpHash: string,
  ): Promise<void> {
    const MAX_OTP_ATTEMPTS = 5;
    const currentAttempts = Number(user.otpAttempts || 0);

    if (currentAttempts >= MAX_OTP_ATTEMPTS) {
      throw new UnauthorizedException(
        'Too many invalid OTP attempts. Please request a new OTP.',
      );
    }

    const isReviewOtpValid = await bcrypt.compare(candidateOtp, reviewOtpHash);
    if (!isReviewOtpValid) {
      const nextAttempts = currentAttempts + 1;
      user.otpAttempts = nextAttempts;

      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { otpAttempts: nextAttempts } },
      );

      this.logAuthEvent('APP_REVIEW_OTP_INVALID', {
        userId: user._id.toString(),
        email: user.email,
        attempt: nextAttempts,
      });

      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        throw new UnauthorizedException(
          'Too many invalid OTP attempts. Please request a new OTP.',
        );
      }

      throw new UnauthorizedException('Invalid OTP');
    }

    if (currentAttempts > 0) {
      user.otpAttempts = 0;
      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { otpAttempts: 0 } },
      );
    }
  }

  private async verifyUserOtpOrThrow(
    user: UserDocument,
    candidateOtp: string,
  ): Promise<void> {
    const MAX_OTP_ATTEMPTS = 5;

    if (!user.otpExpiry || new Date() > user.otpExpiry) {
      throw new UnauthorizedException('OTP expired');
    }

    if (!user.otp) {
      throw new UnauthorizedException('OTP not found');
    }

    const currentAttempts = Number(user.otpAttempts || 0);
    if (currentAttempts >= MAX_OTP_ATTEMPTS) {
      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { otp: null, otpExpiry: null, otpAttempts: 0 } },
      );
      throw new UnauthorizedException(
        'Too many invalid OTP attempts. Please request a new OTP.',
      );
    }

    const isOtpValid = await bcrypt.compare(candidateOtp, user.otp);
    if (!isOtpValid) {
      const nextAttempts = currentAttempts + 1;
      user.otpAttempts = nextAttempts;

      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        user.otp = null;
        user.otpExpiry = null;
        user.otpAttempts = 0;
        await this.userModel.updateOne(
          { _id: user._id },
          { $set: { otp: null, otpExpiry: null, otpAttempts: 0 } },
        );
        throw new UnauthorizedException(
          'Too many invalid OTP attempts. Please request a new OTP.',
        );
      }

      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { otpAttempts: nextAttempts } },
      );
      throw new UnauthorizedException('Invalid OTP');
    }
  }

  private enrichDeviceMetadataAsync(
    userId: unknown,
    deviceId: string,
    ip: string,
  ): void {
    if (!ip || this.isPrivateOrLocalIp(ip)) {
      return;
    }

    // Fire asynchronously in background without blocking authentication response
    (async () => {
      try {
        const location = await this.findLocationByIp(ip);
        if (location) {
          await this.userModel.updateOne(
            { _id: userId, 'devices.deviceId': deviceId },
            { $set: { 'devices.$.location': location } },
          );
        }
      } catch (err: any) {
        this.logger.debug(
          `Background geolocation enrichment skipped: ${err?.message || err}`,
        );
      }
    })();
  }

  private detectSuspiciousLogin(
    knownDevices: LoginDeviceSnapshot[],
    currentDevice: LoginDeviceSnapshot,
  ): SuspiciousLoginResult {
    const reasons: string[] = [];

    const currentDeviceId = this.normalizeSecurityValue(currentDevice.deviceId);
    const currentIp = this.normalizeSecurityValue(currentDevice.ip);
    const currentLocation = this.normalizeSecurityValue(currentDevice.location);
    const currentBrowser = this.normalizeSecurityValue(currentDevice.browser);
    const currentOs = this.normalizeSecurityValue(currentDevice.os);

    const previousDevices = knownDevices.filter((device) =>
      this.normalizeSecurityValue(device.deviceId),
    );

    if (!previousDevices.length) {
      return {
        isSuspicious: false,
        reasons,
      };
    }

    const matchingDevice = previousDevices.find(
      (device) =>
        this.normalizeSecurityValue(device.deviceId) === currentDeviceId,
    );

    if (!matchingDevice) {
      reasons.push('New device');
    }

    const knownIps = previousDevices
      .map((device) => this.normalizeSecurityValue(device.ip))
      .filter(Boolean);

    if (currentIp && knownIps.length && !knownIps.includes(currentIp)) {
      reasons.push('New IP address');
    }

    const knownLocations = previousDevices
      .map((device) => this.normalizeSecurityValue(device.location))
      .filter((location) => location && location !== 'unknown');

    if (
      currentLocation &&
      currentLocation !== 'unknown' &&
      knownLocations.length &&
      !knownLocations.includes(currentLocation)
    ) {
      reasons.push('New location');
    }

    if (matchingDevice) {
      if (
        currentBrowser &&
        this.normalizeSecurityValue(matchingDevice.browser) &&
        this.normalizeSecurityValue(matchingDevice.browser) !== currentBrowser
      ) {
        reasons.push('Browser changed');
      }

      if (
        currentOs &&
        this.normalizeSecurityValue(matchingDevice.os) &&
        this.normalizeSecurityValue(matchingDevice.os) !== currentOs
      ) {
        reasons.push('Operating system changed');
      }
    }

    return {
      isSuspicious: reasons.length > 0,
      reasons,
    };
  }

  private async sendSuspiciousLoginEmail(
    user: UserDocument,
    loginDetails: LoginDeviceSnapshot,
    reasons: string[],
  ) {
    try {
      await this.getEmailService().sendEmail({
        to: user.email,
        subject: 'Security Alert: Suspicious login detected',
        html: generateSuspiciousLoginEmailHtml(
          user.email,
          loginDetails,
          reasons,
        ),
        text: generateSuspiciousLoginEmailText(
          user.email,
          loginDetails,
          reasons,
        ),
      });
    } catch (error) {
      this.logger.warn(
        `Failed to send suspicious login email to ${user.email}: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  private async generateAuthTokens(user: UserDocument, deviceId: string) {
    const rawRole =
      user.primaryRole ||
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

    const basePayload = {
      userId: user._id.toString(),

      primaryRole: canonicalPrimaryRole,

      role: user.role,

      deviceId,
    };

    const accessToken = this.jwtService.sign(
      { ...basePayload, tokenType: 'access' },
      {
        algorithm: 'HS256',
        secret: this.accessTokenSecret,
        expiresIn: this.accessTokenExpiresIn,
      },
    );

    const refreshToken = this.jwtService.sign(
      { jti: crypto.randomUUID(), ...basePayload, tokenType: 'refresh' },
      {
        algorithm: 'HS256',
        secret: this.refreshTokenSecret,
        expiresIn: this.refreshTokenExpiresIn,
      },
    );

    const refreshTokenHash = this.hashRefreshToken(refreshToken);

    return {
      accessToken,

      refreshToken,

      refreshTokenHash,

      refreshTokenExpiry: new Date(Date.now() + this.refreshTokenExpiryMs),
    };
  }

  private hashRefreshToken(token: string): string {
    return `sha256:${crypto.createHash('sha256').update(token).digest('hex')}`;
  }

  private readonly otpSendWindow = new Map<string, number[]>();

  private enforceOtpSendQuota(email: string, ip?: string): void {
    const now = Date.now();
    const WINDOW_MS = 15 * 60 * 1000;
    const MAX_PER_EMAIL = 5;
    const MAX_PER_IP = 15;

    const pruneAndCheck = (bucketKey: string, limit: number) => {
      const prev = this.otpSendWindow.get(bucketKey) || [];
      const recent = prev.filter((ts) => now - ts < WINDOW_MS);
      if (recent.length >= limit) {
        this.otpSendWindow.set(bucketKey, recent);
        throw new HttpException(
          'Too many OTP requests. Please wait before requesting another code.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      recent.push(now);
      this.otpSendWindow.set(bucketKey, recent);
    };

    if (email) {
      pruneAndCheck(`email:${email}`, MAX_PER_EMAIL);
    }
    if (ip && ip !== 'unknown') {
      pruneAndCheck(`ip:${ip}`, MAX_PER_IP);
    }

    // Keep map bounded against cardinality floods
    if (this.otpSendWindow.size > 5000) {
      for (const [k, timestamps] of this.otpSendWindow.entries()) {
        const recent = timestamps.filter((ts) => now - ts < WINDOW_MS);
        if (recent.length === 0) {
          this.otpSendWindow.delete(k);
        }
      }
    }
  }

  private async verifyRefreshTokenHash(
    rawToken: string,
    storedHash?: string | null,
  ): Promise<boolean> {
    if (!rawToken || !storedHash) {
      return false;
    }

    if (storedHash.startsWith('sha256:') || /^[0-9a-f]{64}$/i.test(storedHash)) {
      const expectedHex = storedHash.startsWith('sha256:')
        ? storedHash.slice(7)
        : storedHash;
      if (expectedHex.length !== 64) {
        return false;
      }
      const actualBuf = crypto.createHash('sha256').update(rawToken).digest();
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (actualBuf.length !== expectedBuf.length) {
        return false;
      }
      return crypto.timingSafeEqual(actualBuf, expectedBuf);
    }

    // Legacy pre-rollout bcrypt hash compatibility
    return bcrypt.compare(rawToken, storedHash);
  }

  private isSessionExpired(device: UserDevice): boolean {
    if (!device) return true;
    if (!device.refreshTokenExpiry) {
      if (!device.lastSeen) return true;
      const lastSeenTime = new Date(device.lastSeen).getTime();
      return (
        isNaN(lastSeenTime) ||
        Date.now() - lastSeenTime > this.refreshTokenExpiryMs
      );
    }
    const expiryTime = new Date(device.refreshTokenExpiry).getTime();
    if (isNaN(expiryTime)) return true;
    return Date.now() > expiryTime;
  }

  private removeExpiredSessions(user: UserDocument): string[] {
    if (!Array.isArray(user.devices)) {
      user.devices = [];
      return [];
    }
    const removedIds: string[] = [];
    user.devices = user.devices.filter((device) => {
      if (this.isSessionExpired(device)) {
        if (device?.deviceId) removedIds.push(device.deviceId);
        return false;
      }
      return true;
    });
    return removedIds;
  }

  private async persistDeviceLoginUpdate(
    userId: any,
    deviceId: string,
    isExistingDevice: boolean,
    devicePayload: UserDevice | undefined,
    removedDeviceIds: string[],
    extraSetFields: Record<string, any>,
  ) {
    const pullIds = Array.from(
      new Set(
        removedDeviceIds.filter(
          (id) => Boolean(id) && (!isExistingDevice || id !== deviceId),
        ),
      ),
    );
    if (pullIds.length > 0) {
      await this.userModel.updateOne(
        { _id: userId },
        { $pull: { devices: { deviceId: { $in: pullIds } } } },
      );
    }

    if (isExistingDevice && devicePayload) {
      await this.userModel.updateOne(
        { _id: userId, 'devices.deviceId': deviceId },
        {
          $set: {
            ...extraSetFields,
            'devices.$.refreshToken': devicePayload.refreshToken,
            'devices.$.previousRefreshToken': null,
            'devices.$.previousRefreshGraceUsed': false,
            'devices.$.tokenRotatedAt': null,
            'devices.$.refreshTokenExpiry': devicePayload.refreshTokenExpiry,
            'devices.$.lastSeen': devicePayload.lastSeen,
            'devices.$.ip': devicePayload.ip,
            'devices.$.location': devicePayload.location,
            'devices.$.browser': devicePayload.browser,
            'devices.$.os': devicePayload.os,
          },
        },
      );
      return;
    }

    if (devicePayload) {
      await this.userModel.updateOne(
        { _id: userId },
        {
          $set: extraSetFields,
          $push: { devices: devicePayload },
        },
      );
      return;
    }

    await this.userModel.updateOne(
      { _id: userId },
      { $set: extraSetFields },
    );
  }

  // ==================================================
  // REGISTER SEND OTP
  // ==================================================

  async registerSendOtp(data: RegisterSendOtpDto, ip?: string) {
    const email = (data.email || '').trim().toLowerCase();
    this.enforceOtpSendQuota(email, ip);
    if (
      isReservedDocumentationDomain(email) &&
      process.env.NODE_ENV !== 'test' &&
      process.env.EMAIL_DEV_MODE !== 'true'
    ) {
      throw new BadRequestException(
        'Email address cannot use reserved example or documentation domains (e.g. example.com). Please provide a valid active email address.',
      );
    }
    let user = await this.userModel.findOne({
      email,
    });

    if (user && user.account_Status?.isVerified) {
      this.logAuthEvent('REGISTER_OTP_EXISTING_VERIFIED', { email });
      return {
        message: 'OTP sent successfully',
        email: data.email,
      };
    }

    // Generate OTP
    const otp = crypto.randomInt(100000, 999999).toString();

    // Hash OTP
    const hashedOtp = await bcrypt.hash(otp, 10);

    // Expiry
    const otpExpiry = new Date(Date.now() + 3 * 60 * 1000);

    if (user && !user.account_Status?.isVerified) {
      // Reuse unverified user record to avoid orphan reservations
      user.otp = hashedOtp;
      user.otpExpiry = otpExpiry;
      user.otpAttempts = 0;
      user.name = data.name;
      if (
        !user.username ||
        !this.usernameService.validate(user.username).valid
      ) {
        user.username = await this.usernameService.generateUniqueUsername({
          source: user.username,
          name: data.name,
          email,
          isTaken: async (cand) => {
            const exists = await this.userModel.exists({
              username: cand,
              _id: { $ne: user._id },
            });
            return Boolean(exists);
          },
        });
        if (
          user.usernameClaimed === undefined ||
          user.usernameClaimed === null
        ) {
          user.usernameClaimed = false;
        }
      }
      await this.userModel.updateOne(
        { _id: user._id },
        {
          $set: {
            otp: hashedOtp,
            otpExpiry,
            otpAttempts: 0,
            name: data.name,
            username: user.username,
            usernameClaimed: user.usernameClaimed,
          },
        },
      );
    } else {
      // Generate username candidate
      const chosenUsername = await this.usernameService.generateUniqueUsername({
        name: data.name,
        email,
        isTaken: async (cand) => {
          const exists = await this.userModel.exists({ username: cand });
          return Boolean(exists);
        },
      });

      // Create temporary user
      user = await this.userModel.create({
        name: data.name,

        email,

        username: chosenUsername,

        usernameClaimed: false,

        otp: hashedOtp,

        otpExpiry,

        account_Status: {
          isVerified: false,
          isActive: true,
          lastSeen: new Date(),
          isBlocked: false,
          isDeleted: false,
        },
      });
    }

    await this.auditLogsService.record({
      actor: user._id,
      action: 'REGISTER_OTP_SENT',
      entityType: 'auth',
      entityId: user._id.toString(),
      message: 'Registration OTP sent',
      metadata: {
        email: data.email,
      },
    });

    await this.getEmailService().sendEmail({
      to: data.email,
      subject: `${otp} is your Registration Code - Zeitnah`,
      html: generateOtpEmailHtml(otp, 'Registration'),
      text: generateOtpEmailText(otp, 'Registration'),
    });

    this.logAuthEvent('REGISTER_OTP_SENT', { email: data.email });

    return {
      message: 'OTP sent successfully',

      email: data.email,
    };
  }

  // ==================================================
  // REGISTER VERIFY OTP
  // ==================================================
  async registerVerifyOtp(data: RegisterVerifyOtpDto, ip: string) {
    const email = (data.email || '').trim().toLowerCase();
    const user = await this.userModel.findOne({
      email,
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    if (user.account_Status?.isBlocked || user.account_Status?.isDeleted) {
      throw new UnauthorizedException('Account restricted');
    }
    if (user.account_Status?.isActive === false) {
      throw new UnauthorizedException('Account inactive');
    }

    // VERIFY OTP WITH ATTEMPT LIMIT (also activates newly registered unverified users)
    await this.verifyUserOtpOrThrow(user, data.otp);

    // =========================
    // DEVICE LIMIT SYSTEM
    // =========================

    // Clean up expired device sessions first so stale devices never block registration
    const removedDeviceIds = this.removeExpiredSessions(user);

    const loginMetadata = this.resolveLoginMetadata(data, ip);
    const requestIp = loginMetadata.ip;
    const loginLocation = loginMetadata.location;

    const existingDevice = user.devices.find(
      (device) => device.deviceId === data.deviceId,
    );

    // NEW DEVICE
    if (!existingDevice) {
      // CHECK SAME DEVICE TYPE
      const sameTypeDevice = user.devices.find(
        (device) => device.deviceType === data.deviceType,
      );

      // ASK REPLACEMENT
      if (sameTypeDevice) {
        if (!data.forceLogin) {
          return {
            replaceDevice: true,

            message: `Another ${data.deviceType} device is already logged in`,
          };
        }

        // REMOVE OLD DEVICE
        user.devices = user.devices.filter((device) => {
          if (device.deviceType === data.deviceType) {
            if (device.deviceId) removedDeviceIds.push(device.deviceId);
            return false;
          }
          return true;
        });
      }

      // MAX 2 DEVICES
      if (user.devices.length >= 2) {
        throw new UnauthorizedException('Device limit exceeded');
      }

      // ADD DEVICE
      user.devices.push({
        deviceId: data.deviceId,

        deviceType: data.deviceType,

        browser: data.browser,

        os: data.os,

        ip: requestIp,

        location: loginLocation,

        lastSeen: new Date(),

        refreshToken: null,

        refreshTokenExpiry: null,

        previousRefreshToken: null,

        previousRefreshGraceUsed: false,

        tokenRotatedAt: null,
      });
    }

    // CLEAR OTP
    user.otp = null;
    user.otpExpiry = null;
    user.otpAttempts = 0;
    user.account_Status.isVerified = true;

    const device = user.devices.find(
      (currentDevice) => currentDevice.deviceId === data.deviceId,
    );

    const tokens = await this.generateAuthTokens(user, data.deviceId);

    if (device) {
      device.refreshToken = tokens.refreshTokenHash;
      device.previousRefreshToken = null;
      device.previousRefreshGraceUsed = false;
      device.tokenRotatedAt = null;
      device.refreshTokenExpiry = tokens.refreshTokenExpiry;
      device.lastSeen = new Date();
      device.ip = requestIp;
      device.location = loginLocation;
      device.browser = data.browser;
      device.os = data.os;
    }

    await this.persistDeviceLoginUpdate(
      user._id,
      data.deviceId,
      Boolean(existingDevice),
      device,
      removedDeviceIds,
      {
        otp: null,
        otpExpiry: null,
        otpAttempts: 0,
        'account_Status.isVerified': true,
        'account_Status.lastSeen': new Date(),
      },
    );

    this.enrichDeviceMetadataAsync(user._id, data.deviceId, requestIp);

    await this.loginHistoryService.create({
      user: user._id,

      deviceId: data.deviceId,

      deviceType: data.deviceType,

      browser: data.browser,

      os: data.os,

      ipAddress: requestIp,

      location: loginLocation,

      isSuspicious: false,

      suspiciousReasons: [],
    });

    await this.auditLogsService.record({
      actor: user._id,
      action: 'REGISTER_SUCCESS',
      entityType: 'user',
      entityId: user._id.toString(),
      severity: 'info',
      ipAddress: requestIp,
      deviceId: data.deviceId,
      message: 'User completed registration',
      metadata: {
        deviceType: data.deviceType,
        browser: data.browser,
        os: data.os,
        location: loginLocation,
      },
    });

    this.logAuthEvent('REGISTER_VERIFY_SUCCESS', {
      userId: user._id.toString(),
      deviceId: data.deviceId,
      deviceType: data.deviceType,
    });

    return {
      message: 'Registration successful',

      token: tokens.accessToken,

      accessToken: tokens.accessToken,

      refreshToken: tokens.refreshToken,

      sessionExpiresAt: tokens.refreshTokenExpiry,

      user: {
        id: user._id,

        name: user.name,

        email: user.email,

        username: user.username,

        usernameClaimed: Boolean(user.usernameClaimed),

        primaryRole:
          normalizeCanonicalPrimaryRole(
            user.primaryRole ||
            (user.role === 'teacher'
              ? 'EDUCATOR'
              : user.role === 'recruiter'
                ? 'RECRUITER'
                : user.role === 'admin'
                  ? 'ADMIN'
                  : 'STUDENT'),
          ) || 'STUDENT',

        role: user.role,

        userVerification: user.account_Status?.isVerified,
      },
    };
  }
  private isAppReviewAccount(email?: string | null): boolean {
    if (!email) {
      return false;
    }
    const isEnabled = process.env.APP_REVIEW_ACCESS_ENABLED === 'true';
    if (!isEnabled) {
      return false;
    }
    const configuredEmail = (process.env.APP_REVIEW_EMAIL || '')
      .trim()
      .toLowerCase();
    if (!configuredEmail || configuredEmail.includes('*')) {
      return false;
    }
    const configuredHash = (process.env.APP_REVIEW_OTP_HASH || '').trim();
    if (!configuredHash || !configuredHash.startsWith('$2') || configuredHash.length < 55) {
      return false;
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail !== configuredEmail) {
      return false;
    }

    const allowlistRaw = (process.env.APP_REVIEW_ALLOWED_EMAILS || '').trim();
    if (allowlistRaw) {
      const allowlist = allowlistRaw
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => Boolean(entry) && !entry.includes('*'));
      if (!allowlist.includes(normalizedEmail)) {
        return false;
      }
    }

    return true;
  }

  // ==================================================
  // LOGIN SEND OTP
  // ==================================================

  async loginSendOtp(email: string, ip?: string) {
    const cleanEmail = email ? email.trim().toLowerCase() : email;
    this.enforceOtpSendQuota(cleanEmail, ip);
    if (
      isReservedDocumentationDomain(cleanEmail) &&
      process.env.NODE_ENV !== 'test' &&
      process.env.EMAIL_DEV_MODE !== 'true'
    ) {
      throw new BadRequestException(
        'Email address cannot use reserved example or documentation domains (e.g. example.com). Please provide a valid active email address.',
      );
    }
    const user = await this.userModel.findOne({
      email: cleanEmail,
    });

    if (!user) {
      this.logAuthEvent('LOGIN_OTP_REQUESTED_UNKNOWN_EMAIL', {
        email: cleanEmail,
      });
      return {
        message: 'OTP sent successfully',
      };
    }

    if (user.account_Status?.isBlocked || user.account_Status?.isDeleted) {
      throw new UnauthorizedException('Account restricted');
    }
    if (user.account_Status?.isActive === false) {
      throw new UnauthorizedException('Account inactive');
    }
    if (user.account_Status?.isVerified === false) {
      throw new UnauthorizedException('Account not verified');
    }

    if (this.isAppReviewAccount(cleanEmail)) {
      if (user.role === 'admin' || user.primaryRole === 'ADMIN') {
        this.logAuthEvent('APP_REVIEW_ADMIN_REJECTED', {
          userId: user._id.toString(),
          email: cleanEmail,
        });
        throw new UnauthorizedException(
          'Review access not permitted for privileged accounts',
        );
      }

      // Ensure user has a valid, compliant username (<= 20 chars, schema compliant) before saving
      if (
        !user.username ||
        !this.usernameService.validate(user.username).valid
      ) {
        try {
          const safeUsername =
            await this.usernameService.generateUniqueUsername({
              source: user.username,
              name: user.name,
              email: user.email,
              isTaken: async (cand) => {
                const exists = await this.userModel.exists({
                  username: cand,
                  _id: { $ne: user._id },
                });
                return Boolean(exists);
              },
            });
          user.username = safeUsername;
          if (
            user.usernameClaimed === undefined ||
            user.usernameClaimed === null
          ) {
            user.usernameClaimed = false;
          }
          await this.userModel.updateOne(
            { _id: user._id },
            {
              $set: {
                username: user.username,
                usernameClaimed: user.usernameClaimed,
              },
            },
          );
        } catch (err: any) {
          this.logger.error(
            `Failed to assign valid username in loginSendOtp for review user ${user._id}: ${err?.message}`,
          );
          throw new BadRequestException(
            'Could not assign a valid username to your account. Please contact support.',
          );
        }
      }

      if (Number(user.otpAttempts || 0) >= 5) {
        this.logAuthEvent('APP_REVIEW_OTP_LOCKED', { email: cleanEmail });
        throw new UnauthorizedException(
          'Too many invalid OTP attempts. Account OTP verification is temporarily locked.',
        );
      }

      await this.auditLogsService.record({
        actor: user._id,
        action: 'APP_REVIEW_OTP_REQUESTED',
        entityType: 'auth',
        entityId: user._id.toString(),
        message: 'App review login OTP requested',
        metadata: {
          email: cleanEmail,
        },
      });

      this.logAuthEvent('APP_REVIEW_OTP_REQUESTED', { email: cleanEmail });

      return {
        message: 'OTP sent successfully',
      };
    }

    // Ensure user has a valid, compliant username (<= 20 chars, schema compliant) before saving
    if (!user.username || !this.usernameService.validate(user.username).valid) {
      try {
        const safeUsername = await this.usernameService.generateUniqueUsername({
          source: user.username,
          name: user.name,
          email: user.email,
          isTaken: async (cand) => {
            const exists = await this.userModel.exists({
              username: cand,
              _id: { $ne: user._id },
            });
            return Boolean(exists);
          },
        });
        user.username = safeUsername;
        if (
          user.usernameClaimed === undefined ||
          user.usernameClaimed === null
        ) {
          user.usernameClaimed = false;
        }
      } catch (err: any) {
        this.logger.error(
          `Failed to assign valid username in loginSendOtp for user ${user._id}: ${err?.message}`,
        );
        throw new BadRequestException(
          'Could not assign a valid username to your account. Please contact support.',
        );
      }
    }

    // Generate OTP
    const otp = crypto.randomInt(100000, 999999).toString();

    // Hash OTP
    const hashedOtp = await bcrypt.hash(otp, 10);

    // Expiry
    const otpExpiry = new Date(Date.now() + 3 * 60 * 1000);

    // Save OTP
    user.otp = hashedOtp;
    user.otpExpiry = otpExpiry;
    user.otpAttempts = 0;

    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: {
          otp: hashedOtp,
          otpExpiry,
          otpAttempts: 0,
          username: user.username,
          usernameClaimed: user.usernameClaimed,
        },
      },
    );

    await this.auditLogsService.record({
      actor: user._id,
      action: 'LOGIN_OTP_SENT',
      entityType: 'auth',
      entityId: user._id.toString(),
      message: 'Login OTP sent',
      metadata: {
        email,
      },
    });

    await this.getEmailService().sendEmail({
      to: cleanEmail,
      subject: `${otp} is your Login Verification Code - Zeitnah`,
      html: generateOtpEmailHtml(otp, 'Login'),
      text: generateOtpEmailText(otp, 'Login'),
    });

    this.logAuthEvent('LOGIN_OTP_SENT', { email });

    return {
      message: 'OTP sent successfully',
    };
  }

  // ==================================================
  // LOGIN VERIFY OTP
  // ==================================================
  async loginVerifyOtp(data: LoginVerifyOtpDto, ip: string) {
    const email = (data.email || '').trim().toLowerCase();
    const user = await this.userModel.findOne({
      email,
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    if (user.account_Status?.isBlocked || user.account_Status?.isDeleted) {
      throw new UnauthorizedException('Account restricted');
    }
    if (user.account_Status?.isActive === false) {
      throw new UnauthorizedException('Account inactive');
    }
    if (user.account_Status?.isVerified === false) {
      throw new UnauthorizedException('Account not verified');
    }

    const loginMetadata = this.resolveLoginMetadata(data, ip);
    const requestIp = loginMetadata.ip;
    const loginLocation = loginMetadata.location;

    const isReview = this.isAppReviewAccount(email);

    if (isReview) {
      if (user.role === 'admin' || user.primaryRole === 'ADMIN') {
        this.logAuthEvent('APP_REVIEW_ADMIN_REJECTED', {
          userId: user._id.toString(),
          email,
        });
        throw new UnauthorizedException(
          'Review access not permitted for privileged accounts',
        );
      }

      const reviewOtpHash = (process.env.APP_REVIEW_OTP_HASH || '').trim();
      if (!reviewOtpHash) {
        this.logger.error('APP_REVIEW_OTP_HASH is missing or empty');
        throw new UnauthorizedException('Review authentication unavailable');
      }

      await this.verifyReviewOtpOrThrow(user, data.otp, reviewOtpHash);

      await this.auditLogsService.record({
        actor: user._id,
        action: 'APP_REVIEW_LOGIN_SUCCESS',
        entityType: 'auth',
        entityId: user._id.toString(),
        severity: 'info',
        ipAddress: requestIp,
        deviceId: data.deviceId,
        message: 'Dedicated App Review account authenticated successfully',
        metadata: {
          email,
          deviceType: data.deviceType,
          browser: data.browser,
          os: data.os,
          location: loginLocation,
        },
      });

      this.logAuthEvent('APP_REVIEW_LOGIN_SUCCESS', {
        userId: user._id.toString(),
        email,
        deviceId: data.deviceId,
      });
    } else {
      await this.verifyUserOtpOrThrow(user, data.otp);
    }

    // =========================
    // DEVICE LIMIT SYSTEM
    // =========================

    // Clean up expired device sessions first so stale devices never block login
    const removedDeviceIds = this.removeExpiredSessions(user);

    const knownDevices = [...user.devices];

    const suspiciousLogin = isReview
      ? { isSuspicious: false, reasons: [] }
      : this.detectSuspiciousLogin(knownDevices, {
        deviceId: data.deviceId,
        deviceType: data.deviceType,
        browser: data.browser,
        os: data.os,
        ip: requestIp,
        location: loginLocation,
      });

    const existingDevice = user.devices.find(
      (device) => device.deviceId === data.deviceId,
    );

    // NEW DEVICE
    if (!existingDevice) {
      // CHECK SAME DEVICE TYPE
      const sameTypeDevice = user.devices.find(
        (device) => device.deviceType === data.deviceType,
      );

      // SAME TYPE DEVICE EXISTS
      if (sameTypeDevice) {
        // ASK REPLACE DEVICE
        if (!data.forceLogin && !isReview) {
          return {
            replaceDevice: true,
            message: `Another ${data.deviceType} device is already logged in`,
          };
        }

        // REMOVE OLD DEVICE
        user.devices = user.devices.filter((device) => {
          if (device.deviceType === data.deviceType) {
            if (device.deviceId) removedDeviceIds.push(device.deviceId);
            return false;
          }
          return true;
        });
      }

      // For the dedicated review account, auto-prune oldest device if needed
      // so reviewers are never blocked by a device limit error
      if (isReview) {
        while (user.devices.length >= 2) {
          const popped = user.devices.shift();
          if (popped?.deviceId) removedDeviceIds.push(popped.deviceId);
        }
      } else if (user.devices.length >= 2) {
        throw new UnauthorizedException('Device limit exceeded');
      }

      // ADD NEW DEVICE
      user.devices.push({
        deviceId: data.deviceId,
        deviceType: data.deviceType,
        browser: data.browser,
        os: data.os,
        ip: requestIp,
        location: loginLocation,
        lastSeen: new Date(),
        refreshToken: null,
        refreshTokenExpiry: null,
      });
    }

    await this.loginHistoryService.create({
      user: user._id,
      deviceId: data.deviceId,
      deviceType: data.deviceType,
      browser: data.browser,
      os: data.os,
      ipAddress: requestIp,
      location: loginLocation,
      isSuspicious: suspiciousLogin.isSuspicious,
      suspiciousReasons: suspiciousLogin.reasons,
    });

    if (!isReview) {
      await this.auditLogsService.record({
        actor: user._id,
        action: 'LOGIN_SUCCESS',
        entityType: 'auth',
        entityId: user._id.toString(),
        severity: suspiciousLogin.isSuspicious ? 'warning' : 'info',
        ipAddress: requestIp,
        deviceId: data.deviceId,
        message: suspiciousLogin.isSuspicious
          ? 'User logged in with suspicious signals'
          : 'User logged in',
        metadata: {
          deviceType: data.deviceType,
          browser: data.browser,
          os: data.os,
          location: loginLocation,
          suspiciousReasons: suspiciousLogin.reasons,
        },
      });

      if (suspiciousLogin.isSuspicious) {
        await this.auditLogsService.record({
          actor: user._id,
          action: 'SUSPICIOUS_LOGIN_DETECTED',
          entityType: 'auth',
          entityId: user._id.toString(),
          severity: 'warning',
          ipAddress: requestIp,
          deviceId: data.deviceId,
          message: 'Suspicious login detected',
          metadata: {
            reasons: suspiciousLogin.reasons,
            deviceType: data.deviceType,
            browser: data.browser,
            os: data.os,
            location: loginLocation,
          },
        });

        await this.sendSuspiciousLoginEmail(
          user,
          {
            deviceId: data.deviceId,
            deviceType: data.deviceType,
            browser: data.browser,
            os: data.os,
            ip: requestIp,
            location: loginLocation,
          },
          suspiciousLogin.reasons,
        );
      }

      // Dispatch security.new_login / security.suspicious_activity notification
      try {
        await this.notificationsService.createNotification({
          recipientId: user._id.toString(),
          type: suspiciousLogin.isSuspicious
            ? 'security.suspicious_activity'
            : 'security.new_login',
          category: 'security',
          priority: 'critical',
          title: suspiciousLogin.isSuspicious
            ? 'Suspicious Login Detected'
            : 'New Login to Your Account',
          message: `Signed in on ${data.deviceType || 'device'} (${data.browser || 'browser'}) from ${loginLocation || 'Unknown location'}.`,
          actionUrl: '/active-sessions',
          idempotencyKey: `login_${user._id.toString()}_${data.deviceId}_${Date.now()}`,
        });
      } catch (err: any) {
        // safe fallback
      }
    }
    // =========================
    // GENERATE JWT
    // =========================

    const device = user.devices.find(
      (currentDevice) => currentDevice.deviceId === data.deviceId,
    );

    const tokens = await this.generateAuthTokens(user, data.deviceId);

    if (device) {
      device.refreshToken = tokens.refreshTokenHash;

      device.previousRefreshToken = null;

      device.previousRefreshGraceUsed = false;

      device.tokenRotatedAt = null;

      device.refreshTokenExpiry = tokens.refreshTokenExpiry;

      device.lastSeen = new Date();

      device.ip = requestIp;

      device.location = loginLocation;

      device.browser = data.browser;

      device.os = data.os;
    }

    // Clear OTP and persist state atomically without overwriting concurrent devices
    user.otp = null;
    user.otpExpiry = null;
    user.otpAttempts = 0;

    await this.persistDeviceLoginUpdate(
      user._id,
      data.deviceId,
      Boolean(existingDevice),
      device,
      removedDeviceIds,
      {
        otp: null,
        otpExpiry: null,
        otpAttempts: 0,
        'account_Status.lastSeen': new Date(),
      },
    );

    // Asynchronously enrich IP geolocation metadata without blocking response
    this.enrichDeviceMetadataAsync(user._id, data.deviceId, requestIp);

    this.logAuthEvent('LOGIN_VERIFY_SUCCESS', {
      userId: user._id.toString(),
      deviceId: data.deviceId,
      deviceType: data.deviceType,
      isSuspicious: suspiciousLogin.isSuspicious,
    });

    return {
      message: 'Login successful',

      token: tokens.accessToken,

      accessToken: tokens.accessToken,

      refreshToken: tokens.refreshToken,

      sessionExpiresAt: tokens.refreshTokenExpiry,

      suspiciousLogin: suspiciousLogin.isSuspicious
        ? {
          detected: true,
          reasons: suspiciousLogin.reasons,
        }
        : {
          detected: false,
          reasons: [],
        },

      user: {
        id: user._id,

        name: user.name,

        email: user.email,

        username: user.username,

        usernameClaimed: Boolean(user.usernameClaimed),

        primaryRole:
          normalizeCanonicalPrimaryRole(
            user.primaryRole ||
            (user.role === 'teacher'
              ? 'EDUCATOR'
              : user.role === 'recruiter'
                ? 'RECRUITER'
                : user.role === 'admin'
                  ? 'ADMIN'
                  : 'STUDENT'),
          ) || (user.role === 'admin' ? 'ADMIN' : 'STUDENT'),

        role: user.role,
      },
    };
  }

  private buildGraceCacheKey(
    userId: unknown,
    deviceId: string,
    previousRefreshHash: string,
  ): string {
    return `${String(userId)}:${deviceId}:${previousRefreshHash}`;
  }

  private storeGraceRotation(
    key: string,
    response: Record<string, any>,
    expiresAt: number,
  ): void {
    const now = Date.now();
    for (const [entryKey, entry] of this.recentGraceRotations.entries()) {
      if (entry.expiresAt <= now) {
        this.recentGraceRotations.delete(entryKey);
      }
    }
    while (this.recentGraceRotations.size >= AuthService.MAX_GRACE_CACHE_SIZE) {
      const oldestKey = this.recentGraceRotations.keys().next().value;
      if (!oldestKey) break;
      this.recentGraceRotations.delete(oldestKey);
    }
    this.recentGraceRotations.set(key, { response, expiresAt });
  }

  private consumeGraceRotation(key: string): Record<string, any> | null {
    const entry = this.recentGraceRotations.get(key);
    if (!entry) return null;
    this.recentGraceRotations.delete(key);
    if (Date.now() > entry.expiresAt) {
      return null;
    }
    return entry.response;
  }

  private buildRefreshResponse(
    user: any,
    tokens: {
      accessToken: string;
      refreshToken: string;
      refreshTokenExpiry: Date;
    },
  ) {
    return {
      message: 'Token refreshed successfully',
      token: tokens.accessToken,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      sessionExpiresAt: tokens.refreshTokenExpiry,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        username: user.username,
        usernameClaimed: Boolean(user.usernameClaimed),
        primaryRole:
          normalizeCanonicalPrimaryRole(
            user.primaryRole ||
              (user.role === 'teacher'
                ? 'EDUCATOR'
                : user.role === 'recruiter'
                  ? 'RECRUITER'
                  : user.role === 'admin'
                    ? 'ADMIN'
                    : 'STUDENT'),
          ) || (user.role === 'admin' ? 'ADMIN' : 'STUDENT'),
        role: user.role,
      },
    };
  }

  private async revokeCompromisedDeviceSession(
    userId: unknown,
    deviceId: string,
    reason: string,
  ): Promise<never> {
    await this.userModel.updateOne(
      { _id: userId },
      { $pull: { devices: { deviceId } } },
    );
    emitSessionRevoked({
      userId: String(userId),
      deviceId: String(deviceId),
      reason: 'refresh_token_reuse_or_mismatch',
    });
    this.logAuthEvent('REFRESH_TOKEN_MISMATCH_REVOKED', {
      userId: String(userId),
      deviceId,
      reason,
    });
    throw new UnauthorizedException('Invalid refresh token');
  }

  private isWithinUnusedGraceWindow(device: any): boolean {
    return Boolean(
      device?.previousRefreshToken &&
        !device?.previousRefreshGraceUsed &&
        device?.tokenRotatedAt &&
        Date.now() - new Date(device.tokenRotatedAt).getTime() <
          AuthService.REFRESH_GRACE_WINDOW_MS,
    );
  }

  private async handleGraceWindowRetry(
    user: any,
    deviceId: string,
    currentRefreshHash: string,
    previousRefreshHash: string,
  ) {
    const cacheKey = this.buildGraceCacheKey(
      user._id,
      deviceId,
      previousRefreshHash,
    );
    const cachedResponse = this.consumeGraceRotation(cacheKey);
    const now = new Date();

    if (cachedResponse) {
      // Claim single-use grace retry atomically without minting a second token chain
      const claimResult: any = await this.userModel.updateOne(
        {
          _id: user._id,
          devices: {
            $elemMatch: {
              deviceId,
              previousRefreshToken: previousRefreshHash,
              previousRefreshGraceUsed: { $ne: true },
            },
          },
        },
        {
          $set: {
            'devices.$.previousRefreshToken': null,
            'devices.$.previousRefreshGraceUsed': true,
            'devices.$.lastSeen': now,
            'account_Status.lastSeen': now,
          },
        },
      );

      if (claimResult && claimResult.matchedCount === 0) {
        return this.revokeCompromisedDeviceSession(
          user._id,
          deviceId,
          'Previous refresh token grace retry already consumed',
        );
      }

      await this.auditLogsService.record({
        actor: user._id,
        action: 'TOKEN_REFRESHED',
        entityType: 'auth',
        entityId: user._id.toString(),
        deviceId,
        message: 'Session token refreshed (idempotent grace retry)',
      });
      this.logAuthEvent('REFRESH_TOKEN_SUCCESS', {
        userId: user._id.toString(),
        deviceId,
        usedPreviousToken: true,
        idempotentGraceHit: true,
      });
      return cachedResponse;
    }

    // Cold-cache fallback (e.g. process restart mid-grace): allow at most one rotation and burn grace flag
    const tokens = await this.generateAuthTokens(user, deviceId);
    const fallbackResult: any = await this.userModel.updateOne(
      {
        _id: user._id,
        devices: {
          $elemMatch: {
            deviceId,
            refreshToken: currentRefreshHash,
            previousRefreshToken: previousRefreshHash,
            previousRefreshGraceUsed: { $ne: true },
          },
        },
      },
      {
        $set: {
          'devices.$.previousRefreshToken': null,
          'devices.$.previousRefreshGraceUsed': true,
          'devices.$.tokenRotatedAt': now,
          'devices.$.refreshToken': tokens.refreshTokenHash,
          'devices.$.refreshTokenExpiry': tokens.refreshTokenExpiry,
          'devices.$.lastSeen': now,
          'account_Status.lastSeen': now,
        },
      },
    );

    if (fallbackResult && fallbackResult.matchedCount === 0) {
      return this.revokeCompromisedDeviceSession(
        user._id,
        deviceId,
        'Concurrent replay detected during grace fallback',
      );
    }

    await this.auditLogsService.record({
      actor: user._id,
      action: 'TOKEN_REFRESHED',
      entityType: 'auth',
      entityId: user._id.toString(),
      deviceId,
      message: 'Session token refreshed (single grace fallback)',
    });
    this.logAuthEvent('REFRESH_TOKEN_SUCCESS', {
      userId: user._id.toString(),
      deviceId,
      usedPreviousToken: true,
      idempotentGraceHit: false,
    });
    return this.buildRefreshResponse(user, tokens);
  }

  async refreshToken(refreshToken: string) {
    let payload: RefreshTokenPayload;

    try {
      payload = this.jwtService.verify<RefreshTokenPayload>(refreshToken, {
        secret: this.refreshTokenSecret,
        algorithms: ['HS256'],
      });
    } catch {
      this.logAuthEvent('REFRESH_TOKEN_INVALID', {
        reason: 'JWT verification failed',
      });
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (payload.tokenType && payload.tokenType !== 'refresh') {
      this.logAuthEvent('REFRESH_TOKEN_INVALID_TYPE', {
        userId: payload.userId,
        deviceId: payload.deviceId,
        tokenType: payload.tokenType,
      });
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (!payload?.userId || !payload?.deviceId) {
      this.logAuthEvent('REFRESH_TOKEN_INVALID_PAYLOAD', {
        reason: 'Missing userId or deviceId claim',
      });
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Fetch plain lean object to eliminate Mongoose version key (__v) concurrency conflicts
    const user = await this.userModel.findById(payload.userId).lean();

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.account_Status?.isBlocked || user.account_Status?.isDeleted) {
      throw new UnauthorizedException('Account restricted');
    }
    if (user.account_Status?.isActive === false) {
      throw new UnauthorizedException('Account inactive');
    }
    if (user.account_Status?.isVerified === false) {
      throw new UnauthorizedException('Account not verified');
    }

    const device = user.devices?.find(
      (currentDevice) => currentDevice.deviceId === payload.deviceId,
    );

    if (!device || !device.refreshToken) {
      this.logAuthEvent('REFRESH_TOKEN_FAILED', {
        userId: payload.userId,
        deviceId: payload.deviceId,
        reason: 'Device not found or no refresh token stored',
      });
      throw new UnauthorizedException('Device session expired');
    }

    if (this.isSessionExpired(device)) {
      await this.userModel.updateOne(
        { _id: user._id },
        { $pull: { devices: { deviceId: payload.deviceId } } },
      );

      emitSessionRevoked({
        userId: String(payload.userId),
        deviceId: String(payload.deviceId),
        reason: 'refresh_token_expired',
      });

      this.logAuthEvent('REFRESH_TOKEN_EXPIRED', {
        userId: payload.userId,
        deviceId: payload.deviceId,
        reason: 'Session refresh token expiry exceeded',
      });
      throw new UnauthorizedException('Refresh token expired');
    }

    const isCurrentValid = await this.verifyRefreshTokenHash(
      refreshToken,
      device.refreshToken,
    );

    // Use tokenRotatedAt (never lastSeen) so periodic JwtStrategy lastSeen bumps cannot re-open the grace window
    let isPreviousValid = false;
    if (!isCurrentValid && this.isWithinUnusedGraceWindow(device)) {
      isPreviousValid = await this.verifyRefreshTokenHash(
        refreshToken,
        device.previousRefreshToken!,
      );
    }

    if (!isCurrentValid && !isPreviousValid) {
      // Refresh reuse / mismatch beyond or after single-use grace window: revoke device session immediately
      return this.revokeCompromisedDeviceSession(
        user._id,
        payload.deviceId,
        device.previousRefreshGraceUsed
          ? 'Already-rotated refresh token replayed after grace retry'
          : 'Refresh token hash does not match current or grace window',
      );
    }

    if (isPreviousValid && !isCurrentValid && device.previousRefreshToken) {
      return this.handleGraceWindowRetry(
        user,
        payload.deviceId,
        device.refreshToken,
        device.previousRefreshToken,
      );
    }

    const tokens = await this.generateAuthTokens(user, payload.deviceId);
    const rotatedAt = new Date();
    const activeHashFilter = device.refreshToken;

    // Atomic CAS guard on current refreshToken hash so concurrent rotations cannot overwrite a winner
    const updateResult: any = await this.userModel.updateOne(
      {
        _id: user._id,
        devices: {
          $elemMatch: {
            deviceId: payload.deviceId,
            refreshToken: activeHashFilter,
          },
        },
      },
      {
        $set: {
          'devices.$.previousRefreshToken': activeHashFilter,
          'devices.$.previousRefreshGraceUsed': false,
          'devices.$.tokenRotatedAt': rotatedAt,
          'devices.$.refreshToken': tokens.refreshTokenHash,
          'devices.$.refreshTokenExpiry': tokens.refreshTokenExpiry,
          'devices.$.lastSeen': rotatedAt,
          'account_Status.lastSeen': rotatedAt,
        },
      },
    );

    if (updateResult && updateResult.matchedCount === 0) {
      // Check once whether another concurrent request just rotated this token within the unused 15s grace window
      const latestUser = await this.userModel.findById(payload.userId).lean();
      const latestDevice = latestUser?.devices?.find(
        (d) => d.deviceId === payload.deviceId,
      );
      const graceValid =
        latestDevice &&
        latestDevice.refreshToken &&
        this.isWithinUnusedGraceWindow(latestDevice) &&
        (await this.verifyRefreshTokenHash(
          refreshToken,
          latestDevice.previousRefreshToken!,
        ));

      if (graceValid && latestDevice?.previousRefreshToken) {
        return this.handleGraceWindowRetry(
          user,
          payload.deviceId,
          latestDevice.refreshToken!,
          latestDevice.previousRefreshToken,
        );
      }

      this.logAuthEvent('REFRESH_TOKEN_CONCURRENT_CONFLICT', {
        userId: payload.userId,
        deviceId: payload.deviceId,
      });
      throw new UnauthorizedException('Refresh token already rotated');
    }

    const response = this.buildRefreshResponse(user, tokens);
    this.storeGraceRotation(
      this.buildGraceCacheKey(user._id, payload.deviceId, activeHashFilter),
      response,
      rotatedAt.getTime() + AuthService.REFRESH_GRACE_WINDOW_MS,
    );

    await this.auditLogsService.record({
      actor: user._id,
      action: 'TOKEN_REFRESHED',
      entityType: 'auth',
      entityId: user._id.toString(),
      deviceId: payload.deviceId,
      message: 'Session token refreshed',
    });

    this.logAuthEvent('REFRESH_TOKEN_SUCCESS', {
      userId: payload.userId,
      deviceId: payload.deviceId,
      usedPreviousToken: false,
    });

    return response;
  }

  async getActiveSessions(userData: AuthenticatedUser) {
    const user = await this.userModel.findById(userData.userId);

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const removedExpiredSessions = this.removeExpiredSessions(user);

    if (removedExpiredSessions.length > 0) {
      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { devices: user.devices } },
      );
    }

    const sessions = user.devices.map((device) => ({
      deviceId: device.deviceId,

      deviceType: device.deviceType || 'Unknown',

      browser: device.browser || 'Unknown browser',

      os: device.os || 'Unknown OS',

      ip: device.ip || '',

      location: device.location || 'Unknown',

      lastSeen: device.lastSeen,

      refreshTokenExpiry: device.refreshTokenExpiry,

      isCurrent: device.deviceId === userData.deviceId,
    }));

    return {
      success: true,

      sessions,
    };
  }

  async revokeSession(userData: AuthenticatedUser, deviceId: string) {
    const user = await this.userModel.findById(userData.userId);

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const existingDevice = user.devices.find(
      (device) => device.deviceId === deviceId,
    );

    if (!existingDevice) {
      throw new NotFoundException('Session not found');
    }

    user.devices = user.devices.filter(
      (device) => device.deviceId !== deviceId,
    );

    await this.userModel.updateOne(
      { _id: user._id },
      { $pull: { devices: { deviceId } } },
    );

    emitSessionRevoked({
      userId: String(user._id),
      deviceId: String(deviceId),
      reason: 'session_revoked',
    });

    await this.auditLogsService.record({
      actor: user._id,
      action: 'SESSION_REVOKED',
      entityType: 'session',
      entityId: deviceId,
      severity: deviceId === userData.deviceId ? 'warning' : 'info',
      deviceId: userData.deviceId,
      message: 'User revoked a session',
      metadata: {
        revokedDeviceId: deviceId,
        revokedCurrentSession: deviceId === userData.deviceId,
      },
    });

    return {
      success: true,

      revokedCurrentSession: deviceId === userData.deviceId,

      message: 'Session revoked successfully',
    };
  }

  async logout(userData?: AuthenticatedUser, refreshToken?: string) {
    let targetUserId = userData?.userId;
    let targetDeviceId = userData?.deviceId;

    if (!targetUserId && refreshToken) {
      try {
        const verified = this.jwtService.verify<RefreshTokenPayload>(
          refreshToken,
          {
            secret: this.refreshTokenSecret,
            algorithms: ['HS256'],
            ignoreExpiration: true,
          },
        );
        if (verified?.userId && verified?.deviceId) {
          targetUserId = verified.userId;
          targetDeviceId = verified.deviceId;
        }
      } catch {
        // Malformed or invalid refresh token during logout: cookies are still cleared by controller
      }
    }

    if (!targetUserId) {
      return {
        message: 'Logout successful',
        success: true,
      };
    }

    const user = await this.userModel.findById(targetUserId);

    if (!user) {
      return {
        message: 'Logout successful',
        success: true,
      };
    }

    if (targetDeviceId) {
      user.devices = user.devices.filter(
        (device) => device.deviceId !== targetDeviceId,
      );

      await this.userModel.updateOne(
        { _id: user._id },
        { $pull: { devices: { deviceId: targetDeviceId } } },
      );

      emitSessionRevoked({
        userId: String(user._id),
        deviceId: String(targetDeviceId),
        reason: 'user_logout',
      });
    }

    await this.auditLogsService.record({
      actor: user._id,
      action: 'LOGOUT',
      entityType: 'auth',
      entityId: user._id.toString(),
      deviceId: targetDeviceId,
      message: 'User logged out',
    });

    this.logAuthEvent('LOGOUT_SUCCESS', {
      userId: targetUserId,
      deviceId: targetDeviceId,
    });

    return {
      message: 'Logout successful',

      success: true,
    };
  }

  // ── Structured Auth Diagnostics ──
  // Provides structured, non-sensitive auth event logging for operational diagnostics.
  // MUST NEVER log tokens, OTPs, passwords, cookies, or secrets.
  private logAuthEvent(
    stage: string,
    details: Record<string, unknown> = {},
  ): void {
    const entry = {
      event: 'AUTH',
      stage,
      timestamp: new Date().toISOString(),
      ...details,
    };
    this.logger.log(JSON.stringify(entry));
  }
}
