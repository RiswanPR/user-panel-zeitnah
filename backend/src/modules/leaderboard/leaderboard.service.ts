import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectModel, InjectConnection } from '@nestjs/mongoose';
import { Model, Types, Connection } from 'mongoose';
import { User, UserDocument } from '../auth/schemas/user.schema';
import { Course, CourseDocument } from '../courses/schemas/course.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import {
  calculateLevel,
  calculateRank,
  calculateStreak,
  getNextLevelProgress,
  syncGamificationStats,
} from '../../common/gamification.helpers';
import { escapeRegex } from '../../common/utils/regex.util';
import { GetLeaderboardDto } from './dto/get-leaderboard.dto';

export interface LeaderboardStudentDto {
  id: string;
  rank: number;
  name: string;
  username: string;
  avatar: string;
  points: number;
  level: number;
  rankTitle: string;
  completedClasses: number;
  completedCourses: number;
  streak: number;
  isVerified: boolean;
  isYou: boolean;
  isPublicProfileAvailable: boolean;
}

export interface CourseLeaderboardStudentDto {
  id: string;
  rank: number;
  name: string;
  username: string;
  avatar: string;
  courseXp: number;
  level: number;
  rankTitle: string;
  completionPercent: number;
  completedClasses: number;
  totalClasses: number;
  streak: number;
  isVerified: boolean;
  isYou: boolean;
  isPublicProfileAvailable: boolean;
}

