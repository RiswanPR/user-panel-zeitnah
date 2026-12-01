import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  Header,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import { Throttle } from '@nestjs/throttler';
import { getTrustedClientIp } from '../../config/proxy.config';
import { getAllowedOrigins } from '../../config/cors.config';

import { CoursesService } from './courses.service';
import { GetCoursesDto } from './dto/get-courses.dto';
import { UpdateClassProgressDto } from './dto/update-class-progress.dto';
import { CreateCourseEnquiryDto } from './dto/create-course-enquiry.dto';
import {
  HeartbeatDto,
  StartStreamDto,
  StopStreamDto,
} from './dto/stream-lifecycle.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { isPlatformAdmin } from '../../common/utils/role-normalization.util';

@Controller('courses')
export class CoursesController {
  constructor(private readonly coursesService: CoursesService) { }

  // =====================
  // GLOBAL SEARCH
  // =====================

  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Get('global-search')
  globalSearch(@Query('q') query: string) {
    if (!query) return { results: [] };
    return this.coursesService.globalSearch(query);
  }

  // =====================
  // ALL COURSES
  // =====================

  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  getAllCourses(
    @Query()
    query: GetCoursesDto,
    @Req()
    req?: any,
  ) {
    return this.coursesService.getAllCourses(query, req?.user?.userId);
  }

  // =====================
  // MY COURSES
  // =====================

