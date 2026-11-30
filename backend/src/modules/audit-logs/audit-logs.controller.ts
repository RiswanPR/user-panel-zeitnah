import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import type { Request } from 'express';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { isPlatformAdmin } from '../../common/utils/role-normalization.util';
import type { AuthenticatedUser } from '../auth/auth.service';
import type { AuditLogSeverity } from './schemas/audit-log.schema';
import { AuditLogsService } from './audit-logs.service';
import { LogClientErrorDto } from './dto/log-client-error.dto';

type AuthenticatedRequest = Request & {
  user: AuthenticatedUser;
};

@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) { }

  @UseGuards(JwtAuthGuard)
  @Get()
  find(
    @Req()
    req: AuthenticatedRequest,

    @Query('action')
    action?: string,

    @Query('entityType')
    entityType?: string,

    @Query('severity')
    severity?: AuditLogSeverity,

    @Query('page')
    page?: string,

    @Query('limit')
    limit?: string,
  ) {
    return this.auditLogsService.find({
      actor: isPlatformAdmin(req.user) ? undefined : req.user.userId,
      action,
      entityType,
      severity,
      page: Number(page),
      limit: Number(limit),
    });
  }

  @Post('client-error')
  @Throttle({
    default: {
      limit: 15,
      ttl: 60000,
    },
  })
  logClientError(@Req() _req: Request, @Body() body: LogClientErrorDto) {
    const correlationId = (body.correlationId || 'no-correlation-id').replace(
      /[\r\n]/g,
      ' ',
    );
    const apiUrl = (body.apiUrl || 'unknown').replace(/[\r\n]/g, ' ');
    const message = (body.message || '').replace(/[\r\n]/g, ' ');
    console.error(
      `[CLIENT_ERROR] [${correlationId}] URL: ${apiUrl} Status: ${body.httpStatus ?? 'unknown'} Message: ${message}`,
    );
    return { success: true };
  }
}