@Injectable()
export class LeaderboardService {
  private readonly logger = new Logger(LeaderboardService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Course.name)
    private readonly courseModel: Model<CourseDocument>,
    private readonly signedUrlService: SignedUrlService,
    @Optional()
    @InjectConnection()
    private readonly connection?: Connection,
  ) { }

  /**
   * Base filter ensuring only eligible active students are included in leaderboards.
   */
  private getEligibleStudentFilter(): Record<string, any> {
    return {
      role: 'student',
      'account_Status.isBlocked': { $ne: true },
      'account_Status.isDeleted': { $ne: true },
      'account_Status.isActive': { $ne: false },
    };
  }

  /**
   * Transforms a User document into a safe, sanitized LeaderboardStudentDto.
   */
  private async transformGlobalStudent(
    user: any,
    rankPosition: number,
    currentUserId?: string,
  ): Promise<LeaderboardStudentDto> {
    const userObj = user.toObject ? user.toObject() : user;
    let avatar = userObj.avatar || '';
    if (avatar) {
      avatar = await this.signedUrlService.generateSignedImageUrl(avatar);
    }
    const streak = calculateStreak(userObj.gamification?.activityDates || []);
    const isYou =
      currentUserId && userObj._id
        ? userObj._id.toString() === currentUserId.toString()
        : false;

    return {
      id: userObj._id.toString(),
      rank: rankPosition,
      name: userObj.name || 'Anonymous Learner',
      username: userObj.username || '',
      avatar,
      points: userObj.gamification?.totalPoints || 0,
      level: userObj.gamification?.level || 1,
      rankTitle: userObj.gamification?.rank || 'Beginner',
      completedClasses: userObj.gamification?.completedClasses || 0,
      completedCourses: userObj.gamification?.completedCourses || 0,
      streak,
      isVerified: Boolean(userObj.account_Status?.isVerified),
      isYou,
      isPublicProfileAvailable:
        userObj.profileVisibility !== 'PRIVATE' &&
        userObj.publicProfilePublished !== false,
    };
  }

  /**
   * Calculates deterministic global rank for a student using fast indexed aggregation.
   * Handles legacy users with missing/null gamification fields gracefully.
   */
  async getStudentGlobalRank(
    userId: string,
  ): Promise<{ rank: number; student: UserDocument } | null> {
    const student = await this.userModel.findById(userId);
    if (!student) return null;

    syncGamificationStats(student);

    const pts = Number(student.gamification?.totalPoints) || 0;
    const lvl = Number(student.gamification?.level) || 1;
    const cls = Number(student.gamification?.completedClasses) || 0;
    const createdAt = (student as any).createdAt || new Date(0);
    const studentId = student._id;

    const ahead = await this.userModel.aggregate([
      { $match: this.getEligibleStudentFilter() },
      {
        $addFields: {
          effectivePoints: { $ifNull: ['$gamification.totalPoints', 0] },
          effectiveLevel: { $ifNull: ['$gamification.level', 1] },
          effectiveClasses: { $ifNull: ['$gamification.completedClasses', 0] },
          effectiveCreatedAt: { $ifNull: ['$createdAt', new Date(0)] },
        },
      },
      {
        $match: {
          $or: [
            { effectivePoints: { $gt: pts } },
            { effectivePoints: pts, effectiveLevel: { $gt: lvl } },
            {
              effectivePoints: pts,
              effectiveLevel: lvl,
              effectiveClasses: { $gt: cls },
            },
            {
              effectivePoints: pts,
              effectiveLevel: lvl,
              effectiveClasses: cls,
              effectiveCreatedAt: { $lt: createdAt },
            },
            {
              effectivePoints: pts,
              effectiveLevel: lvl,
              effectiveClasses: cls,
              effectiveCreatedAt: createdAt,
              _id: { $lt: studentId },
            },
          ],
        },
      },
      { $count: 'count' },
    ]);

    const aheadCount = ahead[0]?.count || 0;

    return {
      rank: aheadCount + 1,
      student,
    };
  }

  /**
   * Global student leaderboard with server-side pagination, search, filters,
   * deterministic tie-breaking, and top-3 podium.
   */
  async getGlobalLeaderboard(query: GetLeaderboardDto, currentUserId: string) {
    const requestedLimit = Number(query.limit) || 20;
    const limit = Math.min(20, Math.max(1, requestedLimit));
    const page = Math.max(1, Number(query.page) || 1);
    const skip = (page - 1) * limit;

    const matchFilter: Record<string, any> = this.getEligibleStudentFilter();

    if (query.q && query.q.trim()) {
      const clean = escapeRegex(query.q.trim());
      const regex = new RegExp(clean, 'i');
      matchFilter.$or = [{ name: regex }, { username: regex }];
    }

    if (query.level) {
      matchFilter['gamification.level'] = Number(query.level);
    }

    if (query.rank && query.rank.trim()) {
      matchFilter['gamification.rank'] = query.rank.trim();
    }

    const baseNormalization = {
      $addFields: {
        effectivePoints: { $ifNull: ['$gamification.totalPoints', 0] },
        effectiveLevel: { $ifNull: ['$gamification.level', 1] },
        effectiveClasses: { $ifNull: ['$gamification.completedClasses', 0] },
        effectiveCreatedAt: { $ifNull: ['$createdAt', new Date(0)] },
      },
    };

    const sortStage = {
      $sort: {
        effectivePoints: -1,
        effectiveLevel: -1,
        effectiveClasses: -1,
        effectiveCreatedAt: 1,
        _id: 1,
      } as Record<string, 1 | -1>,
    };

    const projectStage = {
      $project: {
        name: 1,
        username: 1,
        avatar: 1,
        createdAt: '$effectiveCreatedAt',
        'gamification.totalPoints': '$effectivePoints',
        'gamification.level': '$effectiveLevel',
        'gamification.rank': { $ifNull: ['$gamification.rank', 'Beginner'] },
        'gamification.completedClasses': '$effectiveClasses',
        'gamification.completedCourses': {
          $ifNull: ['$gamification.completedCourses', 0],
        },
        'gamification.activityDates': {
          $ifNull: ['$gamification.activityDates', []],
        },
        'account_Status.isVerified': {
          $ifNull: ['$account_Status.isVerified', false],
        },
        profileVisibility: 1,
        publicProfilePublished: 1,
      },
    };

    const effectiveLimit = Math.max(0, Math.min(limit, 20 - skip));

    const [rawLearners, totalLearners, rawPodium] = await Promise.all([
      effectiveLimit > 0
        ? this.userModel.aggregate(
          [
            { $match: matchFilter },
            baseNormalization,
            sortStage,
            { $skip: skip },
            { $limit: effectiveLimit },
            projectStage,
          ],
          { allowDiskUse: true },
        )
        : Promise.resolve([]),
      this.userModel.countDocuments(matchFilter),
      this.userModel.aggregate(
        [
          { $match: this.getEligibleStudentFilter() },
          baseNormalization,
          sortStage,
          { $limit: 3 },
          projectStage,
        ],
        { allowDiskUse: true },
      ),
    ]);

    const topPodium = await Promise.all(
      rawPodium.map((user, idx) =>
        this.transformGlobalStudent(user, idx + 1, currentUserId),
      ),
    );

    const learners = await Promise.all(
      rawLearners.map((user, idx) =>
        this.transformGlobalStudent(user, skip + idx + 1, currentUserId),
      ),
    );

    // Current student's position telemetry
    let currentStudentTelemetry = null;
    const rankResult = await this.getStudentGlobalRank(currentUserId);
    if (rankResult) {
      const { rank, student } = rankResult;
      const totalEligible = await this.userModel.countDocuments(
        this.getEligibleStudentFilter(),
      );
      const levelProgress = getNextLevelProgress(
        student.gamification?.totalPoints || 0,
      );

      currentStudentTelemetry = {
        rank,
        points: student.gamification?.totalPoints || 0,
        level: student.gamification?.level || 1,
        rankTitle: student.gamification?.rank || 'Beginner',
        completedClasses: student.gamification?.completedClasses || 0,
        completedCourses: student.gamification?.completedCourses || 0,
        totalLearners: totalEligible,
        levelProgress,
      };
    }

    // Top 20 Rule: cap visible total to at most 20
    const visibleTotal = Math.min(20, totalLearners);
    const totalPages = Math.max(1, Math.ceil(visibleTotal / limit));

    return {
      topPodium,
      learners,
      totalLearners: visibleTotal,
      page,
      totalPages,
      currentStudent: currentStudentTelemetry,
    };
  }

  /**
   * Returns personal leaderboard position and level progression for authenticated student.
   */
  async getMyLeaderboardPosition(userId: string) {
    const rankResult = await this.getStudentGlobalRank(userId);
    if (!rankResult) {
      throw new NotFoundException('Student account not found');
    }

    const { rank, student } = rankResult;
    const totalLearners = await this.userModel.countDocuments(
      this.getEligibleStudentFilter(),
    );
    const levelProgress = getNextLevelProgress(
      student.gamification?.totalPoints || 0,
    );

    return {
      rank,
      points: student.gamification?.totalPoints || 0,
      level: student.gamification?.level || 1,
      rankTitle: student.gamification?.rank || 'Beginner',
      completedClasses: student.gamification?.completedClasses || 0,
      completedCourses: student.gamification?.completedCourses || 0,
      totalLearners,
      levelProgress,
    };
  }

  /**
   * Computes course XP from an enrollment record according to Zeitnah rules:
   * - 1 XP per watched minute
   * - 25 XP per completed class
   * - 100 XP bonus if course fully completed
   */
  private computeCourseXp(enrollment: any): {
    courseXp: number;
    completionPercent: number;
    completedClasses: number;
    totalClasses: number;
  } {
    if (!enrollment) {
      return {
        courseXp: 0,
        completionPercent: 0,
        completedClasses: 0,
        totalClasses: 0,
      };
    }

    const learningProgress = enrollment.learningProgress || {};
    const rawClassProgress = Array.isArray(enrollment.classProgress)
      ? enrollment.classProgress
      : [];
    const byClass = new Map<string, any>();
    for (const rawItem of rawClassProgress) {
      const item =
        rawItem && typeof rawItem.toObject === 'function'
          ? rawItem.toObject()
          : rawItem;
      const id = item?.classId ? String(item.classId) : '';
      if (!id) continue;
      const prev = byClass.get(id);
      if (!prev) {
        byClass.set(id, {
          ...item,
          classId: id,
          watchedSeconds: Number(item.watchedSeconds) || 0,
          completed: Boolean(item.completed),
        });
      } else {
        byClass.set(id, {
          ...prev,
          ...item,
          classId: id,
          watchedSeconds: Math.max(
            Number(prev.watchedSeconds) || 0,
            Number(item.watchedSeconds) || 0,
          ),
          completed: Boolean(prev.completed || item.completed),
        });
      }
    }
    const classProgress = Array.from(byClass.values());

    // Match CoursesService per-class watch-minute XP calculation
    const watchMinutes = classProgress.reduce(
      (sum: number, item: any) =>
        sum + Math.floor(Math.max(0, Number(item.watchedSeconds) || 0) / 60),
      0,
    );

    const completedClasses =
      Number(learningProgress.completedClasses) ||
      classProgress.filter((item: any) => Boolean(item.completed)).length ||
      0;
    const totalClasses = Number(learningProgress.totalClasses) || 0;

    const isCourseCompleted =
      totalClasses > 0 && completedClasses >= totalClasses;

    const courseXp =
      watchMinutes + completedClasses * 25 + (isCourseCompleted ? 100 : 0);

    const completionPercent =
      Number(learningProgress.completionPercent) ||
      (totalClasses > 0
        ? Math.min(100, Math.round((completedClasses / totalClasses) * 100))
        : 0);

    return {
      courseXp,
      completionPercent,
      completedClasses,
      totalClasses,
    };
  }

  private static readonly BLOCKED_ENROLLMENT_STATUSES = new Set([
    'fee_blocked',
    'fee_hold',
    'denied_pending_fee',
    'denied_fee',
    'denied_overdue',
    'denied_manual',
    'denied',
    'blocked',
    'revoked',
    'expired',
    'denied_expired',
    'overdue',
    'hold',
    'unpaid_blocked',
    'suspended',
    'suspended_fee',
    'cancelled',
    'inactive',
  ]);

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

  private stringifyId(id: unknown): string {
    if (typeof id === 'string') return id;
    if (typeof id === 'number' || typeof id === 'bigint') return String(id);
    if (
      id &&
      typeof id === 'object' &&
      typeof (id as { toString?: unknown }).toString === 'function'
    ) {
      const str = (id as { toString(): string }).toString();
      return str === '[object Object]' ? '' : str;
    }
    return '';
  }

  private async getStudentFeeLedgerMap(
    userId: unknown,
  ): Promise<Map<string, any>> {
    const ledgerMap = new Map<string, any>();
    try {
      const db = this.connection?.db;
      const userIdStr = this.stringifyId(userId);
      if (!db || !userIdStr) {
        return ledgerMap;
      }
      const filters: any[] = [{ studentId: userId }, { userId }];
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
        const ownerId = this.stringifyId(doc?.studentId ?? doc?.userId);
        if (ownerId && ownerId !== userIdStr) continue;
        const key = doc?.courseId ? this.stringifyId(doc.courseId) || '__global__' : '__global__';
        if (!ledgerMap.has(key)) {
          ledgerMap.set(key, doc);
        }
      }
    } catch {
      // Collection optional or unavailable in isolated unit tests
    }
    return ledgerMap;
  }

  private async getCourseLedgerEntriesForUsers(
    userIds: unknown[],
    courseIdStr: string,
  ): Promise<Map<string, any>> {
    const resolvedByUser = new Map<string, any>();
    try {
      const db = this.connection?.db;
      if (!db || !Array.isArray(userIds) || userIds.length === 0) {
        return resolvedByUser;
      }

      const idCandidates: any[] = [];
      for (const id of userIds) {
        const str = this.stringifyId(id);
        if (!str) continue;
        idCandidates.push(str);
        if (Types.ObjectId.isValid(str)) {
          idCandidates.push(new Types.ObjectId(str));
        }
      }
      if (idCandidates.length === 0) {
        return resolvedByUser;
      }

      const docs = await db
        .collection('student_fee_ledgers')
        .find({
          $or: [
            { studentId: { $in: idCandidates } },
            { userId: { $in: idCandidates } },
          ],
        })
        .toArray();

      docs.sort((a: any, b: any) => {
        const timeA =
          new Date(a?.updatedAt || a?.createdAt || 0).getTime() || 0;
        const timeB =
          new Date(b?.updatedAt || b?.createdAt || 0).getTime() || 0;
        return timeB - timeA;
      });

      const perUserMaps = new Map<string, Map<string, any>>();
      for (const doc of docs) {
        const ownerStr = this.stringifyId(doc?.studentId ?? doc?.userId);
        if (!ownerStr) continue;
        let entryMap = perUserMaps.get(ownerStr);
        if (!entryMap) {
          entryMap = new Map<string, any>();
          perUserMaps.set(ownerStr, entryMap);
        }
        const key = doc?.courseId ? this.stringifyId(doc.courseId) || '__global__' : '__global__';
        if (!entryMap.has(key)) {
          entryMap.set(key, doc);
        }
      }

      for (const [ownerStr, entryMap] of perUserMaps.entries()) {
        const matched =
          entryMap.get(courseIdStr) || entryMap.get('__global__');
        if (matched) {
          resolvedByUser.set(ownerStr, matched);
        }
      }
    } catch {
      // Collection optional or unavailable in isolated unit tests
    }
    return resolvedByUser;
  }

  private getCourseLedgerEntry(
    ledgerMap: Map<string, any>,
    courseId: string,
  ): any {
    return ledgerMap.get(courseId) || ledgerMap.get('__global__');
  }

  private findLastEnrollment(courses: any[], courseIdStr: string) {
    if (!Array.isArray(courses)) return undefined;
    for (let i = courses.length - 1; i >= 0; i -= 1) {
      const entry = courses[i];
      if (entry?.courseId && entry.courseId.toString() === courseIdStr) {
        return entry;
      }
    }
    return undefined;
  }

  private isEnrollmentAccessible(
    enrollment: any,
    user?: any,
    ledgerEntry?: any,
  ): boolean {
    if (!enrollment) return false;
    const userAccessStatus = String(user?.accessStatus || '')
      .trim()
      .toLowerCase();
    if (
      user?.feeAccessDenied === true ||
      user?.feeBlocked === true ||
      user?.accessBlocked === true ||
      user?.canAccess === false ||
      LeaderboardService.BLOCKED_ENROLLMENT_STATUSES.has(userAccessStatus)
    ) {
      return false;
    }
    if (
      enrollment.isActive === false ||
      enrollment.accessRevoked === true ||
      enrollment.feeAccessDenied === true ||
      enrollment.feeBlocked === true ||
      enrollment.accessBlocked === true ||
      enrollment.canAccess === false ||
      (Number(enrollment.pendingBalance) > 0 &&
        enrollment.accessBlocked === true)
    ) {
      return false;
    }
    if (
      ledgerEntry &&
      (ledgerEntry.isActive === false ||
        ledgerEntry.accessRevoked === true ||
        ledgerEntry.accessBlocked === true ||
        ledgerEntry.feeAccessDenied === true ||
        ledgerEntry.feeBlocked === true ||
        ledgerEntry.canAccess === false)
    ) {
      return false;
    }
    const statusValues = [
      enrollment.accessStatus,
      enrollment.feeStatus,
      enrollment.status,
      ledgerEntry?.accessStatus,
      ledgerEntry?.feeStatus,
      ledgerEntry?.status,
    ]
      .map((val) =>
        String(val || '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean);
    if (
      statusValues.some((s) =>
        LeaderboardService.BLOCKED_ENROLLMENT_STATUSES.has(s),
      )
    ) {
      return false;
    }
    const parsedEnd = this.parseValidAccessDate(
      ledgerEntry?.enrollmentEndDate ||
      ledgerEntry?.End_Date ||
      ledgerEntry?.endDate ||
      enrollment.enrollmentEndDate ||
      enrollment.End_Date ||
      enrollment.endDate,
    );
    if (parsedEnd && parsedEnd.getTime() < Date.now()) {
      return false;
    }
    return true;
  }

  /**
   * Retrieves enrolled courses for current student with their course XP, rank,
   * and completion metrics.
   */
  async getMyCoursesLeaderboard(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const rawCourses = Array.isArray(user.course) ? user.course : [];
    const dedupedEnrollments = new Map<string, any>();
    for (const entry of rawCourses) {
      const cid = entry?.courseId?.toString();
      if (cid) {
        dedupedEnrollments.set(cid, entry);
      }
    }
    const userLedgerMap = await this.getStudentFeeLedgerMap(user._id);
    const enrolledCourses = Array.from(dedupedEnrollments.values()).filter(
      (entry) => {
        const cid = entry?.courseId?.toString();
        return this.isEnrollmentAccessible(
          entry,
          user,
          cid ? this.getCourseLedgerEntry(userLedgerMap, cid) : undefined,
        );
      },
    );
    if (enrolledCourses.length === 0) {
      return { courses: [] };
    }

    const courseIds = enrolledCourses
      .map((entry: any) => entry.courseId)
      .filter(Boolean);

    const courses = await this.courseModel.find({
      _id: { $in: courseIds },
    });

    const coursesData = await Promise.all(
      courses.map(async (course) => {
        const courseIdStr = course._id.toString();
        const enrollment = this.findLastEnrollment(
          enrolledCourses,
          courseIdStr,
        );

        const { courseXp, completionPercent, completedClasses, totalClasses } =
          this.computeCourseXp(enrollment);

        // Find all eligible learners enrolled in this course to calculate learner count & rank
        const enrolledStudents = await this.userModel
          .find({
            ...this.getEligibleStudentFilter(),
            'course.courseId': courseIdStr,
          })
          .select(
            'name username avatar course createdAt accessStatus feeAccessDenied feeBlocked accessBlocked canAccess gamification.level gamification.rank account_Status.isVerified',
          )
          .lean();

        const studentLedgers = await this.getCourseLedgerEntriesForUsers(
          enrolledStudents.map((s: any) => s._id),
          courseIdStr,
        );

        // Compute rankings for each student with active access in this course
        const rankedStudents = enrolledStudents
          .map((student: any) => {
            const studentEnrollment = this.findLastEnrollment(
              student.course || [],
              courseIdStr,
            );
            const ledgerEntry = studentLedgers.get(String(student._id));
            if (
              !this.isEnrollmentAccessible(
                studentEnrollment,
                student,
                ledgerEntry,
              )
            ) {
              return null;
            }
            const stats = this.computeCourseXp(studentEnrollment);
            return {
              userId: student._id.toString(),
              courseXp: stats.courseXp,
              completionPercent: stats.completionPercent,
              completedClasses: stats.completedClasses,
              createdAt: student.createdAt || new Date(0),
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
          .sort((a, b) => {
            if (b.courseXp !== a.courseXp) return b.courseXp - a.courseXp;
            if (b.completionPercent !== a.completionPercent)
              return b.completionPercent - a.completionPercent;
            if (b.completedClasses !== a.completedClasses)
              return b.completedClasses - a.completedClasses;
            const dateDiff =
              new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            if (dateDiff !== 0) return dateDiff;
            return a.userId.localeCompare(b.userId);
          });

        const myIndex = rankedStudents.findIndex((s) => s.userId === userId);
        const myRank = myIndex !== -1 ? myIndex + 1 : rankedStudents.length + 1;

        let coverImage = course.coverImage || course.image || '';
        if (coverImage) {
          coverImage =
            await this.signedUrlService.generateSignedImageUrl(coverImage);
        }

        return {
          courseId: courseIdStr,
          courseName: course.name,
          coverImage,
          type: course.type,
          learnerCount: rankedStudents.length,
          currentStudent: {
            rank: myRank,
            courseXp,
            completionPercent,
            completedClasses,
            totalClasses,
          },
        };
      }),
    );

    return { courses: coursesData };
  }

  /**
   * Course-specific leaderboard. Strictly verifies that current user is enrolled.
   */
  async getCourseLeaderboard(
    courseId: string,
    query: GetLeaderboardDto,
    currentUserId: string,
  ) {
    if (!Types.ObjectId.isValid(courseId)) {
      throw new NotFoundException('Course not found');
    }
    const course = await this.courseModel.findById(courseId);
    if (!course) {
      throw new NotFoundException('Course not found');
    }

    const currentUser = await this.userModel.findById(currentUserId);
    if (!currentUser) {
      throw new NotFoundException('User not found');
    }

    const currentUserEnrollment = this.findLastEnrollment(
      currentUser.course || [],
      courseId,
    );
    const currentUserLedgerMap = await this.getStudentFeeLedgerMap(
      currentUser._id,
    );
    if (
      !this.isEnrollmentAccessible(
        currentUserEnrollment,
        currentUser,
        this.getCourseLedgerEntry(currentUserLedgerMap, courseId),
      )
    ) {
      throw new ForbiddenException(
        'You are not enrolled in this course and cannot view its leaderboard.',
      );
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));

    // Fetch all eligible learners enrolled in this course
    const filter: Record<string, any> = {
      ...this.getEligibleStudentFilter(),
      'course.courseId': courseId,
    };

    if (query.q && query.q.trim()) {
      const clean = escapeRegex(query.q.trim());
      const regex = new RegExp(clean, 'i');
      filter.$or = [{ name: regex }, { username: regex }];
    }

    if (query.level) {
      filter['gamification.level'] = Number(query.level);
    }

    const enrolledStudents = await this.userModel
      .find(filter)
      .select(
        'name username avatar course createdAt accessStatus feeAccessDenied feeBlocked accessBlocked canAccess gamification.level gamification.rank gamification.activityDates account_Status.isVerified profileVisibility publicProfilePublished',
      )
      .limit(1000)
      .lean();

    const studentLedgers = await this.getCourseLedgerEntriesForUsers(
      enrolledStudents.map((s: any) => s._id),
      courseId,
    );

    // Map and score each enrolled student with active access for this course
    const computedList = enrolledStudents
      .map((student: any) => {
        const enrollment = this.findLastEnrollment(
          student.course || [],
          courseId,
        );
        const ledgerEntry = studentLedgers.get(String(student._id));
        if (!this.isEnrollmentAccessible(enrollment, student, ledgerEntry)) {
          return null;
        }
        const stats = this.computeCourseXp(enrollment);
        const streak = calculateStreak(
          student.gamification?.activityDates || [],
        );

        return {
          id: student._id.toString(),
          name: student.name || 'Anonymous Learner',
          username: student.username || '',
          avatar: student.avatar || '',
          courseXp: stats.courseXp,
          level: student.gamification?.level || 1,
          rankTitle: student.gamification?.rank || 'Beginner',
          completionPercent: stats.completionPercent,
          completedClasses: stats.completedClasses,
          totalClasses: stats.totalClasses,
          streak,
          isVerified: Boolean(student.account_Status?.isVerified),
          createdAt: student.createdAt || new Date(0),
          isYou: student._id.toString() === currentUserId,
          isPublicProfileAvailable:
            student.profileVisibility !== 'PRIVATE' &&
            student.publicProfilePublished !== false,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    // Deterministic sort: courseXp DESC, completionPercent DESC, completedClasses DESC, createdAt ASC, id ASC
    computedList.sort((a, b) => {
      if (b.courseXp !== a.courseXp) return b.courseXp - a.courseXp;
      if (b.completionPercent !== a.completionPercent)
        return b.completionPercent - a.completionPercent;
      if (b.completedClasses !== a.completedClasses)
        return b.completedClasses - a.completedClasses;
      const dateDiff =
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (dateDiff !== 0) return dateDiff;
      return a.id.localeCompare(b.id);
    });

    const totalLearners = computedList.length;
    const skip = (page - 1) * limit;
    const paginatedSlice = computedList.slice(skip, skip + limit);

    // Sign avatars for paginated slice
    const learners: CourseLeaderboardStudentDto[] = await Promise.all(
      paginatedSlice.map(async (student, idx) => {
        let avatar = student.avatar;
        if (avatar) {
          avatar = await this.signedUrlService.generateSignedImageUrl(avatar);
        }
        return {
          id: student.id,
          rank: skip + idx + 1,
          name: student.name,
          username: student.username,
          avatar,
          courseXp: student.courseXp,
          level: student.level,
          rankTitle: student.rankTitle,
          completionPercent: student.completionPercent,
          completedClasses: student.completedClasses,
          totalClasses: student.totalClasses,
          streak: student.streak,
          isVerified: student.isVerified,
          isYou: student.isYou,
          isPublicProfileAvailable: student.isPublicProfileAvailable,
        };
      }),
    );

    // Top 3 Podium for this course
    const podiumSlice = computedList.slice(0, 3);
    const topPodium: CourseLeaderboardStudentDto[] = await Promise.all(
      podiumSlice.map(async (student, idx) => {
        let avatar = student.avatar;
        if (avatar) {
          avatar = await this.signedUrlService.generateSignedImageUrl(avatar);
        }
        return {
          id: student.id,
          rank: idx + 1,
          name: student.name,
          username: student.username,
          avatar,
          courseXp: student.courseXp,
          level: student.level,
          rankTitle: student.rankTitle,
          completionPercent: student.completionPercent,
          completedClasses: student.completedClasses,
          totalClasses: student.totalClasses,
          streak: student.streak,
          isVerified: student.isVerified,
          isYou: student.isYou,
          isPublicProfileAvailable: student.isPublicProfileAvailable,
        };
      }),
    );

    // Current student course stats
    const myIndex = computedList.findIndex((s) => s.id === currentUserId);
    const currentStudent =
      myIndex !== -1
        ? {
          rank: myIndex + 1,
          courseXp: computedList[myIndex].courseXp,
          level: computedList[myIndex].level,
          rankTitle: computedList[myIndex].rankTitle,
          completionPercent: computedList[myIndex].completionPercent,
          completedClasses: computedList[myIndex].completedClasses,
          totalClasses: computedList[myIndex].totalClasses,
          streak: computedList[myIndex].streak,
        }
        : null;

    let coverImage = course.coverImage || course.image || '';
    if (coverImage) {
      coverImage =
        await this.signedUrlService.generateSignedImageUrl(coverImage);
    }

    return {
      course: {
        id: course._id.toString(),
        name: course.name,
        coverImage,
        type: course.type,
      },
      topPodium,
      learners,
      totalLearners,
      page,
      totalPages: Math.ceil(totalLearners / limit) || 1,
      currentStudent,
    };
  }
}