  @UseGuards(JwtAuthGuard)
  @Get('my')
  getMyCourses(
    @Req()
    req: any,
  ) {
    return this.coursesService.getMyCourses(req.user.userId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('my-learning')
  getMyLearningOverview(
    @Req()
    req: any,
  ) {
    return this.coursesService.getMyLearningOverview(req.user.userId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('my-points')
  getMyPointsOverview(
    @Req()
    req: any,
  ) {
    return this.coursesService.getMyPointsOverview(req.user.userId);
  }

  // =====================
  // COURSE CHAPTERS
  // =====================

  @UseGuards(JwtAuthGuard)
  @Get(':courseId/chapters')
  getCourseChapters(
    @Param('courseId')
    courseId: string,

    @Req()
    req: any,
  ) {
    return this.coursesService.getCourseChapters(courseId, req.user.userId);
  }

  // =====================
  // CHAPTER CLASSES
  // =====================

  @UseGuards(JwtAuthGuard)
  @Get(':courseId/chapters/:chapterCode/classes')
  getChapterClasses(
    @Param('courseId')
    courseId: string,

    @Param('chapterCode')
    chapterCode: string,

    @Req()
    req: any,
  ) {
    return this.coursesService.getChapterClasses(
      courseId,
      chapterCode,
      req.user.userId,
    );
  }

  // =====================
  // CLASS VIEWER
  // =====================

  @UseGuards(JwtAuthGuard)
  @Get('class/:classId')
  getClassView(
    @Param('classId')
    classId: string,

    @Req()
    req: any,
  ) {
    return this.coursesService.getClassView(classId, req.user.userId);
  }

  // =====================
  // CHAPTER RESOLVER / VIEWER
  // =====================

  @UseGuards(JwtAuthGuard)
  @Get('chapter/:chapterId')
  getChapterById(
    @Param('chapterId')
    chapterId: string,

    @Req()
    req: any,
  ) {
    return this.coursesService.getChapterById(chapterId, req.user.userId);
  }

  // =====================
  // UPDATE PROGRESS
  // =====================

  @UseGuards(JwtAuthGuard)
  @Post('class/:classId/progress')
  updateClassProgress(
    @Param('classId')
    classId: string,

    @Body()
    body: UpdateClassProgressDto,

    @Req()
    req: any,
  ) {
    const userId = req?.user?.userId || req?.user?.id;
    if (!userId) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.coursesService.updateClassProgress(classId, userId, body);
  }

  // =====================
  // SECURE VIDEO PLAYBACK
  // =====================

  private isAllowedApiHost(hostHeader: string): boolean {
    const trimmed = hostHeader.trim().toLowerCase();
    if (!/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(trimmed)) {
      return false;
    }
    const hostname = trimmed.split(':')[0];
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === 'zeitnah.com' ||
      hostname === 'zeitnahacademy.com' ||
      hostname.endsWith('.zeitnah.com') ||
      hostname.endsWith('.zeitnahacademy.com') ||
      (process.env.NODE_ENV === 'test' && hostname.endsWith('.zeitnah.test'))
    ) {
      return true;
    }

    const candidates = [
      ...getAllowedOrigins(),
      process.env.API_PUBLIC_URL || '',
      process.env.BACKEND_PUBLIC_URL || '',
      process.env.API_URL || '',
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        const parsed = new URL(candidate);
        if (
          parsed.host.toLowerCase() === trimmed ||
          parsed.hostname.toLowerCase() === hostname
        ) {
          return true;
        }
      } catch {
        // Ignore invalid env URL entries
      }
    }
    return false;
  }

  private extractRequestApiBaseUrl(req: any): string | undefined {
    const host =
      (typeof req?.get === 'function' ? req.get('host') : undefined) ||
      req?.headers?.host;
    if (!host || typeof host !== 'string' || !this.isAllowedApiHost(host)) {
      return undefined;
    }
    const forwardedProto = req?.headers?.['x-forwarded-proto'];
    const rawProto =
      typeof forwardedProto === 'string' && forwardedProto.trim()
        ? forwardedProto.split(',')[0].trim().toLowerCase()
        : String(req?.protocol || 'https').toLowerCase();
    const protocol = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    return `${protocol}://${host.trim()}/api`;
  }

  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  @Get('video/:classId')
  getSecureVideoPlayback(
    @Param('classId')
    classId: string,

    @Req()
    req: any,
  ) {
    return this.coursesService.getSecureVideoPlayback(
      classId,
      req.user.userId,
      this.extractRequestApiBaseUrl(req),
    );
  }

  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(OptionalJwtAuthGuard)
  @Get('video/:classId/playlist.m3u8')
  @Header('Content-Type', 'application/vnd.apple.mpegurl')
  @Header('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async getSecurePlaylist(
    @Param('classId') classId: string,
    @Req() req: any,
    @Query('pt') playlistTicket?: string,
    @Query('key') childKey?: string,
  ) {
    let userId: string | undefined = req?.user?.userId || req?.user?.id;
    if (!userId && playlistTicket) {
      const verified = this.coursesService.verifyPlaylistTicket(
        playlistTicket,
        classId,
      );
      if (verified) {
        userId = verified.userId;
      }
    }
    if (!userId) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.coursesService.getSecurePlaylist(
      classId,
      userId,
      childKey,
      playlistTicket,
      this.extractRequestApiBaseUrl(req),
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('video/:classId/convert-to-hls')
  async convertVideoToHls(@Param('classId') classId: string, @Req() req: any) {
    if (!isPlatformAdmin(req.user)) {
      throw new ForbiddenException('Admin access required');
    }
    return this.coursesService.convertVideoToHls(classId);
  }

  // =====================
  // START STREAM
  // =====================

  @UseGuards(JwtAuthGuard)
  @Post('start-stream')
  startStream(@Body() body: StartStreamDto, @Req() req: any) {
    const userId = req?.user?.userId || req?.user?.id;
    if (!userId) {
      throw new UnauthorizedException('Authentication required');
    }
    const ipAddress = getTrustedClientIp(req);
    const userAgent = req.headers['user-agent'] || 'unknown';
    const deviceId = body?.deviceId || req.user?.deviceId;

    return this.coursesService.startStream(
      userId,
      body.classId,
      deviceId,
      body.browserFingerprint,
      ipAddress,
      userAgent,
    );
  }

  // =====================
  // HEARTBEAT
  // =====================

  @UseGuards(JwtAuthGuard)
  @Post('heartbeat')
  heartbeat(
    @Body()
    body: HeartbeatDto,

    @Req()
    req: any,
  ) {
    const userId = req?.user?.userId || req?.user?.id;
    if (!userId) {
      throw new UnauthorizedException('Authentication required');
    }
    const deviceId = body?.deviceId || req.user?.deviceId;
    return this.coursesService.heartbeat(userId, deviceId, body?.classId);
  }

  // =====================
  // STOP STREAM
  // (OptionalJwtAuthGuard — navigator.sendBeacon cannot send Authorization headers,
  //  so caller must either carry a valid auth cookie/token OR present a signed stopToken
  //  issued by startStream for the same deviceId/classId.)
  // =====================

  @UseGuards(OptionalJwtAuthGuard)
  @Post('stop-stream')
  stopStream(@Body() body: StopStreamDto, @Req() req: any) {
    let userId: string | undefined = req?.user?.userId || req?.user?.id;

    if (!userId && body?.stopToken) {
      const verified = this.coursesService.verifyStopStreamToken(
        body.stopToken,
        body.deviceId,
        body.classId,
      );
      if (verified) {
        userId = verified.userId;
      }
    }

    if (!userId) {
      throw new UnauthorizedException(
        'Valid session or stream stop token required',
      );
    }

    return this.coursesService.stopStream(userId, body.deviceId, body.classId);
  }

  // =====================
  // COURSE ENQUIRY
  // =====================

  @UseGuards(OptionalJwtAuthGuard)
  @Post('enquiry')
  createCourseEnquiry(@Body() body: CreateCourseEnquiryDto, @Req() req: any) {
    const userId = req.user?.userId || req.user?._id;
    return this.coursesService.createCourseEnquiry(body, userId);
  }

  // =====================
  // COURSE DETAILS
  // =====================

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  getCourseById(
    @Param('id')
    id: string,

    @Req()
    req: any,
  ) {
    return this.coursesService.getCourseById(id, req.user.userId);
  }
}
