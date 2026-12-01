import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { escapeRegex } from '../../common/utils/regex.util';
import {
  isPlatformAdmin,
  normalizeCanonicalPrimaryRole,
} from '../../common/utils/role-normalization.util';
import {
  assertOptionalSafeHttpUrl,
  assertSafeMediaOrHttpUrl,
} from '../../common/utils/url-validation.util';
import {
  IMAGE_MIME_TYPES,
  validateUploadedFile,
} from '../../common/utils/file-validation.util';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Organization,
  OrganizationDocument,
  OrganizationType,
  OrganizationVerificationStatus,
  OrganizationVisibility,
  BusinessStatus,
} from './schemas/organization.schema';
import {
  OrganizationMembership,
  OrganizationMembershipDocument,
  OrganizationRole,
  MembershipStatus,
} from './schemas/organization-membership.schema';
import {
  OrganizationFollow,
  OrganizationFollowDocument,
} from './schemas/organization-follow.schema';
import { User, UserDocument } from '../auth/schemas/user.schema';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { v4 as uuidv4 } from 'uuid';
import { UploadService } from '../../common/aws/upload.service';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import {
  Opportunity,
  OpportunityDocument,
  OpportunityStatus,
} from '../opportunities/schemas/opportunity.schema';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateOrganizationDto,
  UpdateOrganizationDto,
  QueryOrganizationsDto,
  AdminBusinessQueryDto,
} from './dto/organization.dto';

export {
  CreateOrganizationDto,
  UpdateOrganizationDto,
  QueryOrganizationsDto,
  AdminBusinessQueryDto,
};

