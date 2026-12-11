import {
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
  BadRequestException,
  Optional,
} from '@nestjs/common';

import axios from 'axios';
import * as crypto from 'crypto';
import * as path from 'path';

import { InjectConnection, InjectModel } from '@nestjs/mongoose';

import { Connection, Model, Types } from 'mongoose';

import { Course, CourseDocument } from './schemas/course.schema';

import { User, UserDocument } from '../auth/schemas/user.schema';

import { GetCoursesDto } from './dto/get-courses.dto';

import { UpdateClassProgressDto } from './dto/update-class-progress.dto';
import {
  ActiveStream,
  ActiveStreamDocument,
} from './schemas/active-stream.schema';
import {
  CourseEnquiry,
  CourseEnquiryDocument,
} from './schemas/course-enquiry.schema';
import { CreateCourseEnquiryDto } from './dto/create-course-enquiry.dto';
import { EmailService } from '../../common/email/email.service';
import { ResendEmailProvider } from '../../common/email/resend-email.provider';
import {
  generateCourseEnquiryNotificationEmailHtml,
  generateCourseEnquiryNotificationEmailText,
} from '../../common/templates/email-templates';

import {
  awardPoints,
  calculatePoints,
  calculateStreak as calculateLearningStreak,
  ensureGamification,
  getNextLevelProgress,
  syncGamificationStats,
} from '../../common/gamification.helpers';
import { escapeRegex } from '../../common/utils/regex.util';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { HlsService } from './hls.service';
import { resolveJwtSecrets } from '../auth/jwt-secrets.util';

@Injectable()
export class CoursesService {
  constructor(
    @InjectModel(Course.name)
    private courseModel: Model<CourseDocument>,

    @InjectModel(User.name)
    private userModel: Model<UserDocument>,
    @InjectModel(ActiveStream.name)
    private activeStreamModel: Model<ActiveStreamDocument>,
    @InjectModel(CourseEnquiry.name)
    private courseEnquiryModel: Model<CourseEnquiryDocument>,
    private signedUrlService: SignedUrlService,
    private hlsService: HlsService,
    @Optional()
    private emailService?: EmailService,
    @Optional()
    @InjectConnection()
    private readonly connection?: Connection,
  ) {}

  private getEmailService(): EmailService {
    if (!this.emailService) {
      this.emailService = new EmailService(new ResendEmailProvider());
    }
    return this.emailService;
  }

  private parseDurationToSeconds(duration: any) {
    if (duration === null || duration === undefined) {
      return 0;
    }

    if (typeof duration === 'number') {
      return duration > 0 ? Math.round(duration) : 0;
    }

    const value = String(duration).trim();

    if (!value) {
      return 0;
    }

    if (/^\d+:\d+(?::\d+)?$/.test(value)) {
      const parts = value.split(':').map(Number);

      if (parts.length === 2) {
        return parts[0] * 60 + parts[1];
      }

      if (parts.length === 3) {
        return parts[0] * 3600 + parts[1] * 60 + parts[2];
      }
    }

    if (/^\d+(\.\d+)?$/.test(value)) {
      return Math.round(Number.parseFloat(value));
    }

    // Match explicit unit tokens ("1 hr 30 min", "10 min 30 sec", "1h 20m 15s") independently
    const unitPattern =
      /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
    let totalSeconds = 0;
    let matchedUnits = false;
    let match: RegExpExecArray | null;
    while ((match = unitPattern.exec(value)) !== null) {
      const amount = Number.parseFloat(match[1]);
      if (!Number.isFinite(amount)) continue;
      const unit = match[2].toLowerCase();
      matchedUnits = true;
      if (unit.startsWith('h')) {
        totalSeconds += amount * 3600;
      } else if (unit.startsWith('m')) {
        totalSeconds += amount * 60;
      } else {
        totalSeconds += amount;
      }
    }
    if (matchedUnits) {
      return Math.round(totalSeconds);
    }

    const numeric = Number.parseFloat(value.replace(/[^0-9.]/g, ''));

    if (Number.isNaN(numeric)) {
      return 0;
    }

    return Math.round(numeric * 60);
  }

  private getClassVideoSource(courseType: any, videoSource: any) {
    const explicitSource = String(videoSource || '')
      .trim()
      .toLowerCase();

    if (explicitSource === 's3' || explicitSource === 'aws') {
      return 's3';
    }

    if (explicitSource === 'vdocipher' || explicitSource === 'vdo') {
      return 'vdocipher';
    }

    return String(courseType || '')
      .trim()
      .toLowerCase() === 'recording'
      ? 's3'
      : 'vdocipher';
  }

  private normaliseSeconds(value: any) {
    const seconds = Number(value);

    if (!Number.isFinite(seconds) || seconds <= 0) {
      return 0;
    }

    return Math.round(seconds);
  }

  private clampSeconds(value: number, durationSeconds: number) {
    const seconds = this.normaliseSeconds(value);

    if (durationSeconds <= 0) {
      return seconds;
    }

    return Math.min(seconds, durationSeconds);
  }

  private formatAverageWatchTime(
    totalPlayedSeconds: number,
    watchedClasses: number,
  ) {
    if (watchedClasses <= 0 || totalPlayedSeconds <= 0) {
      return '';
    }

    const averageSeconds = Math.max(
      1,
      Math.round(totalPlayedSeconds / watchedClasses),
    );

    if (averageSeconds < 60) {
      return `${averageSeconds} sec`;
    }

    const hours = Math.floor(averageSeconds / 3600);

    const minutes = Math.floor((averageSeconds % 3600) / 60);

    if (hours > 0) {
      return minutes > 0 ? `${hours} hr ${minutes} min` : `${hours} hr`;
    }

    return `${minutes} mins`;
  }

  private getDateKey(value = new Date()) {
    return value.toISOString().slice(0, 10);
  }

  private calculateStreak(activityDates: string[] = []) {
    return calculateLearningStreak(activityDates);
  }

  private readonly blockedEnrollmentStatuses = new Set([
    'revoked',
    'suspended',
    'cancelled',
    'inactive',
    'expired',
    'denied_expired',
  ]);

  private readonly expiredEnrollmentStatuses = new Set([
    'denied_expired',
    'expired',
  ]);

  private readonly feeBlockedEnrollmentStatuses = new Set([
    'fee_blocked',
    'fee_hold',
    'blocked',
    'overdue',
    'hold',
    'unpaid_blocked',
    'suspended_fee',
    'denied_fee',
    'denied_pending_fee',
    'denied_manual',
    'denied',
  ]);

