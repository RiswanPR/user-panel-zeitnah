import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Query,
  UseGuards,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ErrorReportsService } from './error-reports.service';
import {
  CreateErrorReportDto,
  UpdateErrorReportDto,
} from './dto/error-report.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth.service';

type AuthenticatedRequest = Request & {
  user: AuthenticatedUser;
};

@Controller('error-reports')
export class ErrorReportsController {
  constructor(private readonly errorReportsService: ErrorReportsService) { }

  // Public endpoint (attaches verified userId only when JWT is cryptographically valid)
  @Post()
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  create(@Req() req: Request, @Body() createErrorReportDto: CreateErrorReportDto) {
    const authUser = (req as any)?.user;
    const userId: string | undefined = authUser?.userId || authUser?.id;

    return this.errorReportsService.create(createErrorReportDto, userId);
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  findAll(@Req() req: AuthenticatedRequest, @Query() query: any) {
    const isAdmin =
      req.user?.role === 'admin' || req.user?.primaryRole === 'ADMIN';
    if (!isAdmin) {
      throw new ForbiddenException('Admin access required');
    }
    return this.errorReportsService.findAll(query);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() updateData: UpdateErrorReportDto,
  ) {
    const isAdmin =
      req.user?.role === 'admin' || req.user?.primaryRole === 'ADMIN';
    if (!isAdmin) {
      throw new ForbiddenException('Admin access required');
    }
    return this.errorReportsService.update(id, updateData);
  }
}
