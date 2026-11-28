import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';

const PRESERVED_HTTP_ERROR_FIELDS = [
  'feeBlocked',
  'accessReason',
  'accessStatus',
  'feeDeadline',
  'enrollmentEndDate',
  'isExpired',
  'courseId',
] as const;

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    // Detect Mongoose CastError (invalid ObjectId) before status determination
    const isCastError =
      exception instanceof Error &&
      (exception.name === 'CastError' ||
        (exception.name === 'BSONError' &&
          /invalid.*objectid|must be.*24 character/i.test(exception.message)));

    const isMongooseValidationError =
      exception instanceof Error &&
      exception.name === 'ValidationError' &&
      !(exception instanceof HttpException);

    const status =
      isCastError || isMongooseValidationError
        ? HttpStatus.BAD_REQUEST
        : exception instanceof HttpException
          ? exception.getStatus()
          : HttpStatus.INTERNAL_SERVER_ERROR;

    const correlationId = request.headers['x-correlation-id'] || uuidv4();

    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'Something went wrong on our end. Please try again later.';
    const preservedMetadata: Record<string, unknown> = {};

    if (isCastError) {
      // Mongoose/BSON invalid ID — client sent a malformed identifier
      code = 'INVALID_ID_FORMAT';
      message = 'The provided ID format is invalid.';
    } else if (isMongooseValidationError) {
      code = 'VALIDATION_ERROR';
      message = exception.message || 'The submitted data failed validation.';
    } else if (exception instanceof HttpException) {
      const responseBody = exception.getResponse() as any;
      const rawMsg = responseBody?.message || exception.message;
      if (Array.isArray(rawMsg)) {
        const uniqueMessages = Array.from(
          new Set(
            rawMsg.map((m) =>
              typeof m === 'string' ? m.trim() : JSON.stringify(m),
            ),
          ),
        );
        message = uniqueMessages.join(', ');
      } else if (typeof rawMsg === 'string') {
        message = rawMsg;
      } else {
        message = JSON.stringify(rawMsg);
      }
      code = responseBody?.code || responseBody?.error || 'HTTP_EXCEPTION';

      if (status < 500 && responseBody && typeof responseBody === 'object') {
        for (const field of PRESERVED_HTTP_ERROR_FIELDS) {
          if (responseBody[field] !== undefined) {
            preservedMetadata[field] = responseBody[field];
          }
        }
      }

      // Keep it somewhat generic if it's a 500
      if (status >= 500) {
        message =
          'We encountered an internal server error. Our team has been notified.';
        code = 'INTERNAL_SERVER_ERROR';
      }
    } else {
      // It's a raw exception (DB error, NodeJS error, AWS error, etc)
      // Do not leak stack traces to the client!
      message =
        'We encountered an unexpected error. Our team has been notified.';
    }

    const sanitizedUrl = request.url
      ? request.url.replace(/([?&](?:token|pt)=)[^&]+/gi, '$1[REDACTED]')
      : request.url;

    const errorResponse = {
      success: false,
      code,
      message,
      ...preservedMetadata,
      correlationId,
      timestamp: new Date().toISOString(),
      path: sanitizedUrl,
    };

    // Log internally based on error severity:
    // Log 5xx & unhandled internal errors as ERROR with stack trace
    // Log 4xx expected client errors as WARN without stack trace to prevent PM2 error log spam
    // Distinguish expected anonymous/expired-token checks on /auth/me from genuine auth errors
    const isExpectedMeCheck =
      status === 401 &&
      sanitizedUrl?.startsWith('/api/auth/me') &&
      (message === 'Unauthorized' || code === 'HTTP_EXCEPTION');

    if (status >= 500) {
      this.logger.error(
        `[${correlationId}] ${request.method} ${sanitizedUrl} - Status: ${status}`,
        exception instanceof Error
          ? exception.stack
          : JSON.stringify(exception),
      );
    } else if (isExpectedMeCheck) {
      this.logger.debug(
        `[${correlationId}] ${request.method} ${sanitizedUrl} - Status: ${status} - Expected unauthenticated session check`,
      );
    } else if (status === 401) {
      // Structured auth failure log for diagnosing unexpected 401s without leaking raw tokens
      const authUser = (request as any)?.user;
      const authHeader = request.headers.authorization;
      const rawToken =
        typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : (request as any).cookies?.token ||
            (request as any).cookies?.accessToken;

      let tokenPayload: any = null;
      let tokenExpiryState: string = 'NO_TOKEN';

      if (rawToken && typeof rawToken === 'string') {
        try {
          const parts = rawToken.split('.');
          if (parts.length === 3) {
            tokenPayload = JSON.parse(
              Buffer.from(parts[1], 'base64url').toString('utf8'),
            );
            if (tokenPayload?.exp) {
              const expiresAtMs = tokenPayload.exp * 1000;
              tokenExpiryState =
                Date.now() > expiresAtMs
                  ? `EXPIRED_AT_${new Date(expiresAtMs).toISOString()}`
                  : `VALID_UNTIL_${new Date(expiresAtMs).toISOString()}`;
            } else {
              tokenExpiryState = 'NO_EXP_CLAIM';
            }
          } else {
            tokenExpiryState = 'MALFORMED_JWT';
          }
        } catch {
          tokenExpiryState = 'PARSE_ERROR';
        }
      }

      const isRoutineTokenExpiry =
        (tokenExpiryState.startsWith('EXPIRED_AT_') && Boolean(authHeader)) ||
        sanitizedUrl?.includes('/auth/refresh-token');

      const authDiag = {
        event: sanitizedUrl?.includes('/auth/refresh-token')
          ? 'SESSION_EXPIRED'
          : isRoutineTokenExpiry
            ? 'TOKEN_EXPIRED'
            : 'AUTH_FAILURE',
        correlationId,
        method: request.method,
        endpoint: sanitizedUrl,
        status,
        message,
        userId: authUser?.userId || tokenPayload?.userId || null,
        deviceId: authUser?.deviceId || tokenPayload?.deviceId || null,
        tokenExpiryState,
        hasAuthHeader: Boolean(authHeader),
        timestamp: new Date().toISOString(),
      };

      if (isRoutineTokenExpiry) {
        this.logger.debug(JSON.stringify(authDiag));
      } else {
        this.logger.warn(JSON.stringify(authDiag));
      }
    } else {
      this.logger.warn(
        `[${correlationId}] ${request.method} ${sanitizedUrl} - Status: ${status} - ${message}`,
      );
    }

    response.status(status).json(errorResponse);
  }
}