  private sanitizeStudentAccessReason(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value
      .replace(/<[^>]*>/g, ' ')
      .replace(/[^\P{C}\t ]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
  }

  private parseValidAccessDate(value: unknown): Date | null {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value;
    }
    if (typeof value === 'number') {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return null;
      const parsed = /^\d+$/.test(trimmed)
        ? new Date(Number(trimmed))
        : new Date(trimmed);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }

  private formatStudentDateLabel(date: Date | null): string | null {
    if (!date) return null;
    try {
      return date.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
    } catch {
      return date.toISOString().slice(0, 10);
    }
  }

  private resolveCustomAccessReason(
    enrollment: any,
    user?: any,
    ledgerEntry?: any,
  ): string {
    const candidates = [
      enrollment?.feeAccessReason,
      ledgerEntry?.feeAccessReason,
      ledgerEntry?.lastAccessActionReason,
      enrollment?.lastAccessActionReason,
      ledgerEntry?.accessReason,
      enrollment?.accessReason,
      ledgerEntry?.holdReason,
      enrollment?.holdReason,
      ledgerEntry?.denialReason,
      enrollment?.denialReason,
      user?.feeAccessReason,
      user?.lastAccessActionReason,
      user?.accessReason,
    ];
    for (const candidate of candidates) {
      const cleaned = this.sanitizeStudentAccessReason(candidate);
      if (cleaned) return cleaned;
    }
    return '';
  }

  private evaluateEnrollmentAccess(
    enrollment: any,
    user?: any,
    ledgerEntry?: any,
  ): {
    hasAccess: boolean;
    feeBlocked: boolean;
    accessReason: string | null;
    accessStatus: string | null;
    feeDeadline: string | null;
    enrollmentEndDate: string | null;
    isExpired: boolean;
  } {
    if (!enrollment) {
      return {
        hasAccess: false,
        feeBlocked: false,
        accessReason: 'Course not purchased',
        accessStatus: null,
        feeDeadline: null,
        enrollmentEndDate: null,
        isExpired: false,
      };
    }

    const userAccessStatus = String(user?.accessStatus || '')
      .trim()
      .toLowerCase();
    const userFeeDenied =
      user?.feeAccessDenied === true ||
      user?.feeBlocked === true ||
      this.feeBlockedEnrollmentStatuses.has(userAccessStatus);

    const enrollmentFeeStatus = String(enrollment.feeStatus || '')
      .trim()
      .toLowerCase();
    const enrollmentAccessStatus = String(enrollment.accessStatus || '')
      .trim()
      .toLowerCase();
    const enrollmentStatus = String(enrollment.status || '')
      .trim()
      .toLowerCase();

    const ledgerAccessStatus = String(ledgerEntry?.accessStatus || '')
      .trim()
      .toLowerCase();
    const ledgerStatus = String(ledgerAccessStatus || ledgerEntry?.status || '')
      .trim()
      .toLowerCase();

    const endDateObj = this.parseValidAccessDate(
      ledgerEntry?.enrollmentEndDate ||
        ledgerEntry?.End_Date ||
        ledgerEntry?.endDate ||
        enrollment?.enrollmentEndDate ||
        enrollment?.End_Date ||
        enrollment?.endDate,
    );
    const feeDeadlineObj = this.parseValidAccessDate(
      ledgerEntry?.feeDeadline || enrollment?.feeDeadline || user?.feeDeadline,
    );
    const enrollmentEndDate = endDateObj ? endDateObj.toISOString() : null;
    const feeDeadline = feeDeadlineObj ? feeDeadlineObj.toISOString() : null;

    const isExpiredStatus =
      this.expiredEnrollmentStatuses.has(ledgerStatus) ||
      this.expiredEnrollmentStatuses.has(enrollmentAccessStatus) ||
      this.expiredEnrollmentStatuses.has(enrollmentStatus) ||
      this.expiredEnrollmentStatuses.has(userAccessStatus);
    const isExpiredByDate = Boolean(
      endDateObj && endDateObj.getTime() < Date.now(),
    );
    const isExpired = isExpiredStatus || isExpiredByDate;

    const ledgerBlocked = Boolean(
      ledgerEntry &&
      (ledgerEntry.accessBlocked === true ||
        ledgerEntry.feeAccessDenied === true ||
        ledgerEntry.feeBlocked === true ||
        ledgerEntry.canAccess === false ||
        this.feeBlockedEnrollmentStatuses.has(ledgerStatus) ||
        this.feeBlockedEnrollmentStatuses.has(
          String(ledgerEntry.feeStatus || '')
            .trim()
            .toLowerCase(),
        )),
    );

    const isFeeBlocked =
      enrollment.feeAccessDenied === true ||
      enrollment.feeBlocked === true ||
      this.feeBlockedEnrollmentStatuses.has(enrollmentFeeStatus) ||
      this.feeBlockedEnrollmentStatuses.has(enrollmentAccessStatus) ||
      (Number(enrollment.pendingBalance) > 0 &&
        enrollment.accessBlocked === true) ||
      ledgerBlocked ||
      userFeeDenied;

    const resolvedStatus =
      ledgerAccessStatus ||
      enrollmentAccessStatus ||
      (isExpired ? 'denied_expired' : '') ||
      ledgerStatus ||
      enrollmentFeeStatus ||
      (isFeeBlocked ? 'fee_blocked' : '') ||
      enrollmentStatus ||
      userAccessStatus ||
      null;

    const customReason = this.resolveCustomAccessReason(
      enrollment,
      user,
      ledgerEntry,
    );

    if (isExpired) {
      const endLabel = this.formatStudentDateLabel(endDateObj);
      return {
        hasAccess: false,
        feeBlocked: true,
        accessReason:
          customReason ||
          (endLabel
            ? `Course access expired on ${endLabel} because your enrollment end date has passed.`
            : 'Course access has expired because your enrollment end date has passed.'),
        accessStatus: resolvedStatus || 'denied_expired',
        feeDeadline,
        enrollmentEndDate,
        isExpired: true,
      };
    }

    if (isFeeBlocked) {
      const deadlineLabel = this.formatStudentDateLabel(feeDeadlineObj);
      return {
        hasAccess: false,
        feeBlocked: true,
        accessReason:
          customReason ||
          (deadlineLabel
            ? `Course access is temporarily on hold due to a pending fee balance (fee deadline: ${deadlineLabel}).`
            : 'Course access is temporarily on hold due to a pending fee balance'),
        accessStatus: resolvedStatus || 'fee_blocked',
        feeDeadline,
        enrollmentEndDate,
        isExpired: false,
      };
    }

    if (
      enrollment.isActive === false ||
      enrollment.accessRevoked === true ||
      enrollment.accessBlocked === true ||
      enrollment.canAccess === false ||
      user?.accessBlocked === true ||
      user?.canAccess === false ||
      ledgerEntry?.isActive === false ||
      ledgerEntry?.accessRevoked === true
    ) {
      return {
        hasAccess: false,
        feeBlocked: false,
        accessReason: customReason || 'Enrollment access has been deactivated',
        accessStatus: resolvedStatus || 'revoked',
        feeDeadline,
        enrollmentEndDate,
        isExpired: false,
      };
    }

    if (
      (enrollmentStatus &&
        this.blockedEnrollmentStatuses.has(enrollmentStatus)) ||
      (enrollmentAccessStatus &&
        this.blockedEnrollmentStatuses.has(enrollmentAccessStatus)) ||
      (ledgerStatus && this.blockedEnrollmentStatuses.has(ledgerStatus))
    ) {
      return {
        hasAccess: false,
        feeBlocked: false,
        accessReason:
          customReason ||
          `Enrollment status is ${enrollmentStatus || enrollmentAccessStatus || ledgerStatus}`,
        accessStatus: resolvedStatus,
        feeDeadline,
        enrollmentEndDate,
        isExpired: false,
      };
    }

    return {
      hasAccess: true,
      feeBlocked: false,
      accessReason: null,
      accessStatus: resolvedStatus,
      feeDeadline,
      enrollmentEndDate,
      isExpired: false,
    };
  }

  private hasActiveEnrollmentAccess(
    enrollment: any,
    user?: any,
    ledgerEntry?: any,
  ): boolean {
    return this.evaluateEnrollmentAccess(enrollment, user, ledgerEntry)
      .hasAccess;
  }

  private async getStudentFeeLedgerMap(user: any): Promise<Map<string, any>> {
    const ledgerMap = new Map<string, any>();
    try {
      const db = this.connection?.db;
      if (!db || !user?._id) {
        return ledgerMap;
      }
      const userIdStr = user._id.toString();
      const filters: any[] = [{ studentId: user._id }, { userId: user._id }];
      if (Types.ObjectId.isValid(userIdStr)) {
        const userObjectId = new Types.ObjectId(userIdStr);
        filters.push(
          { studentId: userIdStr },
          { userId: userIdStr },
          { studentId: userObjectId },
          { userId: userObjectId },
        );
      }
      const docs = await db
        .collection('student_fee_ledgers')
        .find({ $or: filters })
        .toArray();
      docs.sort((a: any, b: any) => {
        const timeA =
          new Date(a?.updatedAt || a?.createdAt || 0).getTime() || 0;
        const timeB =
          new Date(b?.updatedAt || b?.createdAt || 0).getTime() || 0;
        return timeB - timeA;
      });
      for (const doc of docs) {
        const key = doc?.courseId ? String(doc.courseId) : '__global__';
        if (!ledgerMap.has(key)) {
          ledgerMap.set(key, doc);
        }
      }
    } catch {
      // Collection optional or unavailable in isolated unit tests
    }
    return ledgerMap;
  }

  private getCourseLedgerEntry(ledgerMap: Map<string, any>, courseId: string) {
    return ledgerMap.get(courseId) || ledgerMap.get('__global__');
  }

  private buildAccessForbiddenException(
    courseId: string,
    access: {
      hasAccess: boolean;
      feeBlocked: boolean;
      accessReason: string | null;
      accessStatus?: string | null;
      feeDeadline?: string | null;
      enrollmentEndDate?: string | null;
      isExpired?: boolean;
    },
    defaultMessage: string,
    hasEnrollment: boolean,
  ): ForbiddenException {
    const message = access.feeBlocked
      ? access.accessReason ||
        'Course access is temporarily on hold due to a pending fee balance'
      : hasEnrollment && !access.hasAccess
        ? access.accessReason ||
          'Enrollment does not grant access to this course'
        : defaultMessage;

    return new ForbiddenException({
      statusCode: 403,
      message,
      code: access.feeBlocked ? 'COURSE_FEE_BLOCKED' : 'COURSE_ACCESS_DENIED',
      feeBlocked: Boolean(hasEnrollment && access.feeBlocked),
      accessReason:
        hasEnrollment && !access.hasAccess ? access.accessReason : message,
      accessStatus:
        hasEnrollment && !access.hasAccess
          ? (access.accessStatus ?? null)
          : null,
      feeDeadline:
        hasEnrollment && !access.hasAccess
          ? (access.feeDeadline ?? null)
          : null,
      enrollmentEndDate:
        hasEnrollment && !access.hasAccess
          ? (access.enrollmentEndDate ?? null)
          : null,
      isExpired: Boolean(
        hasEnrollment && !access.hasAccess && access.isExpired,
      ),
      courseId,
    });
  }

  private formatCourseAccessMetadata(
    hasEnrollment: boolean,
    access: {
      hasAccess: boolean;
      feeBlocked: boolean;
      accessReason: string | null;
      accessStatus?: string | null;
      feeDeadline?: string | null;
      enrollmentEndDate?: string | null;
      isExpired?: boolean;
    },
  ) {
    const blockedOrDenied = Boolean(hasEnrollment && !access.hasAccess);
    return {
      feeBlocked: Boolean(hasEnrollment && access.feeBlocked),
      accessReason: blockedOrDenied ? access.accessReason : null,
      accessStatus: access.accessStatus ?? null,
      feeDeadline: access.feeDeadline ?? null,
      enrollmentEndDate: access.enrollmentEndDate ?? null,
      isExpired: Boolean(blockedOrDenied && access.isExpired),
    };
  }

  private findUserEnrollmentWithIndex(
    user: any,
    courseId: string,
  ): { enrollment: any; index: number } | undefined {
    if (!user || !Array.isArray(user.course)) return undefined;
    // Iterate backwards so duplicate course[] entries match Map.set() last-wins behavior in getAllCourses
    for (let i = user.course.length - 1; i >= 0; i -= 1) {
      const entry = user.course[i];
      if (entry?.courseId && entry.courseId.toString() === courseId) {
        return { enrollment: entry, index: i };
      }
    }
    return undefined;
  }

  private findUserEnrollment(user: any, courseId: string) {
    return this.findUserEnrollmentWithIndex(user, courseId)?.enrollment;
  }

  async canUserAccessCourse(
    courseId: string,
    userId: string,
    role?: string,
  ): Promise<boolean> {
    const cleanCourseId = String(courseId || '').trim();
    const cleanUserId = String(userId || '').trim();
    if (
      !cleanCourseId ||
      !cleanUserId ||
      !Types.ObjectId.isValid(cleanCourseId)
    ) {
      return false;
    }

    const [course, user] = await Promise.all([
      this.courseModel.findById(cleanCourseId),
      this.userModel.findById(cleanUserId),
    ]);
    if (!course || !user) {
      return false;
    }

    if (
      user.account_Status?.isBlocked ||
      user.account_Status?.isDeleted ||
      user.account_Status?.isActive === false
    ) {
      return false;
    }

    const effectiveRole = String(user.role || role || '')
      .trim()
      .toLowerCase();
    if (
      ['admin', 'superadmin', 'teacher', 'educator', 'instructor'].includes(
        effectiveRole,
      )
    ) {
      return true;
    }

    const courseIdStr = course._id.toString();
    const enrollment = this.findUserEnrollment(user, courseIdStr);
    if (!enrollment) {
      return false;
    }

    const ledgerMap = await this.getStudentFeeLedgerMap(user);
    return this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    ).hasAccess;
  }

  private isRecordingCourse(course: any): boolean {
    return (
      String(course?.type || '')
        .trim()
        .toLowerCase() === 'recording'
    );
  }

  private sortChaptersByOrder(chapters: any[] = []): any[] {
    return [...chapters].sort(
      (a: any, b: any) => (a?.order || 0) - (b?.order || 0),
    );
  }

  private isFreePreviewClass(course: any, classId: string): boolean {
    if (!this.isRecordingCourse(course) || !classId) {
      return false;
    }
    const firstTwoChapters = this.sortChaptersByOrder(
      course?.chapters || [],
    ).slice(0, 2);
    return firstTwoChapters.some((ch: any) =>
      ch?.classes?.some((cls: any) => cls?._id?.toString() === classId),
    );
  }

  private verifyActiveDeviceSession(user: any, deviceId: string) {
    if (!Array.isArray(user?.devices)) return;
    const deviceSession = user.devices.find(
      (d: any) => d?.deviceId === deviceId,
    );
    if (
      !deviceSession ||
      !deviceSession.refreshTokenExpiry ||
      new Date() > new Date(deviceSession.refreshTokenExpiry)
    ) {
      throw new UnauthorizedException('Device session expired');
    }
  }

  private async verifyClassStreamAccess(
    userId: string,
    classId: string,
    existingUser?: UserDocument | null,
    deviceId?: string,
  ): Promise<{ course: any; user: any; enrollment: any; purchased: boolean }> {
    if (!userId) {
      throw new UnauthorizedException('User authentication required');
    }
    if (!Types.ObjectId.isValid(classId)) {
      throw new NotFoundException('Class not found');
    }

    const [course, user] = await Promise.all([
      this.courseModel.findOne({ 'chapters.classes._id': classId }),
      existingUser
        ? Promise.resolve(existingUser)
        : this.userModel.findById(userId),
    ]);

    if (!course) {
      throw new NotFoundException('Class not found');
    }
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    if (
      user.account_Status?.isBlocked ||
      user.account_Status?.isDeleted ||
      user.account_Status?.isActive === false
    ) {
      throw new ForbiddenException('Account restricted');
    }
    if (deviceId) {
      this.verifyActiveDeviceSession(user, deviceId);
    }

    const courseIdStr = course._id.toString();
    const ledgerMap = await this.getStudentFeeLedgerMap(user);
    const enrollment = this.findUserEnrollment(user, courseIdStr);
    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    );
    const purchased = access.hasAccess;
    const isUnlocked = purchased || this.isFreePreviewClass(course, classId);

    if (!isUnlocked) {
      throw this.buildAccessForbiddenException(
        courseIdStr,
        access,
        'Purchase course to access class',
        Boolean(enrollment),
      );
    }

