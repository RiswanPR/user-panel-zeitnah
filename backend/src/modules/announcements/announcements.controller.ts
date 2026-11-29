import { Controller, Get, Post, Param, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  isPlatformAdmin,
  normalizeCanonicalPrimaryRole,
} from '../../common/utils/role-normalization.util';
import { AnnouncementsService } from './announcements.service';

@ApiTags('Platform Announcements')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly announcementsService: AnnouncementsService) { }

  private getUserId(req: any): string {
    return req.user?.userId || req.user?._id || req.user?.id || req.user?.sub;
  }

  private getUserRole(req: any): string {
    if (isPlatformAdmin(req.user)) {
      return 'admin';
    }
    return (
      normalizeCanonicalPrimaryRole(req.user?.primaryRole) ||
      normalizeCanonicalPrimaryRole(req.user?.role) ||
      req.user?.role ||
      'student'
    );
  }

  @Get('platform')
  @ApiOperation({ summary: 'Get active platform announcements for user' })
  async getPlatformAnnouncements(@Req() req) {
    return this.announcementsService.getActivePlatformAnnouncements(
      this.getUserId(req),
      this.getUserRole(req),
    );
  }

  @Get()
  @ApiOperation({ summary: 'Get active platform announcements' })
  async getActiveAnnouncements(@Req() req) {
    return this.announcementsService.getActivePlatformAnnouncements(
      this.getUserId(req),
      this.getUserRole(req),
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get announcement by ID' })
  async getAnnouncementById(@Req() req, @Param('id') id: string) {
    return this.announcementsService.getAnnouncementById(
      id,
      this.getUserId(req),
      this.getUserRole(req),
    );
  }

  @Post('platform/:id/dismiss')
  @ApiOperation({ summary: 'Dismiss a platform announcement' })
  async dismissPlatformAnnouncement(@Req() req, @Param('id') id: string) {
    return this.announcementsService.dismissAnnouncement(
      id,
      this.getUserId(req),
    );
  }

  @Post(':id/dismiss')
  @ApiOperation({ summary: 'Dismiss announcement' })
  async dismissAnnouncement(@Req() req, @Param('id') id: string) {
    return this.announcementsService.dismissAnnouncement(
      id,
      this.getUserId(req),
    );
  }

  @Post('platform/:id/acknowledge')
  @ApiOperation({ summary: 'Acknowledge a platform announcement' })
  async acknowledgePlatformAnnouncement(@Req() req, @Param('id') id: string) {
    return this.announcementsService.acknowledgeAnnouncement(
      id,
      this.getUserId(req),
    );
  }

  @Post(':id/acknowledge')
  @ApiOperation({ summary: 'Acknowledge announcement' })
  async acknowledgeAnnouncement(@Req() req, @Param('id') id: string) {
    return this.announcementsService.acknowledgeAnnouncement(
      id,
      this.getUserId(req),
    );
  }
}
