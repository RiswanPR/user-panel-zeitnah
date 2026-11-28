import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  ErrorReport,
  ErrorReportDocument,
} from './schemas/error-report.schema';
import { UpdateErrorReportDto } from './dto/error-report.dto';

const SENSITIVE_KEY_PATTERN =
  /^(token|access_?token|refresh_?token|id_?token|password|passwd|secret|otp|authorization|cookie|set-cookie|jwt|api_?key)$/i;

const QUERY_SECRET_PATTERN =
  /([?&](?:pt|token|access_token|refresh_token|id_token|otp|code|password|secret|auth|jwt|key)=)[^&#\s]+/gi;

const ALLOWED_CREATE_FIELDS = [
  'source',
  'priority',
  'isSilent',
  'browser',
  'network',
  'application',
  'authentication',
  'device',
  'performance',
  'error',
  'video',
  'feedback',
  'screenshotUrl',
  'screenshotBase64',
  'correlationId',
  'feature',
  'message',
  'token',
  'password',
  'otp',
] as const;

@Injectable()
export class ErrorReportsService {
  private readonly logger = new Logger(ErrorReportsService.name);

  constructor(
    @InjectModel(ErrorReport.name)
    private errorReportModel: Model<ErrorReportDocument>,
  ) { }

  async create(data: any, userId?: string) {
    const rawStr = JSON.stringify(data ?? {});
    if (rawStr.length > 1_500_000) {
      throw new BadRequestException('Error report payload exceeds size limit');
    }

    // 1. Whitelist & sanitize Data (Prevent mass assignment & secret persistence)
    const whitelisted = this.pickAllowedCreateFields(data);
    const sanitizedData = this.sanitizePayload(whitelisted);

    // Validate verified userId exclusively (never trust userId fields from request body)
    let validUserId: Types.ObjectId | undefined;
    const candidateUserId = userId;
    if (
      candidateUserId &&
      typeof candidateUserId === 'string' &&
      candidateUserId !== 'Unknown' &&
      candidateUserId.length === 24 &&
      Types.ObjectId.isValid(candidateUserId)
    ) {
      try {
        validUserId = new Types.ObjectId(candidateUserId);
      } catch {
        validUserId = undefined;
      }
    }

    // 2. Save to DB
    const report = new this.errorReportModel({
      ...sanitizedData,
      userId: validUserId,
      isSilent: Boolean(sanitizedData?.isSilent ?? true),
    });

    await report.save();

    return { success: true, id: report._id };
  }

  async findAll(query: any) {
    const { status, page = 1, limit = 20 } = query || {};
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const filter: any = {};
    if (status && typeof status === 'string') filter.status = status;

    const reports = await this.errorReportModel
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .populate('userId', 'name email')
      .exec();

    const total = await this.errorReportModel.countDocuments(filter);

    return {
      data: reports,
      total,
      page: safePage,
      limit: safeLimit,
    };
  }

  async update(id: string, updateData: UpdateErrorReportDto) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid error report ID');
    }
    const allowedUpdate: Record<string, any> = {};
    if (updateData?.status !== undefined) allowedUpdate.status = updateData.status;
    if (updateData?.priority !== undefined) allowedUpdate.priority = updateData.priority;
    if (updateData?.adminNotes !== undefined) {
      allowedUpdate.adminNotes = String(updateData.adminNotes).slice(0, 5000);
    }

    return this.errorReportModel
      .findByIdAndUpdate(id, { $set: allowedUpdate }, { returnDocument: 'after' })
      .exec();
  }

  private pickAllowedCreateFields(data: any): Record<string, any> {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return {};
    }
    const out: Record<string, any> = {};
    for (const key of ALLOWED_CREATE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        out[key] = data[key];
      }
    }
    return out;
  }

  private sanitizePayload(value: any, depth = 0): any {
    if (depth > 8) return '[TRUNCATED]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      return value
        .replace(QUERY_SECRET_PATTERN, '$1[REDACTED]')
        .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
    }
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.slice(0, 50).map((item) => this.sanitizePayload(item, depth + 1));
    }
    const out: Record<string, any> = {};
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = this.sanitizePayload(value[key], depth + 1);
      }
    }
    return out;
  }
}