    return { course, user, enrollment, purchased };
  }

  private validateProgressPayload(payload: UpdateClassProgressDto) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new BadRequestException('Invalid progress payload');
    }

    const numericFields: Array<keyof UpdateClassProgressDto> = [
      'currentTimeSeconds',
      'durationSeconds',
      'totalPlayedSeconds',
      'totalCoveredSeconds',
      'progressPercent',
    ];

    for (const field of numericFields) {
      const value = payload[field];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new BadRequestException(`Invalid ${field}`);
      }
    }

    if (
      payload.progressPercent !== undefined &&
      payload.progressPercent > 100
    ) {
      throw new BadRequestException('progressPercent cannot exceed 100');
    }

    if (
      payload.completed !== undefined &&
      typeof payload.completed !== 'boolean'
    ) {
      throw new BadRequestException('Invalid completed flag');
    }
  }

  private getCourseTotalClasses(course: any) {
    return (course.chapters || []).reduce(
      (sum: number, chapter: any) => sum + (chapter.classes?.length || 0),
      0,
    );
  }

  private getCourseClassMeta(course: any) {
    const classIds = new Set<string>();
    const durationByClassId = new Map<string, number>();

    (course.chapters || []).forEach((chapter: any) => {
      chapter.classes?.forEach((cls: any) => {
        const classId = cls._id
          ? cls._id.toString()
          : String(cls.classId || '');

        classIds.add(classId);
        durationByClassId.set(
          classId,
          this.parseDurationToSeconds(cls.duration),
        );
      });
    });

    return {
      classIds,
      durationByClassId,
    };
  }

  private normaliseClassProgress(item: any, fallbackDurationSeconds = 0) {
    const raw = typeof item?.toObject === 'function' ? item.toObject() : item;
    const durationSeconds = Math.max(
      this.normaliseSeconds(raw?.durationSeconds),
      fallbackDurationSeconds,
    );
    const coveredSeconds = this.clampSeconds(
      this.normaliseSeconds(raw?.coveredSeconds),
      durationSeconds,
    );
    const lastPositionSeconds = this.clampSeconds(
      raw?.lastPositionSeconds,
      durationSeconds,
    );
    const calculatedPercent =
      durationSeconds > 0
        ? Math.min(100, Math.round((coveredSeconds / durationSeconds) * 100))
        : Math.min(100, Math.max(0, Math.round(raw?.progressPercent || 0)));
    const completed = Boolean(raw?.completed) || calculatedPercent >= 90;
    const progressPercent = completed ? 100 : calculatedPercent;

    return {
      ...raw,
      coveredSeconds,
      durationSeconds,
      lastPositionSeconds,
      progressPercent,
      completed,
    };
  }

  private mergeClassProgressEntries(
    entries: any[],
    fallbackDurationSeconds = 0,
  ) {
    let merged: any = null;
    for (const rawEntry of entries) {
      const item =
        typeof rawEntry?.toObject === 'function'
          ? rawEntry.toObject()
          : rawEntry;
      if (!merged) {
        merged = { ...item };
        continue;
      }
      merged.watchedSeconds = Math.max(
        this.normaliseSeconds(merged.watchedSeconds),
        this.normaliseSeconds(item.watchedSeconds),
      );
      merged.coveredSeconds = Math.max(
        this.normaliseSeconds(merged.coveredSeconds),
        this.normaliseSeconds(item.coveredSeconds),
      );
      merged.durationSeconds = Math.max(
        this.normaliseSeconds(merged.durationSeconds),
        this.normaliseSeconds(item.durationSeconds),
      );
      merged.lastPositionSeconds = Math.max(
        this.normaliseSeconds(merged.lastPositionSeconds),
        this.normaliseSeconds(item.lastPositionSeconds),
      );
      merged.completed = Boolean(merged.completed || item.completed);
      if (
        item.startedAt &&
        (!merged.startedAt ||
          new Date(item.startedAt) < new Date(merged.startedAt))
      ) {
        merged.startedAt = item.startedAt;
      }
      if (
        item.lastWatchedAt &&
        (!merged.lastWatchedAt ||
          new Date(item.lastWatchedAt) > new Date(merged.lastWatchedAt))
      ) {
        merged.lastWatchedAt = item.lastWatchedAt;
      }
      if (merged.completed && !merged.completedAt && item.completedAt) {
        merged.completedAt = item.completedAt;
      }
    }
    return this.normaliseClassProgress(merged, fallbackDurationSeconds);
  }

  private getNormalisedClassProgress(
    enrollment: any,
    classId: string,
    fallbackDurationSeconds = 0,
  ) {
    const matchingEntries = (enrollment?.classProgress || []).filter(
      (entry: any) => entry?.classId && String(entry.classId) === classId,
    );
    if (matchingEntries.length === 0) {
      return null;
    }
    return this.mergeClassProgressEntries(
      matchingEntries,
      fallbackDurationSeconds,
    );
  }

  private summariseLearningProgress(course: any, enrollment: any) {
    const totalClasses = this.getCourseTotalClasses(course);
    const { classIds, durationByClassId } = this.getCourseClassMeta(course);

    const groupedByClassId = new Map<string, any[]>();
    for (const item of enrollment?.classProgress || []) {
      const cid = item?.classId ? String(item.classId) : '';
      if (!cid || !classIds.has(cid)) continue;
      const list = groupedByClassId.get(cid);
      if (list) {
        list.push(item);
      } else {
        groupedByClassId.set(cid, [item]);
      }
    }

    const classProgress = Array.from(groupedByClassId.entries()).map(
      ([cid, items]) =>
        this.mergeClassProgressEntries(items, durationByClassId.get(cid) || 0),
    );

    const watchedClasses = classProgress.filter(
      (item: any) => (item.progressPercent || 0) > 0,
    ).length;

    const completedClasses = classProgress.filter(
      (item: any) => item.completed,
    ).length;

    const completionPercent =
      totalClasses > 0
        ? Math.min(100, Math.round((completedClasses / totalClasses) * 100))
        : 0;

    const totalPlayedSeconds = classProgress.reduce(
      (sum: number, item: any) => sum + (item.watchedSeconds || 0),
      0,
    );

    return {
      totalClasses,
      watchedClasses,
      completedClasses,
      completionPercent,
      streak: this.calculateStreak(enrollment.activityDates || []),
      averageWatchTime: this.formatAverageWatchTime(
        totalPlayedSeconds,
        watchedClasses,
      ),
      certificateEligible: totalClasses > 0 && completedClasses >= totalClasses,
    };
  }

  private async getVdoCipherPlaybackData(videoId: string) {
    const attemptId = crypto.randomUUID();
    const startedAt = Date.now();
    type Availability =
      | 'AVAILABLE'
      | 'MISSING_CONFIGURATION'
      | 'INVALID_RESPONSE'
      | 'UPSTREAM_TIMEOUT'
      | 'PROVIDER_UNAVAILABLE'
      | 'PROVIDER_AUTHORIZATION_FAILED';
    const finish = (
      status: Availability,
      credentials: { otp: string; playbackInfo: string } | null = null,
      upstreamStatus?: number,
    ) => {
      console.info('[Playback]', {
        attemptId,
        provider: 'vdocipher',
        status,
        durationMs: Date.now() - startedAt,
        upstreamStatus: Number.isInteger(upstreamStatus)
          ? upstreamStatus
          : undefined,
      });
      return { credentials, availability: { status, attemptId } };
    };
    const secret = process.env.VDOCIPHER_API_SECRET?.trim();
    if (!secret || !videoId) return finish('MISSING_CONFIGURATION');
    try {
      const { data } = await axios.post(
        `https://dev.vdocipher.com/api/videos/${encodeURIComponent(videoId)}/otp`,
        { ttl: 3600 },
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Apisecret ${secret}`,
            'Content-Type': 'application/json',
          },
          timeout: 5000,
          signal: AbortSignal.timeout(6000),
        },
      );
      if (
        typeof data?.otp !== 'string' ||
        !data.otp.trim() ||
        typeof data?.playbackInfo !== 'string' ||
        !data.playbackInfo.trim()
      ) {
        return finish('INVALID_RESPONSE');
      }
      return finish('AVAILABLE', {
        otp: data.otp,
        playbackInfo: data.playbackInfo,
      });
    } catch (error: any) {
      const upstreamStatus = error?.response?.status;
      if (
        ['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'].includes(error?.code) ||
        error?.name === 'AbortError'
      ) {
        return finish('UPSTREAM_TIMEOUT', null, upstreamStatus);
      }
      return finish(
        upstreamStatus === 403
          ? 'PROVIDER_AUTHORIZATION_FAILED'
          : 'PROVIDER_UNAVAILABLE',
        null,
        upstreamStatus,
      );
    }
  }

  // ======================
  // GLOBAL SEARCH
  // ======================

  async globalSearch(searchQuery: string) {
    const clean = escapeRegex(searchQuery?.trim() || '');
    if (!clean) {
      return { courses: [], total: 0 };
    }
    const regex = new RegExp(clean, 'i');

    // Search courses matching name or description
    const courses = await this.courseModel
      .find({
        $or: [
          { name: regex },
          { description: regex },
          { 'chapters.title': regex },
          { 'chapters.description': regex },
          { 'chapters.classes.title': regex },
          { 'chapters.classes.description': regex },
        ],
      })
      .lean();

    const results = [];

    for (const course of courses) {
      if (regex.test(course.name) || regex.test(course.description)) {
        results.push({
          type: 'course',
          courseId: course._id,
          title: course.name,
          description: course.description,
          coverImage: course.coverImage,
        });
      }

      for (const chapter of course.chapters || []) {
        if (regex.test(chapter.title) || regex.test(chapter.description)) {
          results.push({
            type: 'chapter',
            courseId: course._id,
            chapterCode: chapter.uniqueCode,
            title: chapter.title,
            description: chapter.description,
          });
        }

        for (const cls of chapter.classes || []) {
          if (regex.test(cls.title) || regex.test(cls.description)) {
            results.push({
              type: 'class',
              courseId: course._id,
              chapterCode: chapter.uniqueCode,
              classId: cls._id,
              title: cls.title,
              description: cls.description,
              thumbnail: cls.thumbnail,
            });
          }
        }
      }
    }

    return { results: results.slice(0, 20) }; // Limit to top 20 results
  }

  // ======================
  // GET ALL COURSES
  // ======================

  async getAllCourses(query: GetCoursesDto, userId?: string) {
    const filter: any = {};

    // SEARCH (escaped to prevent regex injection / ReDoS)
    if (query.search) {
      const cleanSearch = escapeRegex(query.search.trim());
      if (cleanSearch) {
        filter.name = {
          $regex: cleanSearch,

          $options: 'i',
        };
      }
    }

    // TYPE FILTER (case-insensitive)
    if (query.type) {
      const cleanType = escapeRegex(query.type.trim());
      if (cleanType) {
        filter.type = {
          $regex: `^${cleanType}$`,
          $options: 'i',
        };
      }
    }

    const courses = await this.courseModel.find(filter).sort({
      createdAt: -1,
    });

    const userCourseMap = new Map<string, any>();
    let currentUser: any = null;
    let ledgerMap = new Map<string, any>();
    if (userId) {
      currentUser = await this.userModel
        .findById(userId)
        .select(
          'course feeAccessDenied feeBlocked accessStatus accessReason feeAccessReason lastAccessActionReason feeDeadline enrollmentEndDate End_Date',
        )
        .lean();
      if (currentUser?.course) {
        currentUser.course.forEach((c: any) => {
          if (c?.courseId) {
            userCourseMap.set(c.courseId.toString(), c);
          }
        });
      }
      if (currentUser) {
        ledgerMap = await this.getStudentFeeLedgerMap({
          ...currentUser,
          _id: userId,
        });
      }
    }

    const formatted = await Promise.all(
      courses.map(async (c) => {
        const courseObj = c.toObject();
        const courseIdStr = c._id.toString();
        const userCourse = userCourseMap.get(courseIdStr);
        const access = this.evaluateEnrollmentAccess(
          userCourse,
          currentUser,
          this.getCourseLedgerEntry(ledgerMap, courseIdStr),
        );
        const purchased = access.hasAccess;
        const accessMeta = this.formatCourseAccessMetadata(
          Boolean(userCourse),
          access,
        );
        const learningProgress = purchased
          ? this.summariseLearningProgress(c, userCourse)
          : null;

        // Redact nested class video/exercise payloads on public/catalog listing
        const safeChapters = (courseObj.chapters || []).map((ch: any) => ({
          _id: ch._id,
          title: ch.title,
          order: ch.order,
          uniqueCode: ch.uniqueCode,
          totalClasses: ch.classes?.length || 0,
        }));

        const mapped = {
          _id: courseObj._id,
          name: courseObj.name,
          accessType: courseObj.accessType,
          Total_Fees: courseObj.Total_Fees,
          type: courseObj.type,
          description: courseObj.description,
          coverImage: courseObj.coverImage,
          image: courseObj.image,
          order: courseObj.order,
          createdAt: (courseObj as any).createdAt,
          updatedAt: (courseObj as any).updatedAt,
          chapterCount: safeChapters.length,
          chapters: safeChapters,
          purchased,
          ...accessMeta,
          learningProgress,
        };
        return this.signCourseImages(mapped, true);
      }),
    );

    formatted.sort((a, b) => {
      const typeA = String(a.type || '')
        .trim()
        .toLowerCase();
      const typeB = String(b.type || '')
        .trim()
        .toLowerCase();
      const isRecA = typeA === 'recording';
      const isRecB = typeB === 'recording';
      if (isRecA && !isRecB) return -1;
      if (!isRecA && isRecB) return 1;
      return 0;
    });

    return {
      courses: formatted,
    };
  }

  // ======================
  // MY COURSES
  // ======================

  async getMyCourses(userId: string) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ledgerMap = await this.getStudentFeeLedgerMap(user);

    // USER COURSE IDS
    const courseIds = (user.course || [])
      .map((course: any) => course.courseId)
      .filter((id: any) => id && Types.ObjectId.isValid(id));

    const courses = await this.courseModel.find({
      _id: {
        $in: courseIds,
      },
    });

    // ADD PROGRESS & ENFORCEMENT
    const formatted = await Promise.all(
      courses.map(async (course) => {
        const courseIdStr = course._id.toString();
        const enrollment = this.findUserEnrollment(user, courseIdStr);
        const access = this.evaluateEnrollmentAccess(
          enrollment,
          user,
          this.getCourseLedgerEntry(ledgerMap, courseIdStr),
        );
        const purchased = access.hasAccess;
        const accessMeta = this.formatCourseAccessMetadata(
          Boolean(enrollment),
          access,
        );
        const learningProgress =
          purchased && enrollment
            ? this.summariseLearningProgress(course, enrollment)
            : null;
        const courseObj = course.toObject();

        const mapped = purchased
          ? {
              ...courseObj,
              purchased: true,
              ...accessMeta,
              learningProgress,
            }
          : {
              ...courseObj,
              chapters: (courseObj.chapters || []).map((ch: any) => ({
                _id: ch._id,
                title: ch.title,
                order: ch.order,
                uniqueCode: ch.uniqueCode,
                totalClasses: ch.classes?.length || 0,
                locked: true,
              })),
              purchased: false,
              ...accessMeta,
              learningProgress: null,
            };
        return this.signCourseImages(mapped, true);
      }),
    );

    return {
      courses: formatted,
    };
  }

  async getMyLearningOverview(userId: string) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ledgerMap = await this.getStudentFeeLedgerMap(user);
    const activeCourseIds = (user.course || [])
      .filter((entry: any) => {
        if (!entry?.courseId || !Types.ObjectId.isValid(entry.courseId)) {
          return false;
        }
        return this.hasActiveEnrollmentAccess(
          entry,
          user,
          this.getCourseLedgerEntry(ledgerMap, entry.courseId.toString()),
        );
      })
      .map((entry: any) => entry.courseId);

    const courseIds = (user.course || [])
      .map((course: any) => course.courseId)
      .filter((id: any) => id && Types.ObjectId.isValid(id));
    const courses = await this.courseModel.find({
      _id: {
        $in: courseIds,
      },
    });

    let totalClasses = 0;
    let completedClasses = 0;
    let watchedClasses = 0;

    const courseProgress = await Promise.all(
      courses.map(async (course) => {
        const courseIdStr = course._id.toString();
        const enrollment = this.findUserEnrollment(user, courseIdStr);
        const access = this.evaluateEnrollmentAccess(
          enrollment,
          user,
          this.getCourseLedgerEntry(ledgerMap, courseIdStr),
        );
        const learningProgress =
          access.hasAccess && enrollment
            ? this.summariseLearningProgress(course, enrollment)
            : null;

        if (access.hasAccess && enrollment && learningProgress) {
          enrollment.learningProgress = learningProgress;
          totalClasses += learningProgress.totalClasses;
          completedClasses += learningProgress.completedClasses;
          watchedClasses += learningProgress.watchedClasses;
        }

        const accessMeta = this.formatCourseAccessMetadata(
          Boolean(enrollment),
          access,
        );
        const mapped = {
          _id: course._id,
          name: course.name,
          coverImage: course.coverImage || (course as any).image,
          type: course.type,
          purchased: access.hasAccess,
          ...accessMeta,
          learningProgress,
        };
        return this.signCourseImages(mapped, true);
      }),
    );

    syncGamificationStats(user);

    const activeCourseIdSet = new Set(
      activeCourseIds.map((id: any) => id.toString()),
    );
    const completedCourses = courseProgress.filter(
      (c: any) =>
        activeCourseIdSet.has(c._id.toString()) &&
        c.learningProgress?.totalClasses > 0 &&
        c.learningProgress?.completedClasses >=
          c.learningProgress?.totalClasses,
    ).length;
    const totalCourses = activeCourseIds.length;

    return {
      summary: {
        totalCourses,
        completedCourses,
        activeCourses: Math.max(0, totalCourses - completedCourses),
        totalClasses,
        watchedClasses,
        completedClasses,
        totalWatchMinutes: user.gamification.totalWatchMinutes,
        learningStreak: calculateLearningStreak(
          user.gamification.activityDates || [],
        ),
        overallCompletionPercent:
          totalClasses > 0
            ? Math.min(100, Math.round((completedClasses / totalClasses) * 100))
            : 0,
      },
      gamification: user.gamification,
      courses: courseProgress,
    };
  }

  async getMyPointsOverview(userId: string) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    syncGamificationStats(user);

    return {
      gamification: user.gamification,
      levelProgress: getNextLevelProgress(user.gamification.totalPoints),
      recentActivities: user.gamification.recentActivities || [],
    };
  }

  // ======================
  // COURSE DETAILS
  // ======================

  async getCourseById(id: string, userId?: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Course not found');
    }
    const course = await this.courseModel.findById(id);

    if (!course) {
      throw new NotFoundException('Course not found');
    }

    const user = userId ? await this.userModel.findById(userId) : null;
    const courseIdStr = course._id.toString();
    const ledgerMap = user
      ? await this.getStudentFeeLedgerMap(user)
      : new Map();
    const enrollment = this.findUserEnrollment(user, courseIdStr);
    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    );
    const purchased = Boolean(user && access.hasAccess);
    const accessMeta = this.formatCourseAccessMetadata(
      Boolean(user && enrollment),
      access,
    );

    const courseObj = course.toObject();
    const learningProgress =
      purchased && enrollment
        ? this.summariseLearningProgress(course, enrollment)
        : null;

    const isRecording = this.isRecordingCourse(course);
    const sortedCourseChapters = this.sortChaptersByOrder(
      courseObj.chapters || [],
    );

    // LOCK CLASSES
    if (!purchased) {
      courseObj.chapters = sortedCourseChapters.map(
        (chapter: any, chapterIndex: number) => {
          const isUnlocked = isRecording && chapterIndex < 2;

          return {
            ...chapter,

            locked: !isUnlocked,

            classes: (chapter.classes || []).map((cls: any) => {
              if (isUnlocked) {
                const classId = cls?._id?.toString() || '';
                const progress = this.getNormalisedClassProgress(
                  enrollment,
                  classId,
                  this.parseDurationToSeconds(cls.duration),
                );

                return {
                  ...cls,

                  progressPercent: progress?.progressPercent || 0,

                  completed: progress?.completed || false,

                  completedAt: progress?.completedAt || null,

                  classProgress: progress,

                  locked: false,
                };
              } else {
                return {
                  _id: cls?._id,

                  title: cls.title,

                  duration: cls.duration,

                  coverImage: cls.coverImage || cls.thumbnail,

                  locked: true,
                };
              }
            }),
          };
        },
      );
    } else {
      courseObj.chapters = sortedCourseChapters.map((chapter: any) => ({
        ...chapter,

        locked: false,

        classes: (chapter.classes || []).map((cls: any) => {
          const classId = cls?._id?.toString() || '';
          const progress = this.getNormalisedClassProgress(
            enrollment,
            classId,
            this.parseDurationToSeconds(cls.duration),
          );

          return {
            ...cls,
            progressPercent: progress?.progressPercent || 0,
            completed: progress?.completed || false,
            completedAt: progress?.completedAt || null,
            classProgress: progress,
            locked: false,
          };
        }),
      }));
    }

    const formattedCourse = await this.signCourseImages({
      ...courseObj,
      purchased,
      ...accessMeta,
      learningProgress,
    });

    return {
      purchased,
      ...accessMeta,

      course: formattedCourse,
    };
  }

  // ======================
  // COURSE CHAPTERS
  // ======================

  async getCourseChapters(courseId: string, userId?: string) {
    if (!Types.ObjectId.isValid(courseId)) {
      throw new NotFoundException('Course not found');
    }
    const course = await this.courseModel.findById(courseId);

    if (!course) {
      throw new NotFoundException('Course not found');
    }

    const user = userId ? await this.userModel.findById(userId) : null;
    const ledgerMap = user
      ? await this.getStudentFeeLedgerMap(user)
      : new Map();
    const enrollment = this.findUserEnrollment(user, courseId);
    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseId),
    );
    const purchased = Boolean(user && access.hasAccess);
    const accessMeta = this.formatCourseAccessMetadata(
      Boolean(user && enrollment),
      access,
    );
    const learningProgress =
      purchased && enrollment
        ? this.summariseLearningProgress(course, enrollment)
        : null;

    const isRecording = this.isRecordingCourse(course);
    const sortedChapters = this.sortChaptersByOrder(course.chapters || []);

    const chapters = sortedChapters.map(
      (chapter: any, chapterIndex: number) => {
        const rawChapter =
          typeof chapter.toObject === 'function'
            ? chapter.toObject()
            : { ...chapter };
        const chapterClasses = chapter.classes || [];
        const normalisedClasses = chapterClasses.map((cls: any) =>
          this.getNormalisedClassProgress(
            enrollment,
            cls?._id?.toString() || '',
            this.parseDurationToSeconds(cls.duration),
          ),
        );
        const completedClasses = normalisedClasses.filter(
          (progress: any) => progress?.completed,
        ).length;
        const watchedClasses = normalisedClasses.filter(
          (progress: any) => (progress?.progressPercent || 0) > 0,
        ).length;
        const progressPercent =
          chapterClasses.length > 0
            ? Math.min(
                100,
                Math.round((completedClasses / chapterClasses.length) * 100),
              )
            : 0;

        const isUnlocked = purchased || (isRecording && chapterIndex < 2);

        const mappedClasses = chapterClasses.map((cls: any, clsIdx: number) => {
          const rawCls =
            typeof cls.toObject === 'function' ? cls.toObject() : { ...cls };
          const progress = normalisedClasses[clsIdx];

          if (!isUnlocked) {
            return {
              _id: rawCls._id,
              title: rawCls.title,
              order: rawCls.order,
              duration: rawCls.duration,
              description: rawCls.description,
              coverImage: rawCls.coverImage || rawCls.thumbnail,
              exerciseCount: rawCls.exercises?.length || 0,
              locked: true,
            };
          }

          return {
            ...rawCls,
            exerciseCount: rawCls.exercises?.length || 0,
            progressPercent: progress?.progressPercent || 0,
            completed: progress?.completed || false,
            completedAt: progress?.completedAt || null,
            classProgress: progress,
            locked: false,
          };
        });

        return {
          _id: rawChapter._id,
          package: rawChapter.package,
          title: rawChapter.title,
          order: rawChapter.order,
          description: rawChapter.description,
          coverImage: rawChapter.coverImage,
          imageName: rawChapter.imageName,
          uniqueCode: rawChapter.uniqueCode,
          courseId: rawChapter.courseId,
          classes: mappedClasses,

          totalClasses: chapterClasses.length,

          watchedClasses,

          completedClasses,

          progressPercent,

          completed:
            chapterClasses.length > 0 &&
            completedClasses >= chapterClasses.length,

          locked: !isUnlocked,
        };
      },
    );

    const formattedCourse = await this.signCourseImages({
      _id: course._id,

      name: course.name,

      coverImage: course.coverImage || (course as any).image,

      type: course.type,

      description: course.description,

      purchased,

      ...accessMeta,

      learningProgress,

      chapters,
    });

    return {
      purchased,

      ...accessMeta,

      course: formattedCourse,

      chapters: formattedCourse.chapters,
    };
  }

  // ======================
  // CHAPTER CLASSES
  // ======================

  async getChapterClasses(
    courseId: string,
    chapterCode: string,
    userId?: string,
  ) {
    if (!Types.ObjectId.isValid(courseId)) {
      throw new NotFoundException('Course not found');
    }
    const course = await this.courseModel.findById(courseId);

    if (!course) {
      throw new NotFoundException('Course not found');
    }

    // FIND CHAPTER
    const chapter = course.chapters.find(
      (c: any) => c.uniqueCode === chapterCode,
    );

    if (!chapter) {
      throw new NotFoundException('Chapter not found');
    }

    // CHECK PURCHASE
    const user = userId ? await this.userModel.findById(userId) : null;
    const courseIdStr = course._id.toString();
    const ledgerMap = user
      ? await this.getStudentFeeLedgerMap(user)
      : new Map();
    const enrollment = this.findUserEnrollment(user, courseIdStr);
    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    );
    const purchased = Boolean(user && access.hasAccess);
    const accessMeta = this.formatCourseAccessMetadata(
      Boolean(user && enrollment),
      access,
    );

    const isRecording = this.isRecordingCourse(course);
    const firstTwoChapters = this.sortChaptersByOrder(
      course.chapters || [],
    ).slice(0, 2);
    const chapterOrder = Number((chapter as any)?.order);
    const isFreePreviewChapter = firstTwoChapters.some(
      (c: any) =>
        (Boolean(c?.uniqueCode) &&
          Boolean(chapterCode) &&
          c.uniqueCode === chapterCode) ||
        (Number.isFinite(chapterOrder) &&
          Number(c?.order) === chapterOrder &&
          chapterOrder >= 1 &&
          chapterOrder <= 2),
    );
    const isChapterUnlocked =
      purchased || (isRecording && isFreePreviewChapter);

    // LOCK LOGIC
    const classes = await Promise.all(
      (chapter.classes || []).map(async (cls: any) => {
        const classId = cls?._id?.toString() || '';
        const progress = this.getNormalisedClassProgress(
          enrollment,
          classId,
          this.parseDurationToSeconds(cls.duration),
        );

        const mappedClass = {
          _id: cls._id,

          title: cls.title,

          order: cls.order,

          duration: cls.duration,

          description: cls.description,

          thumbnail: cls.thumbnail,

          createdAt: cls.createdAt,

          exerciseCount: cls.exercises?.length || 0,

          progressPercent: progress?.progressPercent || 0,

          completed: progress?.completed || false,

          completedAt: progress?.completedAt || null,

          classProgress: progress,

          locked: !isChapterUnlocked,
        };
        return mappedClass;
      }),
    );

    const formattedCourse = await this.signCourseImages({
      _id: course._id,
      name: course.name,
      type: course.type,
      chapters: [
        {
          _id: (chapter as any)._id,
          uniqueCode: chapter.uniqueCode,
          title: chapter.title,
          description: chapter.description,
          totalClasses: chapter.classes.length,
          classes,
        },
      ],
    });

    return {
      purchased,
      ...accessMeta,
      course: {
        ...formattedCourse,
        purchased,
        ...accessMeta,
      },
      chapter: formattedCourse.chapters[0],
      classes: formattedCourse.chapters[0].classes,
    };
  }

  // ======================
  // CHAPTER RESOLVER
  // ======================

  async getChapterById(chapterId: string, userId?: string) {
    const query: any = {
      $or: [{ 'chapters.uniqueCode': chapterId }],
    };
    if (Types.ObjectId.isValid(chapterId)) {
      query.$or.push({ 'chapters._id': new Types.ObjectId(chapterId) });
    }

    const course = await this.courseModel.findOne(query);
    if (!course) {
      throw new NotFoundException('Chapter not found');
    }

    const chapter = course.chapters.find(
      (c: any) => c.uniqueCode === chapterId || c._id?.toString() === chapterId,
    );
    if (!chapter) {
      throw new NotFoundException('Chapter not found');
    }

    return this.getChapterClasses(
      course._id.toString(),
      chapter.uniqueCode || chapterId,
      userId,
    );
  }

  // ======================
  // CLASS VIEWER
  // ======================

  async getClassView(classId: string, userId?: string) {
    if (!Types.ObjectId.isValid(classId)) {
      throw new NotFoundException('Class not found');
    }
    const startTime = Date.now();

    // Parallelize: fetch course and user concurrently (Fix 2: single user query)
    const [course, user] = await Promise.all([
      this.courseModel.findOne({ 'chapters.classes._id': classId }),
      userId ? this.userModel.findById(userId) : Promise.resolve(null),
    ]);

    if (!course) {
      throw new NotFoundException('Class not found');
    }

    // PURCHASE CHECK (reuse the single user query)
    const courseIdStr = course._id.toString();
    const ledgerMap = user
      ? await this.getStudentFeeLedgerMap(user)
      : new Map();
    const enrollment = this.findUserEnrollment(user, courseIdStr);
    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    );
    const purchased = access.hasAccess;
    const accessMeta = this.formatCourseAccessMetadata(
      Boolean(enrollment),
      access,
    );

    const isUnlocked = purchased || this.isFreePreviewClass(course, classId);

    // BLOCK ACCESS - Return structured 403 Forbidden for unenrolled / fee-blocked users
    if (!isUnlocked) {
      throw this.buildAccessForbiddenException(
        courseIdStr,
        access,
        'Purchase course to access class',
        Boolean(enrollment),
      );
    }

    // FIND CHAPTER
    const chapter = (course.chapters || []).find((chapter: any) =>
      chapter?.classes?.some((cls: any) => cls?._id?.toString() === classId),
    );

    if (!chapter) {
      throw new NotFoundException('Chapter not found');
    }

    // FIND CLASS
    const cls = chapter.classes?.find(
      (cls: any) => cls?._id?.toString() === classId,
    );

    if (!cls) {
      throw new NotFoundException('Class not found');
    }

    const videoSource = this.getClassVideoSource(course.type, cls.videoSource);

    // Parallelize: VdoCipher OTP + exercise signing + cover signing (Fix 3 & 5)
    const rawExercises = cls.exercises || [];
    const rawClassCover = cls.coverImage || (cls as any).thumbnail;
    const rawCourseCover = course.coverImage || (course as any).image;

    const [vdoCipher, signedExercises, signedClassCover, signedCourseCover] =
      await Promise.all([
        // VdoCipher OTP (graceful failure — returns null on timeout/error)
        videoSource === 'vdocipher'
          ? this.getVdoCipherPlaybackData(cls.videoId)
          : Promise.resolve(null),
        // Sign all exercise files concurrently
        Promise.all(
          rawExercises.map(async (ex: any) => {
            const exObj =
              typeof ex.toObject === 'function' ? ex.toObject() : { ...ex };
            const fileUrl = exObj.file
              ? await this.signedUrlService.generateSignedImageUrl(exObj.file)
              : '';
            return { ...exObj, file: fileUrl };
          }),
        ),
        // Sign class cover image
        rawClassCover
          ? this.signedUrlService.generateSignedImageUrl(rawClassCover)
          : Promise.resolve(null),
        // Sign course cover image consistently with syllabus endpoints
        rawCourseCover
          ? this.signedUrlService.generateSignedImageUrl(rawCourseCover)
          : Promise.resolve(null),
      ]);

    const classProgress = this.getNormalisedClassProgress(
      enrollment,
      classId,
      this.parseDurationToSeconds(cls.duration),
    );
    const learningProgress = enrollment
      ? this.summariseLearningProgress(course, enrollment)
      : {
          totalClasses: this.getCourseTotalClasses(course),
          watchedClasses: 0,
          completedClasses: 0,
          completionPercent: 0,
          streak: 0,
          averageWatchTime: '',
          certificateEligible: false,
        };

    const duration = Date.now() - startTime;
    if (duration > 3000) {
      console.warn(
        `[ClassView] Slow response: ${duration}ms for classId=${classId}`,
      );
    }

    return {
      purchased,
      ...accessMeta,
      isFreePreview: !purchased && isUnlocked,

      course: {
        _id: course._id,

        name: course.name,

        coverImage: rawCourseCover ? signedCourseCover : rawCourseCover,

        type: course.type,
      },

      chapter: {
        title: chapter.title,

        uniqueCode: chapter.uniqueCode,
      },

      class: {
        _id: cls._id,

        title: cls.title,

        description: cls.description,

        duration: cls.duration,

        coverImage: signedClassCover,

        videoId: cls.videoId,

        videoSource,

        vdoCipher: vdoCipher?.credentials ?? null,
        playbackAvailability: vdoCipher?.availability ?? null,

        createdAt: cls.createdAt,

        exercises: signedExercises,
      },

      progress: {
        classProgress,
        learningProgress,
      },
    };
  }

  async updateClassProgress(
    classId: string,
    userId: string,
    payload: UpdateClassProgressDto,
    attempt = 0,
  ) {
    if (!userId) {
      throw new UnauthorizedException('User authentication required');
    }
    if (!Types.ObjectId.isValid(classId)) {
      throw new BadRequestException('Invalid class ID format');
    }
    this.validateProgressPayload(payload);

    const [course, user] = await Promise.all([
      this.courseModel.findOne({
        'chapters.classes._id': classId,
      }),
      this.userModel.findById(userId),
    ]);

    if (!course) {
      throw new NotFoundException('Class not found');
    }

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (user.account_Status?.isBlocked || user.account_Status?.isDeleted) {
      throw new ForbiddenException('Account restricted');
    }

    const courseIdStr = course._id.toString();
    const ledgerMap = await this.getStudentFeeLedgerMap(user);
    const matchedEnrollment = this.findUserEnrollmentWithIndex(
      user,
      courseIdStr,
    );
    const enrollment = matchedEnrollment?.enrollment;
    const targetEnrollmentIndex =
      matchedEnrollment && matchedEnrollment.index >= 0
        ? matchedEnrollment.index
        : 0;

    const isFreePreview =
      !enrollment && this.isFreePreviewClass(course, classId);

    if (!enrollment) {
      throw new ForbiddenException(
        isFreePreview
          ? 'Course enrollment required to persist class progress'
          : 'Course not purchased',
      );
    }

    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    );
    if (!access.hasAccess) {
      throw this.buildAccessForbiddenException(
        courseIdStr,
        access,
        'Enrollment does not grant access to this course',
        true,
      );
    }

    const chapter = (course.chapters || []).find((chapter: any) =>
      chapter?.classes?.some((cls: any) => cls?._id?.toString() === classId),
    );

    if (!chapter) {
      throw new NotFoundException('Chapter not found');
    }

    const cls = (chapter.classes || []).find(
      (entry: any) => entry?._id?.toString() === classId,
    );

    if (!cls) {
      throw new NotFoundException('Class not found');
    }

    if (!Array.isArray(enrollment.classProgress)) {
      enrollment.classProgress = [];
    }

    if (!Array.isArray(enrollment.activityDates)) {
      enrollment.activityDates = [];
    }

    const now = new Date();

    const matchingEntries = enrollment.classProgress.filter(
      (entry: any) => entry?.classId && String(entry.classId) === classId,
    );
    const existing =
      matchingEntries.length > 0
        ? this.mergeClassProgressEntries(
            matchingEntries,
            this.parseDurationToSeconds(cls.duration),
          )
        : null;
    const previousWatchedMinutes = Math.floor(
      this.normaliseSeconds(existing?.watchedSeconds) / 60,
    );

    const MAX_CLASS_DURATION_SECONDS = 86400; // 24-hour upper bound per class
    const catalogDurationSeconds = this.parseDurationToSeconds(cls.duration);
    const existingDurationSeconds = this.normaliseSeconds(
      existing?.durationSeconds,
    );
    const payloadDurationSeconds = this.normaliseSeconds(
      payload.durationSeconds,
    );

    if (
      payload.durationSeconds !== undefined &&
      payload.durationSeconds > MAX_CLASS_DURATION_SECONDS
    ) {
      throw new BadRequestException(
        'durationSeconds exceeds maximum permitted class duration',
      );
    }

    const referenceKnownDuration =
      catalogDurationSeconds > 0
        ? catalogDurationSeconds
        : existingDurationSeconds;

    // Allow reasonable catalog-vs-player discrepancies (e.g., 60s -> 70s, 600s -> 640s)
    // while blocking absurdly inflated durations.
    const maxPermittedRuntimeDuration =
      referenceKnownDuration > 0
        ? Math.min(
            MAX_CLASS_DURATION_SECONDS,
            Math.max(
              catalogDurationSeconds > 0
                ? catalogDurationSeconds +
                    Math.max(60, Math.ceil(catalogDurationSeconds * 0.25))
                : 0,
              existingDurationSeconds > 0
                ? existingDurationSeconds +
                    Math.max(60, Math.ceil(existingDurationSeconds * 0.25))
                : 0,
            ),
          )
        : MAX_CLASS_DURATION_SECONDS;

    if (
      catalogDurationSeconds > 0 &&
      payload.durationSeconds !== undefined &&
      payload.durationSeconds > maxPermittedRuntimeDuration
    ) {
      throw new BadRequestException('durationSeconds exceeds class duration');
    }

    // Do not let a client mark a long class completed early via a tiny fabricated durationSeconds
    const minPlausibleRuntimeDuration =
      referenceKnownDuration > 0 ? Math.floor(referenceKnownDuration * 0.5) : 0;
    const isPayloadDurationPlausible =
      payloadDurationSeconds > 0 &&
      payloadDurationSeconds <= maxPermittedRuntimeDuration &&
      payloadDurationSeconds >= minPlausibleRuntimeDuration;

    const knownBaseDuration = Math.max(
      catalogDurationSeconds,
      existingDurationSeconds,
    );
    const activeReferenceDuration = isPayloadDurationPlausible
      ? Math.max(knownBaseDuration, payloadDurationSeconds)
      : knownBaseDuration > 0
        ? knownBaseDuration
        : payloadDurationSeconds;

    const maxPermittedPosition =
      activeReferenceDuration > 0
        ? Math.min(
            MAX_CLASS_DURATION_SECONDS,
            activeReferenceDuration +
              Math.max(15, Math.ceil(activeReferenceDuration * 0.1)),
          )
        : MAX_CLASS_DURATION_SECONDS;

    if (
      payload.currentTimeSeconds !== undefined &&
      payload.currentTimeSeconds > maxPermittedPosition
    ) {
      throw new BadRequestException(
        'Playback position exceeds permitted duration',
      );
    }
    if (
      payload.totalCoveredSeconds !== undefined &&
      payload.totalCoveredSeconds > maxPermittedPosition
    ) {
      throw new BadRequestException(
        'Covered duration exceeds permitted duration',
      );
    }

    const durationSeconds = isPayloadDurationPlausible
      ? payloadDurationSeconds
      : Math.max(
          knownBaseDuration,
          payloadDurationSeconds > maxPermittedRuntimeDuration
            ? 0
            : payloadDurationSeconds,
        );

    const existingWatchedSeconds = this.normaliseSeconds(
      existing?.watchedSeconds,
    );
    const maxPermittedPlayedDelta =
      activeReferenceDuration > 0
        ? Math.min(
            MAX_CLASS_DURATION_SECONDS,
            Math.max(
              activeReferenceDuration * 2,
              maxPermittedPosition * 2,
              300,
            ),
          )
        : MAX_CLASS_DURATION_SECONDS;
    const maxPermittedPlayedTotal = Math.min(
      MAX_CLASS_DURATION_SECONDS * 2,
      existingWatchedSeconds + maxPermittedPlayedDelta,
    );

    if (
      payload.totalPlayedSeconds !== undefined &&
      payload.totalPlayedSeconds > maxPermittedPlayedTotal
    ) {
      throw new BadRequestException(
        'Played duration exceeds permitted maximum',
      );
    }

    const watchedSeconds = Math.max(
      existingWatchedSeconds,
      this.normaliseSeconds(payload.totalPlayedSeconds),
    );

    const coveredSeconds = this.clampSeconds(
      Math.max(
        this.normaliseSeconds(existing?.coveredSeconds),
        this.normaliseSeconds(payload.totalCoveredSeconds),
        this.normaliseSeconds(payload.currentTimeSeconds),
      ),
      durationSeconds,
    );

    const lastPositionSeconds = this.clampSeconds(
      payload.currentTimeSeconds ?? existing?.lastPositionSeconds ?? 0,
      durationSeconds,
    );

    const calculatedPercent =
      durationSeconds > 0
        ? Math.min(100, Math.round((coveredSeconds / durationSeconds) * 100))
        : Math.min(100, Math.round(payload.progressPercent || 0));

    if (payload.completed === true && !existing?.completed) {
      if (durationSeconds > 0) {
        const hasSufficientCoverage =
          calculatedPercent >= 90 || coveredSeconds >= durationSeconds * 0.8;
        if (!hasSufficientCoverage) {
          throw new BadRequestException(
            'Completion state is inconsistent with watched progress',
          );
        }
      } else if (
        watchedSeconds <= 0 &&
        coveredSeconds <= 0 &&
        (payload.progressPercent ?? 0) < 90
      ) {
        throw new BadRequestException(
          'Completion state requires playback progress',
        );
      }
    }

    const completed =
      Boolean(existing?.completed) ||
      Boolean(payload.completed) ||
      calculatedPercent >= 90;

    const nextProgress = {
      classId,
      chapterCode: chapter.uniqueCode || '',
      watchedSeconds,
      coveredSeconds,
      lastPositionSeconds,
      durationSeconds,
      progressPercent: completed ? 100 : calculatedPercent,
      completed,
      startedAt: existing?.startedAt || now,
      lastWatchedAt: now,
      completedAt: completed ? existing?.completedAt || now : null,
    };

    const hadNullGamification = user.gamification === null;
    const gamification = ensureGamification(user);
    const recentRewards: any[] = [];
    const nextWatchedMinutes = Math.floor(nextProgress.watchedSeconds / 60);
    const earnedWatchMinutes = Math.max(
      0,
      nextWatchedMinutes - previousWatchedMinutes,
    );
    const watchPoints = calculatePoints(earnedWatchMinutes);

    if (watchPoints > 0) {
      const reward = awardPoints(
        user,
        watchPoints,
        `${earnedWatchMinutes} Watch Minutes`,
        'watch_minutes',
        {
          courseId: course._id.toString(),
          classId,
        },
      );

      if (reward) {
        recentRewards.push(reward);
      }
    }

    const alreadyRewardedClass = (gamification.rewardedClassIds || []).some(
      (id: any) => String(id) === classId,
    );
    if (nextProgress.completed && !alreadyRewardedClass) {
      gamification.rewardedClassIds.push(classId);

      const reward = awardPoints(
        user,
        25,
        'Class Completed',
        'class_completed',
        {
          courseId: course._id.toString(),
          classId,
        },
      );

      if (reward) {
        recentRewards.push(reward);
      }
    }

    if (process.env.NODE_ENV !== 'production') {
      console.debug('[LearningProgress]', {
        userId,
        courseId: course._id.toString(),
        classId,
        progressPercent: nextProgress.progressPercent,
        completed: nextProgress.completed,
      });
    }

    if (matchingEntries.length > 0) {
      enrollment.classProgress = enrollment.classProgress.filter(
        (entry: any) => String(entry?.classId || '') !== classId,
      );
      enrollment.classProgress.push(nextProgress);
    } else if (
      nextProgress.watchedSeconds > 0 ||
      nextProgress.coveredSeconds > 0 ||
      nextProgress.lastPositionSeconds > 0 ||
      nextProgress.completed
    ) {
      enrollment.classProgress.push(nextProgress);
    }

    if (nextProgress.watchedSeconds > 0 || nextProgress.coveredSeconds > 0) {
      const dateKey = this.getDateKey(now);

      if (!enrollment.activityDates.includes(dateKey)) {
        enrollment.activityDates.push(dateKey);
      }
    }

    enrollment.learningProgress = this.summariseLearningProgress(
      course,
      enrollment,
    );

    const courseId = course._id.toString();

    const alreadyRewardedCourse = (gamification.rewardedCourseIds || []).some(
      (id: any) => String(id) === courseId,
    );
    if (
      enrollment.learningProgress.totalClasses > 0 &&
      enrollment.learningProgress.completedClasses >=
        enrollment.learningProgress.totalClasses &&
      !alreadyRewardedCourse
    ) {
      gamification.rewardedCourseIds.push(courseId);

      const reward = awardPoints(
        user,
        100,
        'Course Completed',
        'course_completed',
        {
          courseId,
        },
      );

      if (reward) {
        recentRewards.push(reward);
      }
    }

    syncGamificationStats(user);

    const currentVersion = (user as any).__v;
    const updateFilter: Record<string, any> = {
      _id: user._id,
      [`course.${targetEnrollmentIndex}.courseId`]: enrollment.courseId,
    };

    // Scope writes strictly to the matched enrollment index (last-wins on duplicates) and course-owned gamification fields.
    // Unrelated enrollments and unrelated gamification properties (e.g., rewardedMilestones, profileCompletionRewards) are preserved.
    const setFields: Record<string, any> = {
      [`course.${targetEnrollmentIndex}.classProgress`]:
        enrollment.classProgress,
      [`course.${targetEnrollmentIndex}.activityDates`]:
        enrollment.activityDates,
      [`course.${targetEnrollmentIndex}.learningProgress`]:
        enrollment.learningProgress,
    };

    if (hadNullGamification) {
      setFields.gamification = user.gamification;
    } else {
      setFields['gamification.totalPoints'] = user.gamification.totalPoints;
      setFields['gamification.level'] = user.gamification.level;
      setFields['gamification.rank'] = user.gamification.rank;
      setFields['gamification.completedCourses'] =
        user.gamification.completedCourses;
      setFields['gamification.completedClasses'] =
        user.gamification.completedClasses;
      setFields['gamification.totalWatchMinutes'] =
        user.gamification.totalWatchMinutes;
      setFields['gamification.profileCompletion'] =
        user.gamification.profileCompletion;
      setFields['gamification.achievements'] = user.gamification.achievements;
      setFields['gamification.rewardedClassIds'] =
        user.gamification.rewardedClassIds;
      setFields['gamification.rewardedCourseIds'] =
        user.gamification.rewardedCourseIds;
      setFields['gamification.activityDates'] = user.gamification.activityDates;
      setFields['gamification.recentActivities'] =
        user.gamification.recentActivities;
    }

    const updateDoc: Record<string, any> = {
      $set: setFields,
    };

    if (typeof currentVersion === 'number' && Number.isFinite(currentVersion)) {
      updateFilter.__v = currentVersion;
      updateDoc.$inc = { __v: 1 };
    } else if (currentVersion === null) {
      // MongoDB rejects $inc on explicit null; initialize __v cleanly via $set.
      updateFilter.__v = null;
      setFields.__v = 1;
    } else {
      updateFilter.__v = { $exists: false };
      updateDoc.$inc = { __v: 1 };
    }

    const writeResult: any = await this.userModel.updateOne(
      updateFilter,
      updateDoc,
    );

    const isAcknowledged = writeResult?.acknowledged !== false;
    const isMatched =
      typeof writeResult?.matchedCount === 'number'
        ? writeResult.matchedCount > 0
        : (writeResult?.modifiedCount ?? 0) > 0;

    if (!isAcknowledged) {
      throw new InternalServerErrorException(
        'Failed to persist class progress',
      );
    }

    if (!isMatched) {
      if (attempt < 5) {
        return this.updateClassProgress(classId, userId, payload, attempt + 1);
      }
      throw new InternalServerErrorException(
        'Failed to persist class progress due to concurrent modification',
      );
    }

    const updatedClassProgress =
      enrollment.classProgress.find(
        (entry: any) => String(entry?.classId || '') === classId,
      ) || null;

    return {
      classProgress: updatedClassProgress
        ? this.normaliseClassProgress(updatedClassProgress, durationSeconds)
        : null,
      learningProgress: enrollment.learningProgress,
      gamification: user.gamification,
      rewards: recentRewards,
    };
  }
  async startStream(
    userId: string,
    classId: string,
    deviceId: string,
    browserFingerprint?: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    if (!deviceId) {
      throw new BadRequestException('Device ID missing');
    }

    await this.verifyClassStreamAccess(userId, classId, undefined, deviceId);

    // Clean up expired sessions first (if TTL hasn't kicked in yet)
    await this.activeStreamModel.updateMany(
      { userId, expiresAt: { $lt: new Date() }, status: 'ACTIVE' },
      { $set: { status: 'EXPIRED' } },
    );

    const active = await this.activeStreamModel.findOne({
      userId,
      status: 'ACTIVE',
    });

    // Existing stream on another device (HTTP 403 device restriction)
    if (active && active.deviceId !== deviceId) {
      console.warn(
        `[Stream] Device restriction: user=${userId.slice(-6)} already active on device=${active.deviceId.slice(0, 8)}..., requested by device=${deviceId.slice(0, 8)}...`,
      );
      throw new ForbiddenException(
        'Another device is currently watching a class. Please close the stream on the other device or wait 90 seconds for it to expire.',
      );
    }

    const expiresAt = new Date(Date.now() + 90000); // 90 seconds

    // Update existing stream on this device
    if (active) {
      active.classId = classId;
      active.heartbeatAt = new Date();
      active.expiresAt = expiresAt;
      active.browserFingerprint =
        browserFingerprint || active.browserFingerprint;
      active.ipAddress = ipAddress || active.ipAddress;
      active.userAgent = userAgent || active.userAgent;

      await active.save();

      return {
        success: true,
        stopToken: this.generateStopStreamToken(userId, deviceId, classId),
      };
    }

    // Create new stream (guard against concurrent startStream race via unique partial index)
    try {
      await this.activeStreamModel.create({
        userId,
        classId,
        deviceId,
        browserFingerprint,
        ipAddress,
        userAgent,
        status: 'ACTIVE',
        heartbeatAt: new Date(),
        expiresAt,
      });
    } catch (err: any) {
      if (err?.code === 11000) {
        const concurrent = await this.activeStreamModel.findOne({
          userId,
          status: 'ACTIVE',
        });
        if (concurrent && concurrent.deviceId !== deviceId) {
          throw new ForbiddenException(
            'Another device is currently watching a class. Please close the stream on the other device or wait 90 seconds for it to expire.',
          );
        }
        await this.activeStreamModel.findOneAndUpdate(
          { userId, deviceId, status: 'ACTIVE' },
          { classId, heartbeatAt: new Date(), expiresAt },
        );
      } else {
        throw err;
      }
    }

    return {
      success: true,
      stopToken: this.generateStopStreamToken(userId, deviceId, classId),
    };
  }

  private getStopStreamSecret(): string {
    const { accessSecret } = resolveJwtSecrets();
    return crypto
      .createHmac('sha256', accessSecret)
      .update('zeitnah-stop-stream-token-v1')
      .digest('hex');
  }

  public generateStopStreamToken(
    userId: string,
    deviceId: string,
    classId: string,
    ttlMs = 24 * 60 * 60 * 1000,
  ): string {
    const expiresAtMs = Date.now() + ttlMs;
    const payload = Buffer.from(
      JSON.stringify({ userId, deviceId, classId, exp: expiresAtMs }),
      'utf8',
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.getStopStreamSecret())
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  public verifyStopStreamToken(
    stopToken: string,
    deviceId: string,
    classId?: string,
  ): { userId: string } | null {
    if (!stopToken || typeof stopToken !== 'string' || !deviceId) {
      return null;
    }
    const parts = stopToken.split('.');
    if (parts.length !== 2) {
      return null;
    }
    const [payloadB64, sigB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.getStopStreamSecret())
      .update(payloadB64)
      .digest('base64url');

    const sigBuf = Buffer.from(sigB64);
    const expectedBuf = Buffer.from(expectedSig);
    if (
      sigBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return null;
    }

    try {
      const parsed = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8'),
      );
      if (
        !parsed?.userId ||
        parsed.deviceId !== deviceId ||
        typeof parsed.exp !== 'number' ||
        Date.now() > parsed.exp
      ) {
        return null;
      }
      if (classId && parsed.classId && parsed.classId !== classId) {
        return null;
      }
      return { userId: String(parsed.userId) };
    } catch {
      return null;
    }
  }

  async heartbeat(userId: string, deviceId: string, classId?: string) {
    if (!deviceId) {
      throw new BadRequestException('Device ID missing');
    }

    if (classId) {
      await this.verifyClassStreamAccess(userId, classId, undefined, deviceId);
    }

    const expiresAt = new Date(Date.now() + 90000); // 90 seconds

    // 1. Fast atomic update on existing active stream for this user & device
    const updated = await this.activeStreamModel.findOneAndUpdate(
      {
        userId,
        deviceId,
        status: 'ACTIVE',
      },
      {
        ...(classId ? { classId } : {}),
        heartbeatAt: new Date(),
        expiresAt,
      },
      { returnDocument: 'after' },
    );

    if (updated) {
      if (!classId && updated.classId) {
        await this.verifyClassStreamAccess(
          userId,
          updated.classId,
          undefined,
          deviceId,
        );
      }
      return { success: true };
    }

    // 2. Stream not updated as ACTIVE. Expire stale ACTIVE streams before checking other devices.
    if (typeof this.activeStreamModel.updateMany === 'function') {
      await this.activeStreamModel.updateMany(
        { userId, expiresAt: { $lt: new Date() }, status: 'ACTIVE' },
        { $set: { status: 'EXPIRED' } },
      );
    }

    const otherActive = await this.activeStreamModel.findOne({
      userId,
      status: 'ACTIVE',
    });

    if (otherActive && otherActive.deviceId !== deviceId) {
      console.warn(
        `[Heartbeat] Device restriction: user=${userId.slice(-6)} active on device=${otherActive.deviceId.slice(0, 8)}..., rejected device=${deviceId.slice(0, 8)}...`,
      );
      throw new ForbiddenException(
        'Another device is currently watching a class. Stream restricted.',
      );
    }

    // 3 & 4. Stream either expired/ended prematurely or was purged by MongoDB TTL.
    // Perform full user, device, and enrollment/ledger authorization before reactivating or recreating.
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    if (
      user.account_Status?.isBlocked ||
      user.account_Status?.isDeleted ||
      user.account_Status?.isActive === false
    ) {
      throw new UnauthorizedException('Account restricted');
    }

    const deviceSession = user.devices?.find((d) => d.deviceId === deviceId);
    if (
      !deviceSession ||
      !deviceSession.refreshTokenExpiry ||
      new Date() > new Date(deviceSession.refreshTokenExpiry)
    ) {
      console.warn(
        `[Heartbeat] Device session expired for user=${userId.slice(-6)}, device=${deviceId.slice(0, 8)}...`,
      );
      throw new UnauthorizedException('Device session expired');
    }

    const existingStream = await this.activeStreamModel.findOne({
      userId,
      deviceId,
    });

    let targetClassId = classId || existingStream?.classId;
    if (!targetClassId) {
      const ledgerMap = await this.getStudentFeeLedgerMap(user);
      for (const c of user.course || []) {
        const courseKey = c?.courseId ? String(c.courseId) : '';
        if (
          !this.hasActiveEnrollmentAccess(
            c,
            user,
            this.getCourseLedgerEntry(ledgerMap, courseKey),
          )
        ) {
          continue;
        }
        for (const cp of c.classProgress || []) {
          if (cp.classId) {
            targetClassId = cp.classId.toString();
            break;
          }
        }
        if (targetClassId) break;
      }
    }

    if (!targetClassId) {
      console.warn(
        `[Heartbeat] Stream record not found and no class identified for user=${userId.slice(-6)}, device=${deviceId.slice(0, 8)}...`,
      );
      throw new UnauthorizedException('Session expired or invalid device');
    }

    if (!classId) {
      await this.verifyClassStreamAccess(userId, targetClassId, user, deviceId);
    }

    try {
      if (existingStream) {
        const recovered = await this.activeStreamModel.findOneAndUpdate(
          {
            _id: existingStream._id,
          },
          {
            status: 'ACTIVE',
            classId: targetClassId,
            heartbeatAt: new Date(),
            expiresAt,
          },
          { returnDocument: 'after' },
        );

        if (recovered) {
          console.log(
            `[Heartbeat] Auto-recovered expired stream for user=${userId.slice(-6)}, device=${deviceId.slice(0, 8)}...`,
          );
          return { success: true, recovered: true };
        }
      }

      // Recreate purged stream record in a controlled manner
      await this.activeStreamModel.create({
        userId,
        deviceId,
        classId: targetClassId,
        status: 'ACTIVE',
        heartbeatAt: new Date(),
        expiresAt,
      });
    } catch (err: any) {
      if (err?.code === 11000) {
        const concurrent = await this.activeStreamModel.findOne({
          userId,
          status: 'ACTIVE',
        });
        if (concurrent && concurrent.deviceId !== deviceId) {
          throw new ForbiddenException(
            'Another device is currently watching a class. Stream restricted.',
          );
        }
        await this.activeStreamModel.findOneAndUpdate(
          { userId, deviceId, status: 'ACTIVE' },
          { classId: targetClassId, heartbeatAt: new Date(), expiresAt },
        );
        return { success: true, recovered: true };
      }
      throw err;
    }

    console.log(
      `[Heartbeat] Controlled recovery: recreated purged stream for user=${userId.slice(-6)}, device=${deviceId.slice(0, 8)}..., class=${targetClassId.slice(-6)}`,
    );

    return { success: true, recovered: true, recreated: true };
  }

  private getPlaylistTicketSecret(): string {
    const { accessSecret } = resolveJwtSecrets();
    return crypto
      .createHmac('sha256', accessSecret)
      .update('zeitnah-hls-playlist-ticket-v1')
      .digest('hex');
  }

  public generatePlaylistTicket(
    userId: string,
    classId: string,
    ttlMs = 6 * 60 * 60 * 1000,
  ): string {
    const exp = Date.now() + ttlMs;
    const payload = Buffer.from(
      JSON.stringify({ userId: String(userId), classId: String(classId), exp }),
      'utf8',
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.getPlaylistTicketSecret())
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  public verifyPlaylistTicket(
    ticket?: string | null,
    classId?: string,
  ): { userId: string } | null {
    if (!ticket || typeof ticket !== 'string') return null;
    const parts = ticket.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.getPlaylistTicketSecret())
      .update(payloadB64)
      .digest('base64url');
    const sigBuf = Buffer.from(sigB64);
    const expectedBuf = Buffer.from(expectedSig);
    if (
      sigBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return null;
    }
    try {
      const parsed = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8'),
      );
      if (
        !parsed?.userId ||
        typeof parsed.exp !== 'number' ||
        Date.now() > parsed.exp
      ) {
        return null;
      }
      if (classId && parsed.classId !== String(classId)) {
        return null;
      }
      return { userId: String(parsed.userId) };
    } catch {
      return null;
    }
  }

  async stopStream(userId: string, deviceId: string, classId?: string) {
    const query: any = {
      userId,
      deviceId,
      status: 'ACTIVE',
    };
    if (classId) {
      query.classId = classId;
    }
    await this.activeStreamModel.updateMany(query, {
      $set: {
        status: 'ENDED',
        expiresAt: new Date(Date.now() + 60000), // 60s grace window before TTL purge
      },
    });

    return { success: true };
  }

  private resolveApiBaseUrl(requestBaseUrl?: string): string {
    const rawBaseUrl = (
      process.env.API_URL?.trim() ||
      requestBaseUrl?.trim() ||
      'https://zeitnahacademy.com/api'
    ).replace(/\/+$/, '');
    return rawBaseUrl.endsWith('/api') ? rawBaseUrl : `${rawBaseUrl}/api`;
  }

  async getSecureVideoPlayback(
    classId: string,
    userId: string,
    requestBaseUrl?: string,
  ) {
    if (!Types.ObjectId.isValid(classId)) {
      throw new NotFoundException('Class not found');
    }
    const course = await this.courseModel.findOne({
      'chapters.classes._id': classId,
    });

    if (!course) {
      throw new NotFoundException('Class not found');
    }

    const user = userId ? await this.userModel.findById(userId) : null;
    const courseIdStr = course._id.toString();
    const ledgerMap = user
      ? await this.getStudentFeeLedgerMap(user)
      : new Map();
    const enrollment = this.findUserEnrollment(user, courseIdStr);
    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    );
    const purchased = access.hasAccess;

    const isUnlocked = purchased || this.isFreePreviewClass(course, classId);

    if (!isUnlocked) {
      throw this.buildAccessForbiddenException(
        courseIdStr,
        access,
        'Purchase course to access video stream',
        Boolean(enrollment),
      );
    }

    let foundClass: any = null;
    for (const chapter of course.chapters || []) {
      const cls = chapter?.classes?.find(
        (c: any) => c?._id?.toString() === classId,
      );
      if (cls) {
        foundClass = cls;
        break;
      }
    }

    if (!foundClass) {
      throw new NotFoundException('Class not found');
    }

    const videoSource = this.getClassVideoSource(
      course.type,
      foundClass.videoSource,
    );
    const videoTarget =
      foundClass.videoUrl || (videoSource === 's3' ? foundClass.videoId : '');

    if (!videoTarget) {
      throw new NotFoundException('Video not found for this class');
    }

    let playbackUrl: string;
    const cleanTargetPath = String(videoTarget)
      .split('?')[0]
      .trim()
      .toLowerCase();

    if (cleanTargetPath.endsWith('.m3u8')) {
      const baseUrl = this.resolveApiBaseUrl(requestBaseUrl);
      const ticket = this.generatePlaylistTicket(userId, classId);
      playbackUrl = `${baseUrl}/courses/video/${classId}/playlist.m3u8?pt=${encodeURIComponent(ticket)}`;
    } else {
      // Fallback for MP4 videos that haven't been converted to HLS yet
      playbackUrl = await this.signedUrlService.generateSignedVideoUrl(
        videoTarget,
        86400,
      );
    }

    return {
      playbackUrl,
      watermarkData: {
        userId: user?._id,
        name: user?.name || '',
        email: user?.email,
      },
    };
  }

  async getSecurePlaylist(
    classId: string,
    userId: string,
    requestedChildKey?: string,
    playlistTicket?: string,
    requestBaseUrl?: string,
  ): Promise<string> {
    if (!Types.ObjectId.isValid(classId)) {
      throw new NotFoundException('Class not found');
    }
    const course = await this.courseModel.findOne({
      'chapters.classes._id': classId,
    });

    if (!course) {
      throw new NotFoundException('Class not found');
    }

    const user = userId ? await this.userModel.findById(userId) : null;
    const courseIdStr = course._id.toString();
    const ledgerMap = user
      ? await this.getStudentFeeLedgerMap(user)
      : new Map();
    const enrollment = this.findUserEnrollment(user, courseIdStr);
    const access = this.evaluateEnrollmentAccess(
      enrollment,
      user,
      this.getCourseLedgerEntry(ledgerMap, courseIdStr),
    );
    const purchased = access.hasAccess;

    const isUnlocked = purchased || this.isFreePreviewClass(course, classId);

    if (!isUnlocked) {
      throw this.buildAccessForbiddenException(
        courseIdStr,
        access,
        'Purchase course to access video stream',
        Boolean(enrollment),
      );
    }

    let foundClass: any = null;
    for (const chapter of course.chapters || []) {
      const cls = chapter?.classes?.find(
        (c: any) => c?._id?.toString() === classId,
      );
      if (cls) {
        foundClass = cls;
        break;
      }
    }

    if (!foundClass) {
      throw new NotFoundException('Class not found');
    }

    const videoSource = this.getClassVideoSource(
      course.type,
      foundClass.videoSource,
    );
    const videoTarget =
      foundClass.videoUrl || (videoSource === 's3' ? foundClass.videoId : '');
    if (!videoTarget) {
      throw new NotFoundException('Video not found');
    }

    const rootNormalized =
      typeof this.hlsService?.normalizeObjectKey === 'function'
        ? this.hlsService.normalizeObjectKey(videoTarget)
        : String(videoTarget).trim().replace(/^\/+/, '');
    const rootFolderPrefix = rootNormalized.substring(
      0,
      rootNormalized.lastIndexOf('/') + 1,
    );

    let targetManifestKey = videoTarget;
    if (requestedChildKey) {
      const rawChild = String(requestedChildKey).trim();
      let decodedChild = rawChild;
      try {
        decodedChild = decodeURIComponent(rawChild);
      } catch {
        throw new BadRequestException('Invalid playlist variant key');
      }

      if (
        rawChild.includes('\\') ||
        decodedChild.includes('\\') ||
        rawChild.includes('\0') ||
        decodedChild.includes('\0') ||
        /^[a-z][a-z0-9+.-]*:/i.test(rawChild) ||
        /^[a-z][a-z0-9+.-]*:/i.test(decodedChild)
      ) {
        throw new BadRequestException('Invalid playlist variant key');
      }

      const normalizedInput = (
        typeof this.hlsService?.normalizeObjectKey === 'function'
          ? this.hlsService.normalizeObjectKey(decodedChild)
          : decodedChild
      ).replace(/^\/+/, '');

      const cleanChild = path.posix.normalize(normalizedInput);
      if (
        !cleanChild ||
        cleanChild === '.' ||
        cleanChild === '..' ||
        cleanChild.startsWith('../') ||
        cleanChild.includes('/../') ||
        cleanChild.includes('..') ||
        (rootFolderPrefix && !cleanChild.startsWith(rootFolderPrefix))
      ) {
        throw new BadRequestException('Invalid playlist variant key');
      }
      targetManifestKey = cleanChild;
    }

    const baseUrl = this.resolveApiBaseUrl(requestBaseUrl);
    const activeTicket =
      playlistTicket ||
      (userId ? this.generatePlaylistTicket(userId, classId) : '');

    return this.hlsService.getSecurePlaylist(targetManifestKey, {
      rewriteVariantPlaylistUrl: (childKey: string) =>
        `${baseUrl}/courses/video/${classId}/playlist.m3u8?key=${encodeURIComponent(childKey)}${activeTicket ? `&pt=${encodeURIComponent(activeTicket)}` : ''}`,
    });
  }

  async convertVideoToHls(classId: string) {
    if (!Types.ObjectId.isValid(classId)) {
      throw new NotFoundException('Class not found');
    }
    const course = await this.courseModel.findOne({
      'chapters.classes._id': classId,
    });

    if (!course) {
      throw new NotFoundException('Class not found');
    }

    let foundClass: any = null;
    for (const chapter of course.chapters || []) {
      const cls = chapter?.classes?.find(
        (c: any) => c?._id?.toString() === classId,
      );
      if (cls) {
        foundClass = cls;
        break;
      }
    }

    if (!foundClass) {
      throw new NotFoundException('Class not found');
    }

    const videoSource = this.getClassVideoSource(
      course.type,
      foundClass.videoSource,
    );
    if (videoSource !== 's3') {
      throw new BadRequestException(
        'Only S3-backed lessons can be converted to HLS',
      );
    }

    const videoTarget = foundClass?.videoUrl || foundClass?.videoId;
    if (!videoTarget) {
      throw new NotFoundException('Video not found');
    }

    const result = await this.hlsService.convertVideoToHls(videoTarget);

    if (result.success && result.hlsPath) {
      foundClass.videoUrl = result.hlsPath;
      if (typeof this.courseModel.updateOne === 'function') {
        await this.courseModel.updateOne(
          { _id: course._id },
          { $set: { 'chapters.$[].classes.$[cls].videoUrl': result.hlsPath } },
          { arrayFilters: [{ 'cls._id': foundClass._id }] },
        );
      } else {
        await course.save();
      }
    }

    return result;
  }

  private async signCourseImages(courseObj: any, shallow = false) {
    if (!courseObj) return courseObj;

    if (courseObj.image) {
      courseObj.coverImage = courseObj.image;
      delete courseObj.image;
    }

    // Collect all signing promises to run concurrently
    const signingTasks: Promise<void>[] = [];

    if (courseObj.coverImage) {
      signingTasks.push(
        this.signedUrlService
          .generateSignedImageUrl(courseObj.coverImage)
          .then((url) => {
            courseObj.coverImage = url;
          }),
      );
    }

    if (shallow) {
      await Promise.all(signingTasks);
      return courseObj;
    }

    if (courseObj.chapters && Array.isArray(courseObj.chapters)) {
      courseObj.chapters.sort(
        (a: any, b: any) => (a.order || 0) - (b.order || 0),
      );
      for (const chapter of courseObj.chapters) {
        if (chapter.imageName) {
          chapter.coverImage = chapter.imageName;
          delete chapter.imageName;
        }
        if (chapter.coverImage) {
          signingTasks.push(
            this.signedUrlService
              .generateSignedImageUrl(chapter.coverImage)
              .then((url) => {
                chapter.coverImage = url;
              }),
          );
        }
        if (chapter.classes && Array.isArray(chapter.classes)) {
          chapter.classes.sort(
            (a: any, b: any) => (a.order || 0) - (b.order || 0),
          );
          for (const cls of chapter.classes) {
            if (cls.thumbnail) {
              cls.coverImage = cls.thumbnail;
              delete cls.thumbnail;
            }
            if (cls.coverImage) {
              signingTasks.push(
                this.signedUrlService
                  .generateSignedImageUrl(cls.coverImage)
                  .then((url) => {
                    cls.coverImage = url;
                  }),
              );
            }
            if (cls.exercises && Array.isArray(cls.exercises)) {
              cls.exercises.sort(
                (a: any, b: any) => (a.order || 0) - (b.order || 0),
              );
              for (const exercise of cls.exercises) {
                if (exercise.file) {
                  signingTasks.push(
                    this.signedUrlService
                      .generateSignedImageUrl(exercise.file)
                      .then((url) => {
                        exercise.file = url;
                      }),
                  );
                }
              }
            }
          }
        }
      }
    }

    // Execute all S3 signed URL requests in parallel
    await Promise.all(signingTasks);

    return courseObj;
  }

  // ==================================================
  // CREATE COURSE ENQUIRY
  // ==================================================
  async createCourseEnquiry(dto: CreateCourseEnquiryDto, userId?: string) {
    const enquiry = await this.courseEnquiryModel.create({
      courseId: new Types.ObjectId(dto.courseId),
      courseName: dto.courseName,
      name: dto.name,
      email: dto.email,
      phone: dto.phone,
      message: dto.message || '',
      userId: userId ? new Types.ObjectId(userId) : undefined,
    });

    const envEmails =
      process.env.ENQUIRY_NOTIFICATION_EMAILS ||
      process.env.ALERT_EMAIL ||
      process.env.DEV_TEAM_EMAIL ||
      '';
    const recipients = envEmails
      ? envEmails
          .split(',')
          .map((e) => e.trim())
          .filter((e) => e.includes('@'))
      : [];

    if (recipients.length > 0) {
      const emailHtml = generateCourseEnquiryNotificationEmailHtml({
        courseName: dto.courseName,
        name: dto.name,
        email: dto.email,
        phone: dto.phone,
        message: dto.message,
      });

      const textContent = generateCourseEnquiryNotificationEmailText(dto);

      try {
        await this.getEmailService().sendEmail({
          from:
            process.env.RESEND_FROM_EMAIL ||
            'Zeitnah Enquiries <onboarding@resend.dev>',
          to: recipients,
          subject: `🎓 New Course Enquiry: ${dto.courseName} - ${dto.name}`,
          html: emailHtml,
          text: textContent,
        });
      } catch (err) {
        console.error('[CoursesService] Failed to send enquiry email:', err);
      }
    }

    return {
      message: 'Course enquiry submitted successfully',
      enquiry,
    };
  }
}