@Injectable()
export class OrganizationsService {
  constructor(
    @InjectModel(Organization.name)
    private readonly orgModel: Model<OrganizationDocument>,
    @InjectModel(OrganizationMembership.name)
    private readonly membershipModel: Model<OrganizationMembershipDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @Optional()
    @InjectModel(Opportunity.name)
    private readonly oppModel?: Model<OpportunityDocument>,
    @Optional()
    @InjectModel(OrganizationFollow.name)
    private readonly followModel?: Model<OrganizationFollowDocument>,
    @Optional()
    private readonly auditLogsService?: AuditLogsService,
    @Optional()
    private readonly uploadService?: UploadService,
    @Optional()
    private readonly signedUrlService?: SignedUrlService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  private async signOrgLogo(logo?: string | null): Promise<string | undefined> {
    if (!logo) return logo ?? undefined;
    if (!this.signedUrlService) return logo;
    const trimmed = logo.trim();
    if (!trimmed) return undefined;
    if (!trimmed.includes('.amazonaws.com') && /^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
    const cleanUrl = trimmed.split('?')[0];
    try {
      return await this.signedUrlService.generateSignedImageUrl(
        cleanUrl,
        86400 * 7,
      );
    } catch {
      return trimmed;
    }
  }

  private async signOrganizationDoc<T extends Record<string, any>>(
    org: T,
  ): Promise<T> {
    if (!org?.logo) return org;
    return {
      ...org,
      logo: await this.signOrgLogo(org.logo),
    };
  }

  /**
   * Create an organization / business.
   * STRICT AUTHORIZATION: Only 'RECRUITER' and 'FOUNDER' profile roles (or admin) can create businesses.
   */
  async createOrganization(userId: string, dto: CreateOrganizationDto) {
    const userObjId = new Types.ObjectId(userId);

    // Verify profile role permissions
    if (this.userModel?.findById) {
      const user = await this.userModel.findById(userId);
      if (user) {
        const normalizedRole = normalizeCanonicalPrimaryRole(user.primaryRole);
        const isRecruiterOrFounder = normalizedRole === 'RECRUITER';
        const isAdmin = isPlatformAdmin(user);

        if (!isRecruiterOrFounder && !isAdmin) {
          throw new ForbiddenException(
            'Only Recruiters and Founders are permitted to create a business profile',
          );
        }
      }
    }

    const cleanName = dto.name.trim();
    if (!cleanName) {
      throw new BadRequestException('Business name is required');
    }

    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    const existing = await this.orgModel.findOne({ slug });
    if (existing) {
      throw new ConflictException(
        `Business slug '${slug}' is already registered`,
      );
    }

    const requestedStatus =
      dto.status === BusinessStatus.DRAFT
        ? BusinessStatus.DRAFT
        : BusinessStatus.PENDING;

    const initialVerification =
      requestedStatus === BusinessStatus.DRAFT
        ? OrganizationVerificationStatus.UNVERIFIED
        : OrganizationVerificationStatus.PENDING;

    const cleanWebsite = assertOptionalSafeHttpUrl(dto.website, 'Website URL', 500);
    const cleanLinkedin = assertOptionalSafeHttpUrl(
      dto.linkedin,
      'LinkedIn URL',
      500,
    );
    const cleanLogo = assertSafeMediaOrHttpUrl(dto.logo, 'Logo URL', 2048);
    const cleanSocialLinks: Record<string, string> = {};
    if (dto.socialLinks && typeof dto.socialLinks === 'object') {
      for (const [key, val] of Object.entries(dto.socialLinks)) {
        if (typeof val === 'string' && val.trim()) {
          cleanSocialLinks[key] = assertOptionalSafeHttpUrl(
            val,
            `Social link '${key}'`,
            500,
          );
        }
      }
    }

    const org = await this.orgModel.create({
      name: cleanName,
      slug,
      type: dto.type || OrganizationType.COMPANY,
      description: dto.description?.trim() || '',
      logo: cleanLogo,
      website: cleanWebsite,
      industry: dto.industry?.trim() || 'Construction & Infrastructure',
      infrastructureSpecializations: dto.infrastructureSpecializations || [],
      businessEmail: dto.businessEmail?.trim() || '',
      businessPhone: dto.businessPhone?.trim() || '',
      country: dto.country?.trim() || '',
      state: dto.state?.trim() || '',
      city: dto.city?.trim() || '',
      officeLocation: dto.officeLocation?.trim() || '',
      location:
        dto.location?.trim() ||
        [dto.city, dto.state, dto.country].filter(Boolean).join(', ') ||
        '',
      companySize: dto.companySize?.trim() || '',
      foundedYear: dto.foundedYear ? Number(dto.foundedYear) : null,
      linkedin: cleanLinkedin,
      socialLinks: cleanSocialLinks,
      status: requestedStatus,
      verificationStatus: initialVerification,
      visibility: OrganizationVisibility.PUBLIC,
      createdBy: userObjId,
    });

    // Creator is OWNER
    await this.membershipModel.create({
      organizationId: org._id,
      userId: userObjId,
      role: OrganizationRole.OWNER,
      status: MembershipStatus.ACTIVE,
      joinedAt: new Date(),
    });

    // Audit Log
    if (this.auditLogsService) {
      await this.auditLogsService.record({
        actor: userObjId,
        action: 'BUSINESS_CREATED',
        entityType: 'Organization',
        entityId: String(org._id),
        message: `Business '${org.name}' created with status '${requestedStatus}'`,
        metadata: {
          name: org.name,
          slug: org.slug,
          status: requestedStatus,
        },
      });
    }

    return org;
  }

  /**
   * Validate image buffer size, non-emptiness, and magic binary signatures.
   * Protects against spoofed file extensions and oversized payloads.
   */
  validateImageBuffer(buffer: Buffer, mimetype: string): void {
    if (!buffer || buffer.length === 0) {
      throw new BadRequestException('Empty image file provided');
    }

    // Maximum 5 MB limit
    const MAX_SIZE = 5 * 1024 * 1024;
    if (buffer.length > MAX_SIZE) {
      throw new BadRequestException('Image file exceeds maximum limit of 5 MB');
    }

    if (mimetype === 'image/png') {
      const isPng =
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47;
      if (!isPng) {
        throw new BadRequestException('File is not a valid PNG image');
      }
    } else if (mimetype === 'image/jpeg') {
      const isJpg =
        buffer.length >= 3 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff;
      if (!isJpg) {
        throw new BadRequestException('File is not a valid JPG/JPEG image');
      }
    } else if (mimetype === 'image/webp') {
      const isWebp =
        buffer.length >= 12 &&
        buffer[0] === 0x52 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x46 && // 'RIFF'
        buffer[8] === 0x57 &&
        buffer[9] === 0x45 &&
        buffer[10] === 0x42 &&
        buffer[11] === 0x50; // 'WEBP'
      if (!isWebp) {
        throw new BadRequestException('File is not a valid WebP image');
      }
    } else {
      throw new BadRequestException(
        'Unsupported image format. Allowed formats: PNG, JPG, WebP',
      );
    }
  }

  /**
   * Uploads a business logo to storage (S3) with strict authorization & binary verification.
   */
  async uploadLogo(userId: string, file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No logo file provided');
    }

    // Verify role permissions: Recruiters, Founders, and Admins only
    if (this.userModel?.findById) {
      const user = await this.userModel.findById(userId);
      if (user) {
        const normalizedRole = normalizeCanonicalPrimaryRole(user.primaryRole);
        const isRecruiterOrFounder = normalizedRole === 'RECRUITER';
        const isAdmin = isPlatformAdmin(user);

        if (!isRecruiterOrFounder && !isAdmin) {
          throw new ForbiddenException(
            'Only Recruiters and Founders are permitted to upload business logos',
          );
        }
      }
    }

    const validated = validateUploadedFile(file, {
      allowedMimeTypes: IMAGE_MIME_TYPES,
      maxBytes: 5 * 1024 * 1024,
      label: 'Business logo',
    });

    const key = `organizations/logos/${userId}-${uuidv4()}.${validated.safeExtension}`;

    if (this.uploadService) {
      await this.uploadService.uploadFile(key, file.buffer, validated.mimeType);
    }

    let url = key;
    if (this.signedUrlService) {
      url = await this.signedUrlService.generateSignedImageUrl(key);
    } else if (this.uploadService?.['s3Service']?.bucketName) {
      const bucket = this.uploadService['s3Service'].bucketName;
      const region = this.uploadService['s3Service'].region || 'us-east-1';
      url = `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
    }

    return {
      success: true,
      url: url || key,
      key,
      message: 'Logo uploaded successfully',
    };
  }

  /**
   * List/Search verified/approved organizations for public discovery
   */
  async getOrganizations(query: QueryOrganizationsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(query.limit) || 12));
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {
      visibility: OrganizationVisibility.PUBLIC,
      // Public only sees APPROVED businesses (or legacy unmigrated ones not revoked)
      status: { $in: [BusinessStatus.APPROVED, null, undefined] },
      verificationStatus: { $ne: OrganizationVerificationStatus.REVOKED },
    };

    if (query.type) {
      filter.type = query.type;
    }
    if (query.industry && query.industry.trim()) {
      filter.industry = new RegExp(escapeRegex(query.industry.trim()), 'i');
    }
    if (query.specialization && query.specialization.trim()) {
      filter.infrastructureSpecializations = new RegExp(
        escapeRegex(query.specialization.trim()),
        'i',
      );
    }
    if (query.location && query.location.trim()) {
      filter.location = new RegExp(escapeRegex(query.location.trim()), 'i');
    }
    if (query.q && query.q.trim()) {
      const clean = escapeRegex(query.q.trim());
      const regex = new RegExp(clean, 'i');
      filter.$or = [
        { name: regex },
        { description: regex },
        { industry: regex },
        { infrastructureSpecializations: regex },
        { location: regex },
      ];
    }

    const [total, docs] = await Promise.all([
      this.orgModel.countDocuments(filter),
      this.orgModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    // Enhance with member counts and active job counts
    const orgIds = docs.map((d) => d._id);

    let memberCounts: any[] = [];
    if (this.membershipModel?.aggregate) {
      memberCounts = await this.membershipModel.aggregate([
        {
          $match: {
            organizationId: { $in: orgIds },
            status: MembershipStatus.ACTIVE,
          },
        },
        { $group: { _id: '$organizationId', count: { $sum: 1 } } },
      ]);
    }

    const countMap = new Map<string, number>();
    for (const mc of memberCounts) {
      countMap.set(String(mc._id), mc.count);
    }

    const jobCountMap = new Map<string, number>();
    if (this.oppModel?.aggregate) {
      const jobCounts = await this.oppModel.aggregate([
        {
          $match: {
            organizationId: { $in: orgIds },
            status: OpportunityStatus.PUBLISHED,
          },
        },
        { $group: { _id: '$organizationId', count: { $sum: 1 } } },
      ]);
      for (const jc of jobCounts) {
        jobCountMap.set(String(jc._id), jc.count);
      }
    }

    const data = await Promise.all(
      docs.map(async (org) => {
        const signedOrg = await this.signOrganizationDoc(org);
        return {
          ...signedOrg,
          isVerified:
            org.status === BusinessStatus.APPROVED ||
            org.verificationStatus === OrganizationVerificationStatus.VERIFIED,
          memberCount: countMap.get(String(org._id)) || 1,
          activeJobCount: jobCountMap.get(String(org._id)) || 0,
        };
      }),
    );

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page < Math.ceil(total / limit),
    };
  }

  private async isViewerAuthorizedForOrg(
    org: any,
    viewerUserId?: string,
  ): Promise<boolean> {
    if (!viewerUserId || !Types.ObjectId.isValid(viewerUserId)) {
      return false;
    }
    if (String(org.createdBy) === String(viewerUserId)) {
      return true;
    }
    const mem = await this.membershipModel.findOne({
      organizationId: org._id,
      userId: new Types.ObjectId(viewerUserId),
      status: MembershipStatus.ACTIVE,
    });
    return Boolean(mem);
  }

  private async assertOrgReadableByViewer(
    org: any,
    viewerUserId?: string,
  ): Promise<boolean> {
    const isApproved =
      org.status === BusinessStatus.APPROVED ||
      org.verificationStatus === OrganizationVerificationStatus.VERIFIED ||
      org.status === undefined;
    const isPrivate = org.visibility === OrganizationVisibility.PRIVATE;
    const isAuthorizedViewer = await this.isViewerAuthorizedForOrg(
      org,
      viewerUserId,
    );

    if ((!isApproved || isPrivate) && !isAuthorizedViewer) {
      throw new ForbiddenException(
        'This organization is private or not publicly available',
      );
    }
    return isAuthorizedViewer;
  }

  /**
   * Get single organization details by slug
   */
  async getOrganizationBySlug(slug: string, viewerUserId?: string) {
    const cleanSlug = slug.toLowerCase().trim();
    let org = await this.orgModel.findOne({ slug: cleanSlug }).lean();

    if (!org && Types.ObjectId.isValid(slug)) {
      org = await this.orgModel.findById(slug).lean();
    }

    if (!org) {
      throw new NotFoundException(`Organization '${slug}' not found`);
    }

    const isAuthorizedViewer = await this.assertOrgReadableByViewer(
      org,
      viewerUserId,
    );

    const memberCount = await this.membershipModel.countDocuments({
      organizationId: org._id,
      status: MembershipStatus.ACTIVE,
    });

    const followersCount = this.followModel
      ? await this.followModel.countDocuments({
          organizationId: org._id,
        })
      : 0;

    let isFollowing = false;
    let notificationsEnabled = false;
    if (
      viewerUserId &&
      Types.ObjectId.isValid(viewerUserId) &&
      this.followModel
    ) {
      const follow = await this.followModel
        .findOne({
          organizationId: org._id,
          userId: new Types.ObjectId(viewerUserId),
        })
        .lean();
      if (follow) {
        isFollowing = true;
        notificationsEnabled = Boolean(follow.notificationsEnabled);
      }
    }

    let activeJobCount = 0;
    if (this.oppModel?.countDocuments) {
      activeJobCount = await this.oppModel.countDocuments({
        organizationId: org._id,
        status: OpportunityStatus.PUBLISHED,
      });
    }

    const signedOrg = await this.signOrganizationDoc(org);
    return {
      ...signedOrg,
      isVerified:
        org.status === BusinessStatus.APPROVED ||
        org.verificationStatus === OrganizationVerificationStatus.VERIFIED,
      isAuthorizedViewer,
      memberCount,
      followersCount,
      isFollowing,
      notificationsEnabled,
      activeJobCount,
    };
  }

  /**
   * Get single organization details by ID
   */
  async getOrganizationById(id: string, viewerUserId?: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid organization ID');
    }
    const org = await this.orgModel.findById(id).lean();
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    await this.assertOrgReadableByViewer(org, viewerUserId);

    const memberCount = await this.membershipModel.countDocuments({
      organizationId: org._id,
      status: MembershipStatus.ACTIVE,
    });

    const followersCount = this.followModel
      ? await this.followModel.countDocuments({
          organizationId: org._id,
        })
      : 0;

    let activeJobCount = 0;
    if (this.oppModel?.countDocuments) {
      activeJobCount = await this.oppModel.countDocuments({
        organizationId: org._id,
        status: OpportunityStatus.PUBLISHED,
      });
    }

    const signedOrg = await this.signOrganizationDoc(org);
    return {
      ...signedOrg,
      isVerified:
        org.status === BusinessStatus.APPROVED ||
        org.verificationStatus === OrganizationVerificationStatus.VERIFIED,
      memberCount,
      followersCount,
      activeJobCount,
    };
  }

  /**
   * Get all businesses owned/managed by the current user (Recruiter / Founder)
   */
  async getMyOrganizations(userId: string) {
    const userObjId = new Types.ObjectId(userId);

    const memberships = await this.membershipModel
      .find({
        userId: userObjId,
        status: MembershipStatus.ACTIVE,
        role: {
          $in: [
            OrganizationRole.OWNER,
            OrganizationRole.ADMIN,
            OrganizationRole.RECRUITER,
          ],
        },
      })
      .lean();

    const orgIds = memberships.map((m) => m.organizationId);

    const orgs = await this.orgModel
      .find({
        $or: [{ _id: { $in: orgIds } }, { createdBy: userObjId }],
      })
      .sort({ createdAt: -1 })
      .lean();

    // Attach membership role and job metrics to each
    const roleMap = new Map<string, string>();
    for (const m of memberships) {
      roleMap.set(String(m.organizationId), m.role);
    }

    const result = await Promise.all(
      orgs.map(async (org) => {
        let activeJobs = 0;
        let draftJobs = 0;
        let closedJobs = 0;

        if (this.oppModel?.countDocuments) {
          [activeJobs, draftJobs, closedJobs] = await Promise.all([
            this.oppModel.countDocuments({
              organizationId: org._id,
              status: OpportunityStatus.PUBLISHED,
            }),
            this.oppModel.countDocuments({
              organizationId: org._id,
              status: OpportunityStatus.DRAFT,
            }),
            this.oppModel.countDocuments({
              organizationId: org._id,
              status: OpportunityStatus.CLOSED,
            }),
          ]);
        }

        const signedOrg = await this.signOrganizationDoc(org);
        return {
          ...signedOrg,
          userRole:
            roleMap.get(String(org._id)) ||
            (String(org.createdBy) === userId
              ? OrganizationRole.OWNER
              : 'MEMBER'),
          isVerified: org.status === BusinessStatus.APPROVED,
          activeJobCount: activeJobs,
          draftJobCount: draftJobs,
          closedJobCount: closedJobs,
          totalJobCount: activeJobs + draftJobs + closedJobs,
        };
      }),
    );

    return result;
  }

  /**
   * Update organization details (Authorized: OWNER or ADMIN)
   */
  async updateOrganization(
    userId: string,
    orgId: string,
    dto: UpdateOrganizationDto,
  ) {
    await this.assertMemberRole(userId, orgId, [
      OrganizationRole.OWNER,
      OrganizationRole.ADMIN,
    ]);

    const org = await this.orgModel.findById(orgId);
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    if (dto.name !== undefined) org.name = dto.name.trim();
    if (dto.type !== undefined) org.type = dto.type;
    if (dto.description !== undefined) org.description = dto.description.trim();
    if (dto.logo !== undefined) {
      const nextLogo = assertSafeMediaOrHttpUrl(dto.logo, 'Logo URL', 2048);
      const oldLogo = org.logo;
      org.logo = nextLogo;
      if (
        oldLogo &&
        oldLogo !== nextLogo &&
        this.uploadService &&
        typeof oldLogo === 'string' &&
        oldLogo.includes('organizations/logos/')
      ) {
        const keyMatch = oldLogo.match(
          /(organizations\/logos\/[a-zA-Z0-9_-]+\.[a-z]+)/,
        );
        const fileKeyToDelete = keyMatch
          ? keyMatch[1]
          : oldLogo.startsWith('organizations/logos/')
            ? oldLogo
            : null;
        if (fileKeyToDelete) {
          await Promise.resolve(
            this.uploadService.deleteFile(fileKeyToDelete),
          ).catch(() => {});
        }
      }
    }
    if (dto.website !== undefined) {
      org.website = assertOptionalSafeHttpUrl(dto.website, 'Website URL', 500);
    }
    if (dto.industry !== undefined) org.industry = dto.industry.trim();
    if (dto.infrastructureSpecializations !== undefined)
      org.infrastructureSpecializations = dto.infrastructureSpecializations;
    if (dto.businessEmail !== undefined)
      org.businessEmail = dto.businessEmail.trim();
    if (dto.businessPhone !== undefined)
      org.businessPhone = dto.businessPhone.trim();
    if (dto.country !== undefined) org.country = dto.country.trim();
    if (dto.state !== undefined) org.state = dto.state.trim();
    if (dto.city !== undefined) org.city = dto.city.trim();
    if (dto.officeLocation !== undefined)
      org.officeLocation = dto.officeLocation.trim();
    if (dto.location !== undefined) org.location = dto.location.trim();
    if (dto.companySize !== undefined) org.companySize = dto.companySize.trim();
    if (dto.foundedYear !== undefined)
      org.foundedYear = dto.foundedYear ? Number(dto.foundedYear) : null;
    if (dto.linkedin !== undefined) {
      org.linkedin = assertOptionalSafeHttpUrl(
        dto.linkedin,
        'LinkedIn URL',
        500,
      );
    }
    if (dto.socialLinks !== undefined) {
      const cleanSocialLinks: Record<string, string> = {};
      if (dto.socialLinks && typeof dto.socialLinks === 'object') {
        for (const [key, val] of Object.entries(dto.socialLinks)) {
          if (typeof val === 'string' && val.trim()) {
            cleanSocialLinks[key] = assertOptionalSafeHttpUrl(
              val,
              `Social link '${key}'`,
              500,
            );
          }
        }
      }
      org.socialLinks = cleanSocialLinks;
    }
    if (dto.visibility !== undefined) org.visibility = dto.visibility;

    await org.save();

    if (this.auditLogsService) {
      await this.auditLogsService.record({
        actor: new Types.ObjectId(userId),
        action: 'BUSINESS_UPDATED',
        entityType: 'Organization',
        entityId: String(org._id),
        message: `Business '${org.name}' updated by user ${userId}`,
        metadata: { orgId: String(org._id), name: org.name },
      });
    }

    return org;
  }

  /**
   * Resubmit a rejected or draft organization for Admin review
   */
  async resubmitOrganization(userId: string, orgId: string) {
    await this.assertMemberRole(userId, orgId, [
      OrganizationRole.OWNER,
      OrganizationRole.ADMIN,
    ]);

    const org = await this.orgModel.findById(orgId);
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    if (
      org.status !== BusinessStatus.REJECTED &&
      org.status !== BusinessStatus.DRAFT
    ) {
      throw new BadRequestException(
        `Business in '${org.status}' status cannot be resubmitted`,
      );
    }

    org.status = BusinessStatus.PENDING;
    org.verificationStatus = OrganizationVerificationStatus.PENDING;
    org.rejectionReason = '';
    org.reviewedBy = null;
    org.reviewedAt = null;

    await org.save();

    if (this.auditLogsService) {
      await this.auditLogsService.record({
        actor: new Types.ObjectId(userId),
        action: 'BUSINESS_RESUBMITTED',
        entityType: 'Organization',
        entityId: String(org._id),
        message: `Business '${org.name}' resubmitted for admin review`,
        metadata: { orgId: String(org._id), name: org.name },
      });
    }

    return org;
  }

  /**
   * ADMIN: List all businesses with status filter (Pending, Approved, Rejected, Suspended, All)
   */
  async getOrganizationsForAdmin(query: AdminBusinessQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};

    if (query.status && query.status.toUpperCase() !== 'ALL') {
      filter.status = query.status.toUpperCase();
    }

    if (query.q && query.q.trim()) {
      const clean = escapeRegex(query.q.trim());
      const regex = new RegExp(clean, 'i');
      filter.$or = [
        { name: regex },
        { slug: regex },
        { businessEmail: regex },
        { industry: regex },
      ];
    }

    const [total, docs] = await Promise.all([
      this.orgModel.countDocuments(filter),
      this.orgModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('createdBy', 'name email username avatar primaryRole')
        .populate('reviewedBy', 'name email')
        .lean(),
    ]);

    const signedDocs = await Promise.all(
      docs.map((org) => this.signOrganizationDoc(org)),
    );

    return {
      data: signedDocs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page < Math.ceil(total / limit),
    };
  }

  /**
   * ADMIN: Approve a business
   */
  async approveOrganization(adminUserId: string, orgId: string) {
    const org = await this.orgModel.findById(orgId);
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    org.status = BusinessStatus.APPROVED;
    org.verificationStatus = OrganizationVerificationStatus.VERIFIED;
    org.reviewedBy = new Types.ObjectId(adminUserId);
    org.reviewedAt = new Date();
    org.rejectionReason = '';
    org.suspensionReason = '';

    await org.save();

    if (this.auditLogsService) {
      await this.auditLogsService.record({
        actor: new Types.ObjectId(adminUserId),
        action: 'BUSINESS_APPROVED',
        entityType: 'Organization',
        entityId: String(org._id),
        message: `Business '${org.name}' was APPROVED by admin`,
        metadata: { orgId: String(org._id), name: org.name },
      });
    }

    return org;
  }

  /**
   * ADMIN: Reject a business with mandatory reason
   */
  async rejectOrganization(adminUserId: string, orgId: string, reason: string) {
    if (!reason || !reason.trim()) {
      throw new BadRequestException('A reason must be provided for rejection');
    }

    const org = await this.orgModel.findById(orgId);
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    org.status = BusinessStatus.REJECTED;
    org.verificationStatus = OrganizationVerificationStatus.REVOKED;
    org.rejectionReason = reason.trim();
    org.reviewedBy = new Types.ObjectId(adminUserId);
    org.reviewedAt = new Date();

    await org.save();

    if (this.auditLogsService) {
      await this.auditLogsService.record({
        actor: new Types.ObjectId(adminUserId),
        action: 'BUSINESS_REJECTED',
        entityType: 'Organization',
        entityId: String(org._id),
        message: `Business '${org.name}' was REJECTED: ${reason.trim()}`,
        metadata: {
          orgId: String(org._id),
          name: org.name,
          reason: reason.trim(),
        },
      });
    }

    return org;
  }

  /**
   * ADMIN: Suspend a business with mandatory reason
   */
  async suspendOrganization(
    adminUserId: string,
    orgId: string,
    reason: string,
  ) {
    if (!reason || !reason.trim()) {
      throw new BadRequestException('A reason must be provided for suspension');
    }

    const org = await this.orgModel.findById(orgId);
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    org.status = BusinessStatus.SUSPENDED;
    org.verificationStatus = OrganizationVerificationStatus.REVOKED;
    org.suspensionReason = reason.trim();
    org.reviewedBy = new Types.ObjectId(adminUserId);
    org.reviewedAt = new Date();

    await org.save();

    if (this.auditLogsService) {
      await this.auditLogsService.record({
        actor: new Types.ObjectId(adminUserId),
        action: 'BUSINESS_SUSPENDED',
        entityType: 'Organization',
        entityId: String(org._id),
        message: `Business '${org.name}' was SUSPENDED: ${reason.trim()}`,
        metadata: {
          orgId: String(org._id),
          name: org.name,
          reason: reason.trim(),
        },
      });
    }

    return org;
  }

  /**
   * List members of an organization with safe user projections.
   * Requires authenticated caller; only active org members, creator, or platform admins
   * receive internal userId, organizational role, and membership timestamps.
   */
  async getMembers(
    orgId: string,
    viewerUserId?: string,
    isAdminViewer = false,
  ) {
    if (!Types.ObjectId.isValid(orgId)) {
      throw new BadRequestException('Invalid organization ID');
    }
    if (!viewerUserId || !Types.ObjectId.isValid(viewerUserId)) {
      throw new ForbiddenException(
        'Authentication required to view organization members',
      );
    }

    const orgObjId = new Types.ObjectId(orgId);
    const org = await this.orgModel.findById(orgObjId).lean();
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    const isOrgAuthorizedViewer =
      isAdminViewer ||
      (await this.assertOrgReadableByViewer(org, viewerUserId));

    const memberships = await this.membershipModel
      .find({ organizationId: orgObjId, status: MembershipStatus.ACTIVE })
      .populate(
        'userId',
        'name username avatar headline currentRole primaryRole',
      )
      .lean();

    if (!isOrgAuthorizedViewer) {
      return memberships.map((m: any) => ({
        name: m.userId?.name || 'Member',
        username: m.userId?.username || '',
        avatar: m.userId?.avatar || '',
        headline: m.userId?.headline || '',
      }));
    }

    return memberships.map((m: any) => ({
      id: m._id,
      userId: m.userId?._id,
      name: m.userId?.name || 'Member',
      username: m.userId?.username || '',
      avatar: m.userId?.avatar || '',
      headline: m.userId?.headline || '',
      role: m.role,
      joinedAt: m.joinedAt,
    }));
  }

  /**
   * Add a member to the organization (Authorized: OWNER or ADMIN)
   */
  async addMember(
    currentUserId: string,
    orgId: string,
    targetUserId: string,
    role: OrganizationRole = OrganizationRole.MEMBER,
  ) {
    await this.assertMemberRole(currentUserId, orgId, [
      OrganizationRole.OWNER,
      OrganizationRole.ADMIN,
    ]);

    const orgObjId = new Types.ObjectId(orgId);
    const userObjId = new Types.ObjectId(targetUserId);

    const existing = await this.membershipModel.findOne({
      organizationId: orgObjId,
      userId: userObjId,
    });

    if (existing) {
      existing.role = role;
      existing.status = MembershipStatus.ACTIVE;
      await existing.save();
      return existing;
    }

    return this.membershipModel.create({
      organizationId: orgObjId,
      userId: userObjId,
      role,
      status: MembershipStatus.ACTIVE,
      joinedAt: new Date(),
    });
  }

  /**
   * Helper to verify user has one of the required roles
   */
  async assertMemberRole(
    userId: string,
    orgId: string,
    allowedRoles: OrganizationRole[],
  ) {
    const orgObjId = new Types.ObjectId(orgId);
    const userObjId = new Types.ObjectId(userId);

    const membership = await this.membershipModel.findOne({
      organizationId: orgObjId,
      userId: userObjId,
      status: MembershipStatus.ACTIVE,
    });

    if (!membership || !allowedRoles.includes(membership.role)) {
      throw new ForbiddenException(
        'You do not have the required permissions for this organization',
      );
    }

    return membership;
  }

  /**
   * Authoritative validation of company feed access (Phase 3 Company Feed).
   * Verifies organization existence, status, and membership/visibility permissions to prevent IDOR.
   */
  async validateCompanyFeedAccess(userId: string, orgId: string): Promise<any> {
    if (
      !orgId ||
      typeof orgId !== 'string' ||
      !Types.ObjectId.isValid(orgId.trim())
    ) {
      throw new BadRequestException('Invalid organization ID');
    }

    const cleanOrgId = orgId.trim();
    const org = await this.orgModel.findById(cleanOrgId).lean();
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    // Check organization operational status
    if (
      org.status === BusinessStatus.SUSPENDED ||
      org.status === BusinessStatus.REJECTED
    ) {
      throw new ForbiddenException('Organization is suspended or unavailable');
    }

    // Determine viewer membership / ownership status
    const isCreator = String(org.createdBy) === String(userId);
    let isMember = isCreator;

    if (!isMember && userId && Types.ObjectId.isValid(userId)) {
      const membership = await this.membershipModel.findOne({
        organizationId: org._id,
        userId: new Types.ObjectId(userId),
        status: MembershipStatus.ACTIVE,
      });
      if (membership) {
        isMember = true;
      }
    }

    // IDOR / Private Business Protection:
    // If organization is private, only active members or creator can view its feed
    if (org.visibility === OrganizationVisibility.PRIVATE && !isMember) {
      throw new ForbiddenException(
        'You do not have permission to access this organization feed',
      );
    }

    // If organization is in draft/pending status, only members/creators can access its feed
    const isApproved =
      org.status === BusinessStatus.APPROVED ||
      org.verificationStatus === OrganizationVerificationStatus.VERIFIED;
    if (!isApproved && !isMember) {
      throw new ForbiddenException(
        'You do not have permission to access this organization feed',
      );
    }

    return org;
  }

  /**
   * Authoritative validation of company publishing access (Phase 4 Business Create).
   * Verifies organization existence, active operational status, and creator ownership / active membership.
   */
  async validateCompanyPublishingAccess(
    userId: string,
    orgId: string,
  ): Promise<any> {
    if (
      !orgId ||
      typeof orgId !== 'string' ||
      !Types.ObjectId.isValid(orgId.trim())
    ) {
      throw new BadRequestException('Invalid organization ID');
    }

    const cleanOrgId = orgId.trim();
    const org = await this.orgModel.findById(cleanOrgId).lean();
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    // Check organization operational status: suspended, rejected, or deleted businesses are blocked
    if (
      org.status === BusinessStatus.SUSPENDED ||
      org.status === BusinessStatus.REJECTED ||
      (org as any).status === 'DELETED' ||
      (org as any).isDeleted === true
    ) {
      throw new ForbiddenException('Organization is suspended or unavailable');
    }

    // Check creator ownership
    const isCreator = String(org.createdBy) === String(userId);
    let isAuthorizedMember = isCreator;

    if (!isAuthorizedMember && userId && Types.ObjectId.isValid(userId)) {
      const membership = await this.membershipModel.findOne({
        organizationId: org._id,
        userId: new Types.ObjectId(userId),
        status: MembershipStatus.ACTIVE,
      });

      if (membership) {
        isAuthorizedMember = true;
      }
    }

    if (!isAuthorizedMember) {
      throw new ForbiddenException(
        'You do not have permission to publish content for this organization',
      );
    }

    return org;
  }

  /**
   * Helper: Resolve an organization by either ObjectId or Slug
   */
  async resolveOrganization(idOrSlug: string): Promise<any> {
    if (!idOrSlug || typeof idOrSlug !== 'string') {
      throw new BadRequestException('Invalid organization identifier');
    }
    const clean = idOrSlug.trim();
    let org = null;
    if (Types.ObjectId.isValid(clean)) {
      org = await this.orgModel.findById(clean).lean();
    }
    if (!org) {
      org = await this.orgModel.findOne({ slug: clean.toLowerCase() }).lean();
    }
    if (!org) {
      throw new NotFoundException('Organization not found');
    }
    return org;
  }

  /**
   * Follow an eligible public organization (Phase 3 Feature A)
   */
  async followOrganization(userId: string, idOrSlug: string) {
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const org = await this.resolveOrganization(idOrSlug);
    const orgId = org._id;

    // Check organization eligibility:
    // Only public, approved/verified, non-suspended, non-deleted organizations can be followed
    const isPublic = org.visibility === OrganizationVisibility.PUBLIC;
    const isSuspendedOrRejected =
      org.status === BusinessStatus.SUSPENDED ||
      org.status === BusinessStatus.REJECTED;
    const isDeleted = org.isDeleted === true;
    const isApproved =
      org.status === BusinessStatus.APPROVED ||
      org.verificationStatus === OrganizationVerificationStatus.VERIFIED;

    if (!isPublic || isSuspendedOrRejected || isDeleted || !isApproved) {
      throw new BadRequestException(
        'Organization is not eligible to be followed',
      );
    }

    // Prevent self-following (cannot follow an organization you created)
    if (String(org.createdBy) === String(userId)) {
      throw new BadRequestException('Cannot follow your own organization');
    }

    const userObjId = new Types.ObjectId(userId);
    const orgObjId = new Types.ObjectId(String(orgId));

    if (this.followModel) {
      await this.followModel.findOneAndUpdate(
        { userId: userObjId, organizationId: orgObjId },
        {
          $setOnInsert: {
            userId: userObjId,
            organizationId: orgObjId,
            notificationsEnabled: true,
          },
        },
        { upsert: true, new: true },
      );
    }

    const followersCount = this.followModel
      ? await this.followModel.countDocuments({ organizationId: orgObjId })
      : 0;

    return {
      success: true,
      isFollowing: true,
      notificationsEnabled: true,
      followersCount,
      organizationId: String(orgObjId),
    };
  }

  /**
   * Unfollow an organization (Phase 3 Feature A)
   */
  async unfollowOrganization(userId: string, idOrSlug: string) {
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const org = await this.resolveOrganization(idOrSlug);
    const orgObjId = new Types.ObjectId(String(org._id));
    const userObjId = new Types.ObjectId(userId);

    if (this.followModel) {
      await this.followModel.deleteOne({
        userId: userObjId,
        organizationId: orgObjId,
      });
    }

    const followersCount = this.followModel
      ? await this.followModel.countDocuments({ organizationId: orgObjId })
      : 0;

    return {
      success: true,
      isFollowing: false,
      notificationsEnabled: false,
      followersCount,
      organizationId: String(orgObjId),
    };
  }

  /**
   * Get follow status and follower count (Phase 3 Feature A)
   */
  async getFollowStatus(userId: string | undefined, idOrSlug: string) {
    const org = await this.resolveOrganization(idOrSlug);
    const orgObjId = new Types.ObjectId(String(org._id));

    let isFollowing = false;
    let notificationsEnabled = false;

    if (userId && Types.ObjectId.isValid(userId) && this.followModel) {
      const follow = await this.followModel
        .findOne({
          userId: new Types.ObjectId(userId),
          organizationId: orgObjId,
        })
        .lean();
      if (follow) {
        isFollowing = true;
        notificationsEnabled = Boolean(follow.notificationsEnabled);
      }
    }

    const followersCount = this.followModel
      ? await this.followModel.countDocuments({ organizationId: orgObjId })
      : 0;

    return {
      isFollowing,
      notificationsEnabled,
      followersCount,
      organizationId: String(orgObjId),
    };
  }

  /**
   * Update per-company notification preferences (Phase 3 Feature D)
   */
  async updateNotificationPreferences(
    userId: string,
    idOrSlug: string,
    notificationsEnabled: boolean,
  ) {
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const org = await this.resolveOrganization(idOrSlug);
    const orgObjId = new Types.ObjectId(String(org._id));
    const userObjId = new Types.ObjectId(userId);

    if (!this.followModel) {
      return { success: true, notificationsEnabled };
    }

    const follow = await this.followModel.findOne({
      userId: userObjId,
      organizationId: orgObjId,
    });

    if (!follow) {
      throw new BadRequestException(
        'You must follow this organization to configure its notification preferences',
      );
    }

    follow.notificationsEnabled = Boolean(notificationsEnabled);
    await follow.save();

    return {
      success: true,
      isFollowing: true,
      notificationsEnabled: follow.notificationsEnabled,
      organizationId: String(orgObjId),
    };
  }

  /**
   * Get all followed organizations for the current user (Phase 3 Feature D)
   */
  async getMyFollowedOrganizations(userId: string) {
    if (!userId || !Types.ObjectId.isValid(userId) || !this.followModel) {
      return [];
    }

    const follows = await this.followModel
      .find({ userId: new Types.ObjectId(userId) })
      .populate({
        path: 'organizationId',
        select:
          'name slug logo type industry description status visibility verificationStatus',
      })
      .sort({ createdAt: -1 })
      .lean();

    return follows
      .filter((f: any) => {
        const org = f.organizationId;
        return (
          org &&
          org.visibility === OrganizationVisibility.PUBLIC &&
          org.status !== BusinessStatus.SUSPENDED &&
          org.status !== BusinessStatus.REJECTED &&
          org.isDeleted !== true
        );
      })
      .map((f: any) => ({
        organization: f.organizationId,
        notificationsEnabled: Boolean(f.notificationsEnabled),
        followedAt: f.createdAt,
      }));
  }

  /**
   * Get array of followed organization ObjectIds for a user
   */
  async getFollowedOrganizationIds(userId: string): Promise<Types.ObjectId[]> {
    if (!userId || !Types.ObjectId.isValid(userId) || !this.followModel) {
      return [];
    }
    return this.followModel.distinct('organizationId', {
      userId: new Types.ObjectId(userId),
    });
  }

  /**
   * Notify opted-in followers when an organization publishes a new Community post (Phase 3 Feature D)
   * Optimized batch fan-out (Phase D.3.1)
   */
  async notifyFollowersOfNewPost(post: any, organization?: any) {
    if (!this.followModel || !this.notificationsService || !post) return;
    const orgId = post.organizationId;
    if (!orgId) return;

    try {
      const orgObjId = new Types.ObjectId(String(orgId));
      const followers = await this.followModel
        .find({
          organizationId: orgObjId,
          notificationsEnabled: true,
        })
        .lean();

      if (!followers || followers.length === 0) return;

      const org =
        organization || (await this.orgModel.findById(orgObjId).lean());
      if (!org) return;

      // Ensure organization is eligible
      if (
        org.visibility !== OrganizationVisibility.PUBLIC ||
        org.status === BusinessStatus.SUSPENDED ||
        org.status === BusinessStatus.REJECTED
      ) {
        return;
      }

      const orgName = org.name || 'Organization';
      const cleanContent = (post.content || '').trim();
      const contentPreview = cleanContent
        ? cleanContent.length > 70
          ? `${cleanContent.slice(0, 70)}...`
          : cleanContent
        : 'published a new post';

      const postIdStr = String(post._id || post.id || '');

      // 1. Author exclusion: Do not notify author if they are also following their company
      const eligibleFollowers = followers.filter(
        (follower) => String(follower.userId) !== String(post.authorId),
      );
      if (eligibleFollowers.length === 0) return;

      // 2. Batched preference resolution
      let optedInFollowers: typeof eligibleFollowers = [];

      if (
        typeof (this.notificationsService as any).getInAppOptedOutUserIds ===
        'function'
      ) {
        const followerUserIds = eligibleFollowers.map((f) => f.userId);
        const optedOutSet = await (
          this.notificationsService as any
        ).getInAppOptedOutUserIds(followerUserIds);
        optedInFollowers = eligibleFollowers.filter(
          (f) => !optedOutSet.has(String(f.userId)),
        );
      } else if (
        typeof this.notificationsService.getPreferences === 'function'
      ) {
        // Fallback for mocks/callers that only provide getPreferences
        const filtered: typeof eligibleFollowers = [];
        for (const follower of eligibleFollowers) {
          try {
            const prefs = await this.notificationsService.getPreferences(
              String(follower.userId),
            );
            if (prefs && prefs.inAppNotifications === false) {
              continue;
            }
            filtered.push(follower);
          } catch {
            filtered.push(follower);
          }
        }
        optedInFollowers = filtered;
      } else {
        optedInFollowers = eligibleFollowers;
      }

      if (optedInFollowers.length === 0) return;

      // 3. Prepare notifications preserving the exact contracts
      const notificationDtos = optedInFollowers.map((follower) => {
        const followerUserIdStr = String(follower.userId);
        const idempotencyKey = `company_post_${postIdStr}_${followerUserIdStr}`;

        return {
          recipientId: follower.userId,
          actorId: post.authorId,
          type: 'company_post',
          category: 'community',
          priority: 'NORMAL',
          title: `New post from ${orgName}`,
          message: `${orgName}: "${contentPreview}"`,
          actionUrl: `/community?organizationId=${String(org._id)}`,
          targetUrl: `/community?organizationId=${String(org._id)}`,
          idempotencyKey,
          metadata: {
            organizationId: String(org._id),
            organizationName: orgName,
            postId: postIdStr,
          },
        };
      });

      // 4. Chunked bulk insertion or fallback to single notification calls
      if (
        typeof (this.notificationsService as any).createNotificationsBatch ===
        'function'
      ) {
        const CHUNK_SIZE = 100;
        for (let i = 0; i < notificationDtos.length; i += CHUNK_SIZE) {
          const chunk = notificationDtos.slice(i, i + CHUNK_SIZE);
          try {
            await (this.notificationsService as any).createNotificationsBatch(
              chunk,
            );
          } catch {
            // Best effort per chunk
          }
        }
      } else if (
        typeof this.notificationsService.createNotification === 'function'
      ) {
        // Fallback for mocks/callers that only provide createNotification
        for (const dto of notificationDtos) {
          try {
            await this.notificationsService.createNotification(dto);
          } catch {
            // Best effort per notification
          }
        }
      }
    } catch {
      // Best-effort follower notification dispatch
    }
  }
}
