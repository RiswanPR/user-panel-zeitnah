import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common';
import { Types } from 'mongoose';
import { BlockUserDto, CreateReportDto } from './moderation/dto/moderation.dto';
import { ReportTargetType } from './moderation/schemas/report.schema';
import {
  GetRecommendedTalentQueryDto,
  RecordJobFeedbackDto,
  RespondToInviteDto,
  SendOpportunityInviteDto,
} from './matching/dto/matching.dto';
import { SendConnectionBodyDto } from './network/dto/network.dto';
import { GetConnectionsQueryDto } from './network/dto/connection-actions.dto';
import { ReactToStoryDto } from './community/dto/story.dto';
import { QueryErrorReportsDto } from './error-reports/dto/error-report.dto';
import { MatchingService } from './matching/matching.service';
import { ErrorReportsController } from './error-reports/error-reports.controller';
import { TroubleshootController } from './troubleshoot/troubleshoot.controller';
import { AnnouncementsController } from './announcements/announcements.controller';
import { AnnouncementsService } from './announcements/announcements.service';

describe('Post-57a17bb Security Hardening Regression Suite', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  describe('DTO ValidationPipe enforcement', () => {
    it('rejects non-whitelisted fields and malformed inputs across converted DTOs', async () => {
      const validId = new Types.ObjectId().toHexString();

      await expect(
        pipe.transform(
          { targetUserId: 'not-an-object-id' },
          { type: 'body', metatype: BlockUserDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { targetUserId: validId, extra: true },
          { type: 'body', metatype: BlockUserDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { targetType: 'UNKNOWN', targetId: validId, reason: 'spam' },
          { type: 'body', metatype: CreateReportDto },
        ),
      ).rejects.toThrow(BadRequestException);

      const okReport = await pipe.transform(
        { targetType: ReportTargetType.POST, targetId: validId, reason: 'spam' },
        { type: 'body', metatype: CreateReportDto },
      );
      expect(okReport.targetType).toBe(ReportTargetType.POST);

      await expect(
        pipe.transform(
          { candidateUserId: 'bad-id' },
          { type: 'body', metatype: SendOpportunityInviteDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { response: 'maybe' },
          { type: 'body', metatype: RespondToInviteDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { feedback: 'SPAM' },
          { type: 'body', metatype: RecordJobFeedbackDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { saved: 'yes' },
          { type: 'query', metatype: GetRecommendedTalentQueryDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { recipientId: 'bad-id' },
          { type: 'body', metatype: SendConnectionBodyDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { limit: '999' },
          { type: 'query', metatype: GetConnectionsQueryDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { type: '' },
          { type: 'body', metatype: ReactToStoryDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { status: 'invalid-status' },
          { type: 'query', metatype: QueryErrorReportsDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('MatchingService ObjectId validation', () => {
    it('throws BadRequestException instead of BSONError for invalid ObjectIds', async () => {
      const oppModel = { findById: jest.fn() } as any;
      const inviteModel = { findOne: jest.fn(), find: jest.fn() } as any;
      const matchModel = { findOne: jest.fn() } as any;
      const service = new MatchingService(
        matchModel,
        inviteModel,
        oppModel,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.triggerJobMatching('invalid-job-id', new Types.ObjectId().toHexString()),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.sendOpportunityInvite(
          new Types.ObjectId().toHexString(),
          new Types.ObjectId().toHexString(),
          'bad-candidate-id',
          'hi',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.respondToInvite(
          new Types.ObjectId().toHexString(),
          'bad-invite-id',
          'interested',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.markInviteViewed(
          new Types.ObjectId().toHexString(),
          'bad-invite-id',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.recordJobFeedback('bad-user-id', new Types.ObjectId().toHexString(), 'INTERESTED'),
      ).rejects.toThrow(BadRequestException);

      expect(oppModel.findById).not.toHaveBeenCalled();
    });
  });

  describe('Role check normalization', () => {
    it('grants superuser and primaryRole ADMIN access to ErrorReportsController & TroubleshootController', () => {
      const mockErrorService = {
        findAll: jest.fn().mockResolvedValue({ data: [], total: 0 }),
        update: jest.fn().mockResolvedValue({ success: true }),
      } as any;
      const errorCtrl = new ErrorReportsController(mockErrorService);

      expect(() =>
        errorCtrl.findAll({ user: { role: 'student' } } as any, {}),
      ).toThrow(ForbiddenException);
      expect(() =>
        errorCtrl.findAll({ user: { role: 'superuser' } } as any, {}),
      ).not.toThrow();
      expect(() =>
        errorCtrl.update(
          { user: { primaryRole: 'ADMIN', role: 'user' } } as any,
          'err-1',
          {},
        ),
      ).not.toThrow();

      const mockTroubleService = {
        findReports: jest.fn().mockResolvedValue({ data: [] }),
      } as any;
      const troubleCtrl = new TroubleshootController(mockTroubleService);

      expect(() =>
        troubleCtrl.findReports({ user: { role: 'student' } } as any),
      ).toThrow(ForbiddenException);
      expect(() =>
        troubleCtrl.findReports({ user: { role: 'superuser' } } as any),
      ).not.toThrow();
    });

    it('resolves primaryRole ADMIN/EDUCATOR in AnnouncementsController & AnnouncementsService', async () => {
      const uid = new Types.ObjectId().toHexString();
      const mockAnnouncementsService = {
        getActivePlatformAnnouncements: jest.fn().mockResolvedValue([]),
      } as any;
      const annCtrl = new AnnouncementsController(mockAnnouncementsService);

      await annCtrl.getPlatformAnnouncements({
        user: { userId: uid, role: 'user', primaryRole: 'EDUCATOR' },
      });
      expect(
        mockAnnouncementsService.getActivePlatformAnnouncements,
      ).toHaveBeenCalledWith(uid, 'EDUCATOR');

      await annCtrl.getPlatformAnnouncements({
        user: { userId: uid, role: 'superuser' },
      });
      expect(
        mockAnnouncementsService.getActivePlatformAnnouncements,
      ).toHaveBeenCalledWith(uid, 'admin');

      const teacherAnn = {
        _id: new Types.ObjectId(),
        title: 'Faculty Notice',
        audience: 'TEACHERS',
        status: 'PUBLISHED',
      };
      const makeChain = (rows: any[]) => ({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(rows),
        }),
      });
      const annService = new AnnouncementsService(
        { find: jest.fn().mockReturnValue(makeChain([teacherAnn])) } as any,
        {
          findById: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ _id: uid, course: [] }),
          }),
        } as any,
      );
      const educatorVisible = await annService.getActivePlatformAnnouncements(
        uid,
        'EDUCATOR',
      );
      expect(educatorVisible).toHaveLength(1);
    });
  });
});
