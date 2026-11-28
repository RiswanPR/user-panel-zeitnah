import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
  UnauthorizedException,
  Optional,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import { AuthenticatedUser, AuthService } from './auth.service';
import { SignedUrlService } from '../../common/aws/signed-url.service';

import { LoginSendOtpDto } from './dto/login-send-otp.dto';

import { LoginVerifyOtpDto } from './dto/login-verify-otp.dto';

import { RegisterSendOtpDto } from './dto/register-send-otp.dto';

import { RegisterVerifyOtpDto } from './dto/register-verify-otp.dto';

import { RefreshTokenDto } from './dto/refresh-token.dto';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { Throttle } from '@nestjs/throttler';
import { getTrustedClientIp } from '../../config/proxy.config';

type AuthenticatedRequest = Request & {
  user: AuthenticatedUser;
};

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Optional() private readonly signedUrlService?: SignedUrlService,
  ) { }

  private isHttpsRequest(req?: Request): boolean {
    if (!req) return false;
    if ((req as any).secure || req.protocol === 'https') {
      return true;
    }

    const forwardedProto = this.getHeaderValue(req, 'x-forwarded-proto');
    if (
      forwardedProto &&
      forwardedProto
        .split(',')
        .some((proto) => proto.trim().toLowerCase() === 'https')
    ) {
      return true;
    }

    const originOrReferer =
      this.getHeaderValue(req, 'origin') ||
      this.getHeaderValue(req, 'referer') ||
      '';
    return originOrReferer.trim().toLowerCase().startsWith('https://');
  }

  private getAuthCookieOptions(req?: Request) {
    const isProduction = process.env.NODE_ENV === 'production';
    const isHttps = isProduction || this.isHttpsRequest(req);
    const cookieDomain = process.env.COOKIE_DOMAIN || undefined;

    const rawSameSite = (process.env.COOKIE_SAMESITE || '')
      .trim()
      .toLowerCase();
    let sameSite: 'lax' | 'strict' | 'none' = 'lax';
    if (rawSameSite === 'none' && isHttps) {
      sameSite = 'none';
    } else if (rawSameSite === 'strict') {
      sameSite = 'strict';
    } else if (rawSameSite === 'lax') {
      sameSite = 'lax';
    } else if (isProduction && process.env.COOKIE_CROSS_SITE === 'true') {
      sameSite = 'none';
    } else if (isHttps && req) {
      const originHeader = this.getHeaderValue(req, 'origin') || '';
      const hostHeader = (this.getHeaderValue(req, 'host') || '').toLowerCase();
      try {
        const originHost = originHeader
          ? new URL(originHeader).host.toLowerCase()
          : '';
        if (originHost && hostHeader && originHost !== hostHeader) {
          sameSite = 'none';
        }
      } catch {
        // Keep safer default 'lax' on malformed origin
      }
    }

    return {
      httpOnly: true,
      secure: isHttps,
      sameSite,
      path: '/',
      ...(isHttps && cookieDomain ? { domain: cookieDomain } : {}),
    };
  }

  private setAuthCookies(
    res: Response,
    token?: string,
    refreshToken?: string,
    req?: Request,
  ) {
    const cookieOptions = this.getAuthCookieOptions(req);
    const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
    const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
    const accessTokenMaxAge =
      (typeof this.authService?.getAccessTokenExpiryMs === 'function'
        ? this.authService.getAccessTokenExpiryMs()
        : null) ||
      Number(process.env.JWT_ACCESS_EXPIRES_IN_MS) ||
      FIFTEEN_MINUTES_MS;
    const refreshTokenMaxAge =
      (typeof this.authService?.getRefreshTokenExpiryMs === 'function'
        ? this.authService.getRefreshTokenExpiryMs()
        : null) ||
      Number(process.env.JWT_SESSION_EXPIRES_IN_MS) ||
      Number(process.env.JWT_REFRESH_EXPIRES_IN_MS) ||
      NINETY_DAYS_MS;

    if (token) {
      res.cookie('token', token, {
        ...cookieOptions,
        maxAge: accessTokenMaxAge,
      });
    }

    if (refreshToken) {
      res.cookie('refreshToken', refreshToken, {
        ...cookieOptions,
        maxAge: refreshTokenMaxAge,
      });
    }
  }

  private clearAuthCookies(res: Response, req?: Request) {
    const cookieOptions = this.getAuthCookieOptions(req);
    res.clearCookie('token', cookieOptions);
    res.clearCookie('accessToken', cookieOptions);
    res.clearCookie('refreshToken', cookieOptions);
  }

  private getHeaderValue(req: Request, headerName: string) {
    if (!req?.headers) {
      return undefined;
    }
    const value = req.headers[headerName.toLowerCase()];

    return Array.isArray(value) ? value[0] : value;
  }

  private normalizeIp(ip?: string | null) {
    if (!ip) {
      return '';
    }

    let normalizedIp = ip.split(',')[0].trim();

    if (normalizedIp.startsWith('::ffff:')) {
      normalizedIp = normalizedIp.replace('::ffff:', '');
    }

    if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(normalizedIp)) {
      normalizedIp = normalizedIp.replace(/:\d+$/, '');
    }

    return normalizedIp;
  }

  private getClientIp(req: Request) {
    return getTrustedClientIp(req);
  }

  // TEST ROUTE
  @Get()
  test() {
    return {
      success: true,

      message: 'Backend Connected Successfully',
    };
  }

  // =========================
  // REGISTER
  // =========================

  @Post('register/send-otp')
  @Throttle({
    default: {
      limit: 3,
      ttl: 60000,
    },
  })
  async registerSendOtp(
    @Body()
    body: RegisterSendOtpDto,
    @Req()
    req?: Request,
  ) {
    return await this.authService.registerSendOtp(
      body,
      req ? this.getClientIp(req) : undefined,
    );
  }

  @Throttle({
    default: {
      limit: 5,
      ttl: 60000,
    },
  })
  @Post('register/verify-otp')
  async registerVerifyOtp(
    @Body()
    body: RegisterVerifyOtpDto,

    @Req()
    req: Request,

    @Res({ passthrough: true })
    res: Response,
  ) {
    const result = await this.authService.registerVerifyOtp(
      body,
      this.getClientIp(req),
    );

    if (result?.token || result?.accessToken) {
      this.setAuthCookies(
        res,
        result.token || result.accessToken,
        result.refreshToken,
        req,
      );
    }

    return result;
  }

  // =========================
  // LOGIN
  // =========================
  @Throttle({
    default: {
      limit: 3,
      ttl: 60000,
    },
  })
  @Post('login/send-otp')
  async loginSendOtp(
    @Body()
    body: LoginSendOtpDto,
    @Req()
    req?: Request,
  ) {
    return await this.authService.loginSendOtp(
      body.email,
      req ? this.getClientIp(req) : undefined,
    );
  }

  @Throttle({
    default: {
      limit: 5,
      ttl: 60000,
    },
  })
  @Post('login/verify-otp')
  async loginVerifyOtp(
    @Body()
    body: LoginVerifyOtpDto,

    @Req()
    req: Request,

    @Res({ passthrough: true })
    res: Response,
  ) {
    const result = await this.authService.loginVerifyOtp(
      body,
      this.getClientIp(req),
    );

    if (result?.token || result?.accessToken) {
      this.setAuthCookies(
        res,
        result.token || result.accessToken,
        result.refreshToken,
        req,
      );
    }

    return result;
  }

  @Throttle({
    default: {
      limit: 10,
      ttl: 60000,
    },
  })
  @Post('refresh-token')
  async refreshToken(
    @Body()
    body: RefreshTokenDto,

    @Req()
    req: Request,

    @Res({ passthrough: true })
    res: Response,
  ) {
    const refreshTokenToUse = body?.refreshToken || req.cookies?.refreshToken;
    if (!refreshTokenToUse) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const result = await this.authService.refreshToken(refreshTokenToUse);

    if (result?.accessToken || result?.token) {
      this.setAuthCookies(
        res,
        result.accessToken || result.token,
        result.refreshToken,
        req,
      );
    }

    return result;
  }

  // =========================
  // CURRENT USER
  // =========================

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async getMe(@Req() req: AuthenticatedRequest) {
    const rawAvatar = (req.user as any).avatar || '';
    let signedAvatar = rawAvatar;
    if (rawAvatar && this.signedUrlService) {
      signedAvatar =
        await this.signedUrlService.generateSignedImageUrl(rawAvatar);
    }

    return {
      success: true,

      user: {
        id: req.user.userId || (req.user as any).id,
        userId: req.user.userId,
        name: req.user.name,
        email: req.user.email,
        username: req.user.username,
        usernameClaimed: req.user.usernameClaimed ?? false,
        primaryRole: req.user.primaryRole,
        role: req.user.role,
        deviceId: req.user.deviceId,
        avatar: signedAvatar,
      },
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get('sessions')
  getActiveSessions(@Req() req: AuthenticatedRequest) {
    return this.authService.getActiveSessions(req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('sessions/:deviceId')
  revokeSession(
    @Req()
    req: AuthenticatedRequest,

    @Param('deviceId')
    deviceId: string,
  ) {
    return this.authService.revokeSession(req.user, deviceId);
  }

  @Post('logout')
  @UseGuards(OptionalJwtAuthGuard)
  logout(
    @Req() req: Request & { user?: AuthenticatedUser },
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookieRefreshToken =
      (req as any)?.cookies?.refreshToken || (req as any)?.body?.refreshToken;
    this.clearAuthCookies(res, req);
    return this.authService.logout(req.user, cookieRefreshToken);
  }
}
