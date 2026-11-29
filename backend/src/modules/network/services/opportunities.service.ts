import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Organization,
  OrganizationDocument,
} from '../schemas/organization.schema';
import {
  OrganizationMembership,
  OrganizationMembershipDocument,
} from '../schemas/organization-membership.schema';
import {
  Opportunity,
  OpportunityDocument,
} from '../schemas/opportunity.schema';
import {
  QueryOpportunitiesDto,
  QueryOrganizationsDto,
} from '../dto/opportunity.dto';
import { escapeRegex } from '../../../common/utils/regex.util';
import { isPlatformAdmin } from '../../../common/utils/role-normalization.util';

@Injectable()
export class OpportunitiesService {
  constructor(
    @InjectModel(Organization.name)
    private orgModel: Model<OrganizationDocument>,
    @InjectModel(OrganizationMembership.name)
    private orgMemberModel: Model<OrganizationMembershipDocument>,
    @InjectModel(Opportunity.name)
    private oppModel: Model<OpportunityDocument>,
  ) {}

  private toObjectId(id: string | Types.ObjectId): Types.ObjectId {
    if (id instanceof Types.ObjectId) return id;
    if (typeof id === 'string' && Types.ObjectId.isValid(id)) {
      return new Types.ObjectId(id);
    }
    throw new BadRequestException('Invalid ID format');
  }

  /**
   * Query organizations
   */
  async getOrganizations(query: QueryOrganizationsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(Math.max(1, Number(query.limit) || 20), 100);
    const skip = (page - 1) * limit;

    const filter: any = { visibility: 'PUBLIC' };

    if (query.type) filter.type = query.type;
    if (query.industry) filter.industry = query.industry;
    if (query.location) filter.location = query.location;

    if (query.q && query.q.trim()) {
      const regex = new RegExp(escapeRegex(query.q.trim()), 'i');
      filter.$or = [
        { name: regex },
        { industry: regex },
        { location: regex },
        { description: regex },
      ];
    }

    const total = await this.orgModel.countDocuments(filter);
    const orgs = await this.orgModel
      .find(filter)
      .sort({ verificationStatus: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    // Attach active member counts
    const orgIds = orgs.map((o) => o._id);
    const memberCounts = await this.orgMemberModel.aggregate([
      { $match: { organizationId: { $in: orgIds }, status: 'ACTIVE' } },
      { $group: { _id: '$organizationId', count: { $sum: 1 } } },
    ]);

    const countMap = new Map<string, number>(
      memberCounts.map((mc) => [String(mc._id), mc.count]),
    );

    const enrichedOrgs = orgs.map((o) => ({
      ...o,
      memberCount: countMap.get(String(o._id)) || 1,
    }));

    return {
      organizations: enrichedOrgs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private async isAuthorizedOrgViewer(
    org: any,
    viewerUserId?: string,
    viewerUser?: any,
    allowedRoles?: string[],
  ): Promise<boolean> {
    if (isPlatformAdmin(viewerUser)) {
      return true;
    }
    if (!viewerUserId || !Types.ObjectId.isValid(viewerUserId)) {
      return false;
    }
    if (org?.createdBy && String(org.createdBy) === String(viewerUserId)) {
      return true;
    }
    const query: any = {
      organizationId: org._id || org,
      userId: new Types.ObjectId(viewerUserId),
      status: 'ACTIVE',
    };
    if (allowedRoles?.length) {
      query.role = { $in: allowedRoles };
    }
    const membership = await this.orgMemberModel.findOne(query);
    return Boolean(membership);
  }

  /**
   * Get single organization details by slug
   */
  async getOrganizationBySlug(
    slug: string,
    viewerUserId?: string,
    viewerUser?: any,
  ) {
    const org: any = await this.orgModel
      .findOne({ slug: slug.toLowerCase().trim() })
      .lean();
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    const isApproved =
      org.status === 'APPROVED' ||
      org.verificationStatus === 'VERIFIED' ||
      (org.status === undefined &&
        org.verificationStatus !== 'PENDING' &&
        org.verificationStatus !== 'REVOKED');
    const isPrivate = org.visibility === 'PRIVATE';
    const isAuthorizedViewer = await this.isAuthorizedOrgViewer(
      org,
      viewerUserId,
      viewerUser,
    );

    if ((!isApproved || isPrivate) && !isAuthorizedViewer) {
      throw new ForbiddenException(
        'This organization is private or not publicly available',
      );
    }

    const [memberCount, opportunities] = await Promise.all([
      this.orgMemberModel.countDocuments({
        organizationId: org._id,
        status: 'ACTIVE',
      }),
      this.oppModel
        .find({
          organizationId: org._id,
          status: 'PUBLISHED',
          visibility: { $ne: 'PRIVATE' },
        })
        .sort({ publishedAt: -1 })
        .lean(),
    ]);

    return {
      ...org,
      memberCount,
      opportunities,
    };
  }

  /**
   * Query opportunities
   */
  async getOpportunities(query: QueryOpportunitiesDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(Math.max(1, Number(query.limit) || 20), 100);
    const skip = (page - 1) * limit;

    const filter: any = { status: 'PUBLISHED', visibility: { $ne: 'PRIVATE' } };

    if (query.type) filter.type = query.type;
    if (query.workMode) filter.workMode = query.workMode;
    if (query.experienceLevel) filter.experienceLevel = query.experienceLevel;
    if (query.skill) filter.skills = query.skill;

    if (query.q && query.q.trim()) {
      const regex = new RegExp(escapeRegex(query.q.trim()), 'i');
      filter.$or = [
        { title: regex },
        { description: regex },
        { skills: regex },
        { location: regex },
      ];
    }

    const total = await this.oppModel.countDocuments(filter);
    const opportunities = await this.oppModel
      .find(filter)
      .populate(
        'organizationId',
        'name slug logo verificationStatus industry location website',
      )
      .sort({ publishedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    return {
      opportunities,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Get single opportunity detail
   */
  async getOpportunityById(
    id: string,
    viewerUserId?: string,
    viewerUser?: any,
  ) {
    const oppObjId = this.toObjectId(id);
    const opp: any = await this.oppModel
      .findById(oppObjId)
      .populate(
        'organizationId',
        'name slug logo description verificationStatus industry location website status visibility createdBy',
      )
      .lean();

    if (!opp) {
      throw new NotFoundException('Opportunity not found');
    }

    const isPubliclyVisible =
      (opp.status === 'PUBLISHED' || opp.status === undefined) &&
      opp.visibility !== 'PRIVATE';

    if (!isPubliclyVisible) {
      const isCreator =
        viewerUserId &&
        opp.createdBy &&
        String(opp.createdBy) === String(viewerUserId);
      const orgRef = opp.organizationId || {};
      const isAuthorizedOrgStaff =
        isCreator ||
        (orgRef._id
          ? await this.isAuthorizedOrgViewer(
              orgRef,
              viewerUserId,
              viewerUser,
              ['OWNER', 'ADMIN', 'RECRUITER'],
            )
          : isPlatformAdmin(viewerUser));

      if (!isAuthorizedOrgStaff) {
        throw new ForbiddenException(
          'This opportunity is not publicly available',
        );
      }
    }

    return opp;
  }
}
