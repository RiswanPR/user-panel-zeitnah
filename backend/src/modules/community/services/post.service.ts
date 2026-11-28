import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { PostRepository } from '../repositories/mongo-post.repository';
import { CreatePostDto, UpdatePostDto, QuotePostDto } from '../dto/post.dto';
import { PostDocument } from '../schemas/post.schema';
import { CommunityGateway } from '../gateways/community.gateway';
import { NotificationsService } from '../../notifications/notifications.service';
import { SignedUrlService } from '../../../common/aws/signed-url.service';
import { CommunityS3Service } from './community-s3.service';
import { CommunityIdempotencyService } from './community-idempotency.service';
import { CommunityMediaJobService } from './community-media-job.service';
import { CommunityMusicService } from './community-music.service';
import { CommunityStickerService } from './community-sticker.service';
import { VALID_CURATED_STICKER_IDS } from './community-overlay-rasterizer';
import { PostType, PostAudience } from '../domain/post.model';
import { OrganizationsService } from '../../organizations/organizations.service';
import { ModerationService } from '../../moderation/moderation.service';
import { Types } from 'mongoose';

@Injectable()
export class PostService {
  // In-flight locks & short-window duplicate publish protection (Section 12)
  private readonly inFlightPostRequests = new Map<string, Promise<any>>();
  private readonly recentPostsCache = new Map<
    string,
    { post: any; timestamp: number }
  >();

  constructor(
    private readonly postRepository: PostRepository,
    private readonly communityGateway: CommunityGateway,
    private readonly notificationsService: NotificationsService,
    @Optional() private readonly signedUrlService?: SignedUrlService,
    @Optional() private readonly communityS3Service?: CommunityS3Service,
    @Optional()
    private readonly communityIdempotencyService?: CommunityIdempotencyService,
    @Optional() private readonly mediaJobService?: CommunityMediaJobService,
    @Optional() private readonly musicService?: CommunityMusicService,
    @Optional() private readonly stickerService?: CommunityStickerService,
    @Optional() private readonly organizationsService?: OrganizationsService,
    @Optional() private readonly moderationService?: ModerationService,
  ) {}

  private shouldSignS3Value(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      value.trim().length > 0 &&
      (value.includes('.amazonaws.com') || !value.startsWith('http'))
    );
  }

  private async signImageField(
    value: unknown,
    cache?: Map<string, Promise<string | undefined>>,
  ): Promise<string | undefined> {
    if (!this.signedUrlService || !this.shouldSignS3Value(value)) {
      return undefined;
    }
    // Strip stale ephemeral pre-signed query params before re-signing on read.
    const cleanUrl = value.trim().split('?')[0];
    if (cache?.has(cleanUrl)) {
      return cache.get(cleanUrl);
    }
    const signingPromise = this.signedUrlService
      .generateSignedImageUrl(cleanUrl, 86400 * 7)
      .catch(() => undefined);
    cache?.set(cleanUrl, signingPromise);
    return signingPromise;
  }

  private async resolveEntityAssets(
    entity: any,
    cache: Map<string, Promise<string | undefined>>,
  ): Promise<void> {
    if (!entity || typeof entity !== 'object') return;
    if (entity.organization?.logo) {
      const signedLogo = await this.signImageField(
        entity.organization.logo,
        cache,
      );
      if (signedLogo) entity.organization.logo = signedLogo;
    }
    if (entity.author?.avatar) {
      const signedAvatar = await this.signImageField(
        entity.author.avatar,
        cache,
      );
      if (signedAvatar) entity.author.avatar = signedAvatar;
    }
  }

  private async resolveMediaUrls(posts: any[]): Promise<any[]> {
    if (!this.signedUrlService || !Array.isArray(posts)) return posts;
    const imageCache = new Map<string, Promise<string | undefined>>();
    for (const post of posts) {
      if (!post) continue;
      await Promise.all([
        this.resolveEntityAssets(post, imageCache),
        this.resolveEntityAssets(post.quotedPost, imageCache),
        this.resolveEntityAssets(post.originalPost, imageCache),
      ]);
      const mediaList = [
        ...(Array.isArray(post.media) ? post.media : []),
        ...(Array.isArray(post.quotedPost?.media) ? post.quotedPost.media : []),
        ...(Array.isArray(post.originalPost?.media)
          ? post.originalPost.media
          : []),
      ];
      for (const m of mediaList) {
        const signedUrl = await this.signImageField(m?.url);
        if (signedUrl) {
          m.url = signedUrl;
        }
        if (this.shouldSignS3Value(m?.processedUrl)) {
          try {
            const cleanProcessed = m.processedUrl.split('?')[0];
            const signed = await this.signedUrlService.generateSignedVideoUrl(
              cleanProcessed,
              86400 * 7,
            );
            if (signed) {
              m.processedUrl = signed;
            }
          } catch {}
        }
        const signedPoster = await this.signImageField(m?.posterUrl);
        if (signedPoster) {
          m.posterUrl = signedPoster;
        }
      }
    }
    return posts;
  }

  /**
   * Extracts canonical S3 key or clean resource path for media ownership and retention verification.
   * Prevents path traversal and URL encoding bypasses.
   */
  private extractCanonicalKey(urlOrKey: string): string {
    if (!urlOrKey || typeof urlOrKey !== 'string') return '';
    let decoded = urlOrKey.trim().split('?')[0];
    try {
      let prev = '';
      let count = 0;
      while (decoded !== prev && count < 5) {
        prev = decoded;
        decoded = decodeURIComponent(decoded);
        count++;
      }
    } catch {
      return '';
    }
    if (
      decoded.includes('\0') ||
      decoded.includes('..') ||
      decoded.includes('\\')
    ) {
      return '';
    }
    const idx = decoded.indexOf('community/');
    if (idx !== -1) {
      return decoded.slice(idx);
    }
    try {
      const parsed = new URL(
        decoded.startsWith('http') ? decoded : `http://localhost/${decoded}`,
      );
      return parsed.pathname.replace(/^\/+/, '');
    } catch {
      return decoded.replace(/^\/+/, '');
    }
  }

  /**
   * Authoritative validation and normalization for post media (Sections 5, 6, 8, 13, 34, 38).
   * Strictly enforces that any video with a mediaId MUST be READY before publication.
   * Supports safe retention of media already attached to this exact post during updates.
   */
  private async validateAndNormalizeMedia(
    mediaList: any[],
    userId: string,
    isAdmin: boolean = false,
    existingMediaList?: any[],
  ): Promise<any[]> {
    if (!Array.isArray(mediaList) || mediaList.length === 0) return [];

    // Max 10 items (Section 8 & 13)
    if (mediaList.length > 10) {
      throw new BadRequestException('Maximum 10 media items allowed per post');
    }

    const seenUrls = new Set<string>();
    const seenKeys = new Set<string>();
    const normalized: any[] = [];

    for (const m of mediaList) {
      if (!m || typeof m !== 'object') {
        throw new BadRequestException('Invalid media item');
      }

      if (!m.url || typeof m.url !== 'string' || !m.url.trim()) {
        throw new BadRequestException('Media URL cannot be empty');
      }

      const rawUrl = m.url.trim();
      const lower = rawUrl.toLowerCase();
      if (
        lower.startsWith('javascript:') ||
        lower.startsWith('data:text/html') ||
        lower.startsWith('vbscript:')
      ) {
        throw new ForbiddenException('Invalid media protocol');
      }

      // Decode and check for dangerous path traversal patterns
      let decoded = rawUrl;
      try {
        let prev = '';
        let iterations = 0;
        while (decoded !== prev && iterations < 5) {
          prev = decoded;
          decoded = decodeURIComponent(decoded);
          iterations++;
        }
      } catch {
        throw new BadRequestException('Malformed media URL encoding');
      }

      if (
        decoded.includes('\0') ||
        rawUrl.includes('\0') ||
        decoded.includes('..') ||
        decoded.includes('\\') ||
        rawUrl.includes('..') ||
        rawUrl.includes('\\')
      ) {
        throw new ForbiddenException(
          'Invalid file key: path traversal detected',
        );
      }

      const canonicalKey = this.extractCanonicalKey(rawUrl);

      // Check if this media item matches an existing item already attached to this exact post
      let retainedItem: any = null;
      if (
        Array.isArray(existingMediaList) &&
        existingMediaList.length > 0 &&
        canonicalKey
      ) {
        retainedItem = existingMediaList.find((existing) => {
          if (!existing) return false;
          const existingUrl =
            typeof existing === 'string' ? existing : existing.url;
          if (!existingUrl) return false;
          return this.extractCanonicalKey(existingUrl) === canonicalKey;
        });
      }

      // Check media type
      const allowedTypes = ['image', 'video', 'document'];
      const mediaType = m.type || (retainedItem ? retainedItem.type : 'image');
      if (!allowedTypes.includes(mediaType)) {
        throw new BadRequestException(`Invalid media type: ${mediaType}`);
      }
      if (
        retainedItem &&
        retainedItem.type &&
        retainedItem.type !== mediaType
      ) {
        throw new BadRequestException(
          'Media type cannot be changed for existing media',
        );
      }

      let finalProcessedUrl = m.processedUrl;
      let finalPosterUrl = m.posterUrl;
      let finalDuration = m.duration;
      let finalWidth = m.width;
      let finalHeight = m.height;
      let finalSize = m.size;
      let finalMimeType = m.mimeType;
      let finalMediaId = m.mediaId;
      let resolvedAudioConfig = m.audioConfig;
      let resolvedEditorConfig = m.editorConfig;

      if (retainedItem) {
        // Retained media: strictly enforce authoritative stored metadata from the existing record.
        // Client-supplied metadata cannot overwrite authoritative server metadata.
        finalProcessedUrl = retainedItem.processedUrl;
        finalPosterUrl = retainedItem.posterUrl;
        finalDuration = retainedItem.duration;
        finalWidth = retainedItem.width;
        finalHeight = retainedItem.height;
        finalSize = retainedItem.size;
        finalMimeType = retainedItem.mimeType;
        finalMediaId = retainedItem.mediaId;
        resolvedAudioConfig = retainedItem.audioConfig;
        resolvedEditorConfig = retainedItem.editorConfig;
      } else {
        // Newly uploaded media: strictly enforce limits, ownership, and job status
        if (mediaType === 'image' && m.size && m.size > 8 * 1024 * 1024) {
          throw new BadRequestException('Photo must be 8 MB or smaller.');
        }
        if (mediaType === 'video' && m.size && m.size > 1024 * 1024 * 1024) {
          throw new BadRequestException('Video must be 1 GB or smaller.');
        }
        if (mediaType === 'video' && m.duration && m.duration > 90) {
          throw new BadRequestException('Video must be 90 seconds or shorter.');
        }

        // Authoritative Media Ownership Check (Section 5 & 6)
        if (this.communityS3Service) {
          this.communityS3Service.validateMediaOwnership(
            rawUrl,
            userId,
            isAdmin,
          );
          if (m.processedUrl && typeof m.processedUrl === 'string') {
            this.communityS3Service.validateMediaOwnership(
              m.processedUrl,
              userId,
              isAdmin,
            );
          }
          if (m.posterUrl && typeof m.posterUrl === 'string') {
            this.communityS3Service.validateMediaOwnership(
              m.posterUrl,
              userId,
              isAdmin,
            );
          }
        } else {
          // Fallback validation when communityS3Service is unprovided in isolated tests
          if (decoded.includes('community/uploads/')) {
            const expected = `community/uploads/${userId}/`;
            if (!isAdmin && !decoded.includes(expected)) {
              throw new ForbiddenException(
                'You cannot use media belonging to another user',
              );
            }
          }
        }

        // Video Job Readiness
        if (mediaType === 'video' && m.mediaId && this.mediaJobService) {
          const job = await this.mediaJobService.getJobByMediaId(m.mediaId);
          if (!job) {
            throw new BadRequestException({
              code: 'MEDIA_NOT_FOUND',
              message: 'Referenced media processing job not found.',
            });
          }
          if (!isAdmin && job.userId !== userId) {
            throw new ForbiddenException(
              'You cannot publish media belonging to another user',
            );
          }

          if (job.status === 'PROCESSING' || job.status === 'QUEUED') {
            throw new BadRequestException({
              code: 'MEDIA_NOT_READY',
              message:
                'Video is still being optimized. Please wait until processing is complete before publishing.',
            });
          }

          if (job.status === 'FAILED') {
            throw new BadRequestException({
              code: 'MEDIA_PROCESSING_FAILED',
              message:
                job.errorMessage ||
                'Video processing failed. Please retry processing or choose another video.',
            });
          }

          if (job.status === 'READY') {
            finalProcessedUrl = job.outputUrl || finalProcessedUrl;
            finalPosterUrl =
              job.posterUrl || job.customCoverUrl || finalPosterUrl;
            finalDuration = job.outputDuration || finalDuration;
            finalWidth = job.outputWidth || finalWidth;
            finalHeight = job.outputHeight || finalHeight;
            if (job.audioConfig && !resolvedAudioConfig) {
              resolvedAudioConfig = job.audioConfig;
            }
            if (job.editorConfig && !resolvedEditorConfig) {
              resolvedEditorConfig = job.editorConfig;
            }
          }
        }
      }

      // Authoritative Server-side Audio Config Validation (Section 24)
      if (resolvedAudioConfig && this.musicService) {
        resolvedAudioConfig =
          await this.musicService.validateAndResolveAudioConfig(
            resolvedAudioConfig,
          );
      }

      // Authoritative Server-side Editor Config Validation (Phase 3D)
      if (resolvedEditorConfig) {
        resolvedEditorConfig = this.validateAndNormalizeEditorConfig(
          resolvedEditorConfig,
          finalDuration,
        );
      }

      // Clean ephemeral query parameters (e.g. ?X-Amz-Signature=...) before storing in DB
      const cleanUrl = retainedItem?.url
        ? retainedItem.url.split('?')[0]
        : rawUrl.split('?')[0];

      if (
        seenUrls.has(cleanUrl) ||
        (canonicalKey && seenKeys.has(canonicalKey))
      ) {
        continue; // Deduplicate duplicate media items within the same post
      }
      seenUrls.add(cleanUrl);
      if (canonicalKey) {
        seenKeys.add(canonicalKey);
      }

      normalized.push({
        url: cleanUrl,
        type: mediaType,
        size: finalSize,
        mimeType: finalMimeType,
        duration: finalDuration,
        width: finalWidth,
        height: finalHeight,
        posterUrl: finalPosterUrl ? finalPosterUrl.split('?')[0] : undefined,
        thumbnailUrl: finalPosterUrl
          ? finalPosterUrl.split('?')[0]
          : retainedItem?.thumbnailUrl
            ? retainedItem.thumbnailUrl.split('?')[0]
            : m.thumbnailUrl
              ? m.thumbnailUrl.split('?')[0]
              : undefined,
        processedUrl: finalProcessedUrl
          ? finalProcessedUrl.split('?')[0]
          : undefined,
        mediaId: finalMediaId,
        audioConfig: resolvedAudioConfig,
        editorConfig: resolvedEditorConfig,
      });
    }

    return normalized;
  }

  public validateAndNormalizeEditorConfig(config: any, maxDuration = 90): any {
    if (!config || typeof config !== 'object') {
      throw new BadRequestException('Editor configuration must be an object');
    }
    if (!Array.isArray(config.layers)) {
      throw new BadRequestException('Editor layers must be an array');
    }
    if (config.layers.length > 10) {
      throw new BadRequestException(
        'Maximum 10 editor layers allowed per Reel',
      );
    }

    const normalizedLayers = config.layers.map((layer: any, idx: number) => {
      if (!layer || typeof layer !== 'object') {
        throw new BadRequestException(`Layer at index ${idx} is invalid`);
      }
      if (!layer.id || typeof layer.id !== 'string') {
        throw new BadRequestException(
          `Layer at index ${idx} must have a valid string id`,
        );
      }
      const type = String(layer.type || '').toUpperCase();
      if (!['TEXT', 'STICKER', 'CAPTION'].includes(type)) {
        throw new BadRequestException(`Invalid layer type: ${type}`);
      }

      const start = Number(layer.start);
      const end = Number(layer.end);
      if (isNaN(start) || start < 0) {
        throw new BadRequestException(
          `Layer ${layer.id} start time must be >= 0`,
        );
      }
      if (isNaN(end) || end <= start) {
        throw new BadRequestException(
          `Layer ${layer.id} end time must be greater than start time`,
        );
      }
      if (maxDuration && end > maxDuration + 0.5) {
        throw new BadRequestException(
          `Layer ${layer.id} timing (${end.toFixed(1)}s) exceeds video duration (${maxDuration.toFixed(1)}s)`,
        );
      }

      const x = Math.max(0, Math.min(Number(layer.x ?? 0.5), 1.0));
      const y = Math.max(0, Math.min(Number(layer.y ?? 0.5), 1.0));
      const scale = Math.max(0.2, Math.min(Number(layer.scale ?? 1.0), 3.0));
      const rotation = Math.max(
        -360,
        Math.min(Number(layer.rotation ?? 0), 360),
      );
      const opacity = Math.max(0, Math.min(Number(layer.opacity ?? 1.0), 1.0));

      if (type === 'STICKER') {
        if (!layer.stickerId || typeof layer.stickerId !== 'string') {
          throw new BadRequestException(
            `Sticker layer ${layer.id} requires a valid stickerId`,
          );
        }
        const isValid = this.stickerService
          ? this.stickerService.isValidStickerId(layer.stickerId)
          : !/[/\\]|\.\.|^https?:|^data:/i.test(layer.stickerId) &&
            (VALID_CURATED_STICKER_IDS as readonly string[]).includes(
              layer.stickerId,
            );

        if (!isValid) {
          throw new BadRequestException(
            `Sticker ${layer.stickerId} does not exist or is inactive`,
          );
        }
        return {
          id: layer.id,
          type: 'STICKER',
          stickerId: layer.stickerId,
          start,
          end,
          x,
          y,
          scale,
          rotation,
          opacity,
        };
      }

      // TEXT or CAPTION
      const content = String(layer.content || '')
        .replace(/<[^>]*>?/gm, '')
        .trim();
      if (!content) {
        throw new BadRequestException(
          `${type} layer ${layer.id} content cannot be empty`,
        );
      }
      if (content.length > 300) {
        throw new BadRequestException(
          `${type} layer ${layer.id} exceeds maximum 300 characters limit`,
        );
      }

      if (type === 'CAPTION') {
        const style = ['CLASSIC', 'BOLD', 'MINIMAL', 'HIGHLIGHT'].includes(
          String(layer.style).toUpperCase(),
        )
          ? String(layer.style).toUpperCase()
          : 'CLASSIC';
        return {
          id: layer.id,
          type: 'CAPTION',
          content,
          style,
          start,
          end,
          x,
          y,
          scale,
          opacity,
        };
      }

      // TEXT
      const fontFamily = ['Inter', 'System Sans', 'Serif', 'Mono'].includes(
        layer.fontFamily,
      )
        ? layer.fontFamily
        : 'Inter';
      const fontSize = Math.max(12, Math.min(Number(layer.fontSize) || 24, 72));
      const fontWeight = ['normal', 'bold', '800'].includes(layer.fontWeight)
        ? layer.fontWeight
        : 'bold';
      const textAlign = ['left', 'center', 'right'].includes(layer.textAlign)
        ? layer.textAlign
        : 'center';
      const color =
        typeof layer.color === 'string' && layer.color.startsWith('#')
          ? layer.color
          : '#FFFFFF';
      const backgroundColor =
        typeof layer.backgroundColor === 'string' &&
        layer.backgroundColor.startsWith('#')
          ? layer.backgroundColor
          : '#000000';
      const backgroundOpacity = Math.max(
        0,
        Math.min(Number(layer.backgroundOpacity ?? 0.6), 1.0),
      );
      const shadow = Boolean(layer.shadow);

      return {
        id: layer.id,
        type: 'TEXT',
        content,
        fontFamily,
        fontSize,
        fontWeight,
        textAlign,
        color,
        backgroundColor,
        backgroundOpacity,
        shadow,
        start,
        end,
        x,
        y,
        scale,
        rotation,
        opacity,
      };
    });

    return {
      version: Number(config.version) || 1,
      layers: normalizedLayers,
    };
  }

  async createPost(
    userId: string,
    data: CreatePostDto,
    isAdmin: boolean = false,
    idempotencyKey?: string,
  ): Promise<any> {
    const clientKey = idempotencyKey || (data as any)?.idempotencyKey;
    if (this.communityIdempotencyService && clientKey) {
      return this.communityIdempotencyService.executeWithIdempotency(
        userId,
        'CREATE_POST',
        clientKey,
        data,
        () => this.executePostCreation(userId, data, isAdmin, clientKey),
      );
    }
    return this.executePostCreation(userId, data, isAdmin, clientKey);
  }

  private async executePostCreation(
    userId: string,
    data: CreatePostDto,
    isAdmin: boolean = false,
    clientKey?: string,
  ): Promise<any> {
    // In-flight locks & short-window duplicate publish protection (Section 12):
    // Deduplicate rapid concurrent submissions / enter spam
    const mediaFingerprint = (data.media || [])
      .map((m: any) => m.url)
      .sort()
      .join(',');
    const fingerprint = clientKey
      ? `${userId}:key:${clientKey}`
      : `${userId}:${data.content?.trim() || ''}:${mediaFingerprint}:${data.courseId || ''}`;

    if (this.inFlightPostRequests.has(fingerprint)) {
      return await this.inFlightPostRequests.get(fingerprint);
    }

    if (!clientKey) {
      const recent = this.recentPostsCache.get(fingerprint);
      if (recent && Date.now() - recent.timestamp < 3000) {
        return recent.post;
      }
    }

    const execution = async () => {
      // Validate and normalize media first before creating post (Section 5, 6, 8, 13, 34, 38)
      const validatedMedia = await this.validateAndNormalizeMedia(
        data.media || [],
        userId,
        isAdmin,
      );

      const audienceVal = (
        data.audience || 'PUBLIC'
      ).toUpperCase() as PostAudience;
      const typeVal = (
        data.type ||
        (validatedMedia.length > 0 ? validatedMedia[0].type : 'TEXT')
      ).toUpperCase() as PostType;

      const postData: any = {
        authorId: userId,
        content: data.content,
        media: validatedMedia,
        type: typeVal,
        audience: audienceVal,
        courseId: data.courseId,
        batchId: data.batchId,
        hashtags: data.hashtags || [],
        mentions: data.mentions || [],
        tags: data.tags || [],
        pollExpiresAt: data.pollExpiresAt,
      };

      const cleanOrgId =
        typeof data.organizationId === 'string'
          ? data.organizationId.trim()
          : null;

      if (cleanOrgId) {
        if (this.organizationsService) {
          await this.organizationsService.validateCompanyPublishingAccess(
            userId,
            cleanOrgId,
          );
        } else if (!Types.ObjectId.isValid(cleanOrgId)) {
          throw new BadRequestException('Invalid organization ID');
        }
        postData.organizationId = cleanOrgId;
      }

      const createdPost = await this.postRepository.create(postData);

      if (validatedMedia.length > 0) {
        const mediaWithPostId = validatedMedia.map((m) => ({
          ...m,
          postId: createdPost._id,
        }));
        await this.postRepository.createMedia(mediaWithPostId);
      }

      if (
        data.pollQuestion &&
        data.pollOptions &&
        data.pollOptions.length > 0 &&
        data.pollExpiresAt
      ) {
        await this.postRepository.createPoll(
          {
            postId: createdPost._id,
            question: data.pollQuestion,
            expiresAt: data.pollExpiresAt,
          },
          data.pollOptions,
        );
      }

      // Fetch the fully populated post immediately so the client has author, avatar, media, counts, etc.
      const populatedPost = await this.postRepository.findByIdPopulated(
        createdPost._id,
        userId,
      );

      if (populatedPost) {
        this.communityGateway.emitPostCreated(
          populatedPost.courseId,
          populatedPost,
        );
      }

      // Notify company followers if this is an eligible public organization post (Phase 3 Feature D)
      if (
        cleanOrgId &&
        postData.audience === 'PUBLIC' &&
        typeof this.organizationsService?.notifyFollowersOfNewPost ===
          'function'
      ) {
        this.organizationsService
          .notifyFollowersOfNewPost(createdPost)
          .catch(() => {});
      }

      const postToReturn = populatedPost || createdPost;
      if (postToReturn) {
        await this.resolveMediaUrls([postToReturn]);
      }

      return postToReturn;
    };

    const promise = execution();
    this.inFlightPostRequests.set(fingerprint, promise);

    try {
      const result = await promise;
      if (!clientKey) {
        this.recentPostsCache.set(fingerprint, {
          post: result,
          timestamp: Date.now(),
        });
        const timer = setTimeout(() => {
          if (
            this.recentPostsCache.get(fingerprint)?.post?._id === result?._id
          ) {
            this.recentPostsCache.delete(fingerprint);
          }
        }, 5000);
        timer.unref?.();
      }
      return result;
    } finally {
      this.inFlightPostRequests.delete(fingerprint);
    }
  }

  async getFeed(
    userId: string,
    courseIds: string[],
    limit: number = 10,
    cursor?: string,
    filter?: string,
    search?: string,
    tag?: string,
    organizationId?: string,
  ) {
    if (organizationId) {
      if (this.organizationsService) {
        await this.organizationsService.validateCompanyFeedAccess(
          userId,
          organizationId,
        );
      } else if (!Types.ObjectId.isValid(organizationId)) {
        throw new BadRequestException('Invalid organization ID');
      }
    }

    let excludedUserIds: string[] = [];
    if (userId && this.moderationService) {
      try {
        excludedUserIds =
          await this.moderationService.getExcludedUserIds(userId);
      } catch {
        excludedUserIds = [];
      }
    }

    const feed: any = await this.postRepository.findFeed({
      userId,
      courseIds,
      limit,
      cursor,
      filter,
      search,
      tag,
      organizationId,
      excludedUserIds,
    });
    if (feed && Array.isArray(feed.items)) {
      await this.resolveMediaUrls(feed.items);
    }
    return feed;
  }

  async searchCommunity(
    userId: string,
    courseIds: string[],
    options: {
      q: string;
      type?: 'all' | 'posts' | 'people' | 'topics';
      limit?: number;
    },
  ) {
    let excludedUserIds: string[] = [];
    if (userId && this.moderationService) {
      try {
        excludedUserIds =
          await this.moderationService.getExcludedUserIds(userId);
      } catch {
        excludedUserIds = [];
      }
    }

    const results = await this.postRepository.searchCommunity({
      userId,
      courseIds,
      query: options.q,
      type: options.type,
      limit: options.limit
        ? Math.min(Math.max(1, Number(options.limit)), 30)
        : 10,
      excludedUserIds,
    });
    if (results.posts && Array.isArray(results.posts)) {
      await this.resolveMediaUrls(results.posts);
    }
    return results;
  }

  async getSavedPosts(
    userId: string,
    courseIds: string[] = [],
    limit: number = 10,
    cursor?: string,
  ) {
    let excludedUserIds: string[] = [];
    if (userId && this.moderationService) {
      try {
        excludedUserIds =
          await this.moderationService.getExcludedUserIds(userId);
      } catch {
        excludedUserIds = [];
      }
    }

    const saved: any = await this.postRepository.findFeed({
      userId,
      courseIds,
      limit,
      cursor,
      filter: 'saved',
      excludedUserIds,
    });
    if (saved && Array.isArray(saved.items)) {
      await this.resolveMediaUrls(saved.items);
    }
    return saved;
  }

  async getCreatorInsights(userId: string): Promise<any> {
    const insights = await this.postRepository.getCreatorInsights(userId);
    if (insights && Array.isArray(insights.topPosts)) {
      await this.resolveMediaUrls(insights.topPosts);
    }
    return insights;
  }

  async getPostById(id: string, userId?: string): Promise<any> {
    const post = await this.postRepository.findByIdPopulated(id, userId);
    if (!post || post.isDeleted) {
      throw new NotFoundException('Post not found');
    }
    if (userId && this.moderationService && post.authorId) {
      const isBlocked = await this.moderationService.hasBlockRelationship(
        userId,
        String(post.authorId),
      );
      if (isBlocked) {
        throw new NotFoundException('Post not found');
      }
    }
    await this.resolveMediaUrls([post]);
    return post;
  }

  async updatePost(
    id: string,
    userId: string,
    role: string,
    data: UpdatePostDto,
  ): Promise<any> {
    const post = await this.postRepository.findById(id);
    if (!post) throw new NotFoundException('Post not found');

    const isAuthor = String(post.authorId) === String(userId);
    let isOrgAdmin = false;
    if (!isAuthor && post.organizationId && this.organizationsService) {
      try {
        await this.organizationsService.validateCompanyPublishingAccess(
          userId,
          post.organizationId,
        );
        isOrgAdmin = true;
      } catch {
        isOrgAdmin = false;
      }
    }

    if (!isAuthor && !isOrgAdmin && role !== 'admin') {
      throw new ForbiddenException('Unauthorized to edit this post');
    }

    const updatePayload: any = { isEdited: true };
    if (data.content !== undefined) {
      updatePayload.content = data.content;
    }
    if (data.isPinned !== undefined) {
      updatePayload.isPinned = Boolean(data.isPinned);
    }

    if ((data as any).media !== undefined) {
      const existingMediaList: any[] = [];
      const isDuplicateItem = (e: any, m: any) => {
        const eUrl = typeof e === 'string' ? e : e?.url;
        const mUrl = typeof m === 'string' ? m : m?.url;
        if (eUrl && mUrl && eUrl === mUrl) return true;
        const eKey = this.extractCanonicalKey(eUrl);
        const mKey = this.extractCanonicalKey(mUrl);
        return Boolean(eKey && mKey && eKey === mKey);
      };

      if (Array.isArray(post.media)) {
        for (const m of post.media) {
          if (!existingMediaList.some((e) => isDuplicateItem(e, m))) {
            existingMediaList.push(m);
          }
        }
      }
      try {
        const existingPopulated = await this.postRepository.findByIdPopulated(
          id,
          userId,
        );
        if (existingPopulated && Array.isArray(existingPopulated.media)) {
          for (const m of existingPopulated.media) {
            if (!existingMediaList.some((e) => isDuplicateItem(e, m))) {
              existingMediaList.push(m);
            }
          }
        }
      } catch {}

      if ((this.postRepository as any).findMediaByPostId) {
        try {
          const repoMedia = await (
            this.postRepository as any
          ).findMediaByPostId(id);
          if (Array.isArray(repoMedia)) {
            for (const m of repoMedia) {
              if (!existingMediaList.some((e) => isDuplicateItem(e, m))) {
                existingMediaList.push(m);
              }
            }
          }
        } catch {}
      }

      const validatedMedia = await this.validateAndNormalizeMedia(
        (data as any).media,
        userId,
        role === 'admin',
        existingMediaList,
      );

      updatePayload.media = validatedMedia;
      if (post.type !== PostType.POLL) {
        updatePayload.type =
          validatedMedia.length > 0
            ? (validatedMedia[0].type.toUpperCase() as PostType)
            : PostType.TEXT;
      }

      if ((this.postRepository as any).replaceMedia) {
        await (this.postRepository as any).replaceMedia(
          id,
          validatedMedia.map((m) => ({ ...m, postId: id })),
        );
      }
    }

    try {
      await this.postRepository.update(id, updatePayload);
    } catch (updateErr) {
      if (
        (data as any).media !== undefined &&
        (this.postRepository as any).replaceMedia
      ) {
        try {
          const preEditMedia = (post.media || []).map((m: any) => ({
            ...m,
            postId: id,
          }));
          await (this.postRepository as any).replaceMedia(id, preEditMedia);
        } catch {}
      }
      throw updateErr;
    }

    const updated = await this.postRepository.findByIdPopulated(id, userId);
    if (updated) {
      if (updatePayload.media !== undefined && !updated.media) {
        updated.media = updatePayload.media;
      }
      await this.resolveMediaUrls([updated]);
    }
    return updated;
  }

  async deletePost(id: string, userId: string, role: string): Promise<boolean> {
    const post = await this.postRepository.findById(id);
    if (!post) throw new NotFoundException('Post not found');

    const isAuthor = String(post.authorId) === String(userId);
    let isOrgAdmin = false;
    if (!isAuthor && post.organizationId && this.organizationsService) {
      try {
        await this.organizationsService.validateCompanyPublishingAccess(
          userId,
          post.organizationId,
        );
        isOrgAdmin = true;
      } catch {
        isOrgAdmin = false;
      }
    }

    if (!isAuthor && !isOrgAdmin && role !== 'admin') {
      throw new ForbiddenException('Unauthorized to delete this post');
    }

    if (
      (post.postType === 'repost' || post.postType === 'quote') &&
      post.originalPostId
    ) {
      await this.postRepository.adjustRepostCount(post.originalPostId, -1);
    }

    return this.postRepository.softDelete(id);
  }

  async addReaction(
    postId: string,
    userId: string,
    type: string,
  ): Promise<any> {
    const post = await this.postRepository.findById(postId);
    if (!post || post.isDeleted) {
      throw new NotFoundException('Post not found');
    }

    if (this.moderationService && post.authorId) {
      const isBlocked = await this.moderationService.hasBlockRelationship(
        userId,
        String(post.authorId),
      );
      if (isBlocked) {
        throw new ForbiddenException(
          'Interaction is unavailable between blocked users',
        );
      }
    }

    const result = await this.postRepository.addReaction(postId, userId, type);

    // Send notification if user added reaction and is not the author
    if (result.action === 'added') {
      if (post && post.authorId && String(post.authorId) !== String(userId)) {
        try {
          const isReel =
            post.type === PostType.VIDEO ||
            (Array.isArray(post.media) &&
              post.media.some((m: any) => m?.type === 'video'));
          const targetUrl = isReel
            ? `/community/reels/${postId}`
            : `/community#${postId}`;
          const idempotencyKey = (result as any).reactionId
            ? `reaction:${postId}:${userId}:${(result as any).reactionId}`
            : `reaction:${postId}:${userId}`;
          await this.notificationsService.createNotification({
            recipientId: post.authorId,
            actorId: userId,
            type: 'COMMUNITY_REACTION',
            category: 'community',
            priority: 'NORMAL',
            title: isReel
              ? 'New reaction on your reel'
              : 'New reaction on your post',
            message: isReel
              ? 'Someone reacted to your reel'
              : 'Someone reacted to your post',
            actionUrl: targetUrl,
            targetUrl: targetUrl,
            idempotencyKey,
          });
        } catch (e) {
          // best-effort
        }
      }
    }

    return result;
  }

  async removeReaction(postId: string, userId: string): Promise<any> {
    return this.postRepository.removeReaction(postId, userId);
  }

  async savePost(postId: string, userId: string): Promise<any> {
    return this.postRepository.savePost(postId, userId);
  }

  async removeSavedPost(postId: string, userId: string): Promise<any> {
    return this.postRepository.removeSavedPost(postId, userId);
  }

  async recordPostView(
    postId: string,
    userId: string,
  ): Promise<{ success: boolean; views: number }> {
    const post = await this.postRepository.findById(postId);
    if (!post) {
      throw new NotFoundException('Post not found');
    }
    await this.postRepository.updateStats(postId, 'views', 1);
    const updated = await this.postRepository.findById(postId);
    return { success: true, views: updated?.stats?.views || 1 };
  }

  // Phase 3A.1 Helper: Course access verification
  private verifyPostAccess(
    post: any,
    userId: string,
    courseIds: string[] = [],
    role?: string,
  ): void {
    if (!post) return;
    if (
      role === 'admin' ||
      role === 'ADMIN' ||
      role === 'teacher' ||
      role === 'TEACHER'
    )
      return;
    if (String(post.authorId) === String(userId)) return;

    const audience = String(post.audience || '').toUpperCase();
    if (audience === 'COURSE') {
      const postCourseId = String(post.courseId || '');
      const userCourseIds = courseIds.map(String);
      if (!postCourseId || !userCourseIds.includes(postCourseId)) {
        throw new ForbiddenException('Access denied to course-restricted post');
      }
    }
  }

  // Phase 3A: Repost, Unrepost & Quote
  async repostPost(
    id: string,
    userId: string,
    courseIds: string[] = [],
    role?: string,
  ): Promise<any> {
    const target = await this.postRepository.findById(id);
    if (!target || target.isDeleted) {
      throw new NotFoundException('Post not found or unavailable');
    }

    this.verifyPostAccess(target, userId, courseIds, role);

    if (this.moderationService && target.authorId) {
      const isBlocked = await this.moderationService.hasBlockRelationship(
        userId,
        String(target.authorId),
      );
      if (isBlocked) {
        throw new ForbiddenException(
          'Interaction is unavailable between blocked users',
        );
      }
    }

    // Nesting protection: if target is a repost, resolve canonical original
    let canonicalPostId = id;
    let canonicalPost = target;
    if (target.postType === 'repost' && target.originalPostId) {
      canonicalPostId = target.originalPostId;
      const original = await this.postRepository.findById(canonicalPostId);
      if (!original || original.isDeleted) {
        throw new NotFoundException('Original post unavailable');
      }
      this.verifyPostAccess(original, userId, courseIds, role);
      canonicalPost = original;
    }

    // Idempotency: check if user already has an active repost of this canonical post
    const existing = await this.postRepository.findActiveRepost(
      canonicalPostId,
      userId,
    );
    if (existing) {
      const populated = await this.postRepository.findByIdPopulated(
        canonicalPostId,
        userId,
      );
      return {
        success: true,
        message: 'Already reposted',
        isReposted: true,
        repostsCount: canonicalPost.stats?.reposts || 0,
        repost: existing,
        post: populated,
      };
    }

    // Create repost with race-condition resiliency
    let createdRepost: any;
    try {
      createdRepost = await this.postRepository.createRepost({
        originalPostId: canonicalPostId,
        authorId: userId,
        audience: (canonicalPost.audience || 'PUBLIC').toUpperCase(),
        courseId: canonicalPost.courseId,
        batchId: canonicalPost.batchId,
      });

      // Increment reposts count on canonical post
      await this.postRepository.adjustRepostCount(canonicalPostId, 1);
    } catch (err: any) {
      if (err?.code === 11000 || err?.name === 'MongoServerError') {
        const existingAfterRace = await this.postRepository.findActiveRepost(
          canonicalPostId,
          userId,
        );
        if (existingAfterRace) {
          const populated = await this.postRepository.findByIdPopulated(
            canonicalPostId,
            userId,
          );
          return {
            success: true,
            message: 'Already reposted',
            isReposted: true,
            repostsCount: canonicalPost.stats?.reposts || 1,
            repost: existingAfterRace,
            post: populated,
          };
        }
      }
      throw err;
    }

    // Send notification to canonical post author (skip if self)
    if (
      canonicalPost.authorId &&
      String(canonicalPost.authorId) !== String(userId)
    ) {
      try {
        const canonicalPostIdStr = String(canonicalPostId);
        const orgIdStr = canonicalPost.organizationId
          ? String(canonicalPost.organizationId)
          : undefined;
        const targetUrl = orgIdStr
          ? `/community?organizationId=${encodeURIComponent(orgIdStr)}&post=${encodeURIComponent(canonicalPostIdStr)}#${encodeURIComponent(canonicalPostIdStr)}`
          : `/community?post=${encodeURIComponent(canonicalPostIdStr)}#${encodeURIComponent(canonicalPostIdStr)}`;

        await this.notificationsService.createNotification({
          recipientId: canonicalPost.authorId,
          actorId: userId,
          type: 'COMMUNITY_REPOST',
          category: 'community',
          priority: 'NORMAL',
          title: 'Someone reposted your post',
          message: 'Someone reposted your post in the community',
          actionUrl: targetUrl,
          targetUrl: targetUrl,
          idempotencyKey: `repost:${canonicalPostId}:${userId}`,
          metadata: {
            canonicalPostId: canonicalPostIdStr,
            originalPostId: canonicalPostIdStr,
            postId: canonicalPostIdStr,
            repostId: createdRepost?._id
              ? String(createdRepost._id)
              : undefined,
            ...(orgIdStr ? { organizationId: orgIdStr } : {}),
          },
        });
      } catch (err) {
        // Notification is best-effort
      }
    }

    const populatedCanonical = await this.postRepository.findByIdPopulated(
      canonicalPostId,
      userId,
    );

    return {
      success: true,
      message: 'Post reposted successfully',
      isReposted: true,
      repostsCount: (canonicalPost.stats?.reposts || 0) + 1,
      repost: createdRepost,
      post: populatedCanonical,
    };
  }

  async unrepostPost(id: string, userId: string): Promise<any> {
    const target = await this.postRepository.findById(id);
    let canonicalPostId = id;
    if (target && target.postType === 'repost' && target.originalPostId) {
      canonicalPostId = target.originalPostId;
    }

    const removed = await this.postRepository.removeRepost(
      canonicalPostId,
      userId,
    );
    if (removed) {
      await this.postRepository.adjustRepostCount(canonicalPostId, -1);
    }

    const populatedCanonical = await this.postRepository.findByIdPopulated(
      canonicalPostId,
      userId,
    );

    return {
      success: true,
      message: 'Repost removed successfully',
      isReposted: false,
      repostsCount: Math.max(
        0,
        populatedCanonical?.stats?.reposts ?? (target?.stats?.reposts || 1) - 1,
      ),
      post: populatedCanonical,
    };
  }

  async quotePost(
    id: string,
    userId: string,
    data: QuotePostDto,
    courseIds: string[] = [],
    role?: string,
  ): Promise<any> {
    const target = await this.postRepository.findById(id);
    if (!target || target.isDeleted) {
      throw new NotFoundException('Post not found or unavailable');
    }

    this.verifyPostAccess(target, userId, courseIds, role);

    if (this.moderationService && target.authorId) {
      const isBlocked = await this.moderationService.hasBlockRelationship(
        userId,
        String(target.authorId),
      );
      if (isBlocked) {
        throw new ForbiddenException(
          'Interaction is unavailable between blocked users',
        );
      }
    }

    // Nesting protection: if target is a repost, embed canonical original
    let canonicalPostId = id;
    let canonicalPost = target;
    if (target.postType === 'repost' && target.originalPostId) {
      canonicalPostId = target.originalPostId;
      const original = await this.postRepository.findById(canonicalPostId);
      if (!original || original.isDeleted) {
        throw new NotFoundException('Original post unavailable');
      }
      this.verifyPostAccess(original, userId, courseIds, role);
      canonicalPost = original;
    }

    const trimmedContent = (data.content || '').trim();
    if (!trimmedContent) {
      throw new BadRequestException('Quote commentary cannot be empty');
    }

    const postData: any = {
      authorId: userId,
      content: trimmedContent,
      quoteText: trimmedContent,
      postType: 'quote',
      originalPostId: canonicalPostId,
      type: PostType.TEXT,
      audience: (
        data.audience ||
        canonicalPost.audience ||
        'PUBLIC'
      ).toUpperCase() as PostAudience,
      courseId: data.courseId || canonicalPost.courseId,
      hashtags: [],
      mentions: [],
      tags: [],
      stats: {
        likes: 0,
        comments: 0,
        shares: 0,
        views: 0,
        reposts: 0,
      },
      isDeleted: false,
    };

    const createdPost = await this.postRepository.create(postData);

    // Increment repost count on canonical post
    await this.postRepository.adjustRepostCount(canonicalPostId, 1);

    // Send notification to canonical post author (skip if self)
    if (
      canonicalPost.authorId &&
      String(canonicalPost.authorId) !== String(userId)
    ) {
      try {
        const canonicalPostIdStr = String(canonicalPostId);
        const quotePostIdStr = String(createdPost._id);
        const orgIdStr = canonicalPost.organizationId
          ? String(canonicalPost.organizationId)
          : undefined;
        const targetUrl = orgIdStr
          ? `/community?organizationId=${encodeURIComponent(orgIdStr)}&post=${encodeURIComponent(canonicalPostIdStr)}#${encodeURIComponent(canonicalPostIdStr)}`
          : `/community?post=${encodeURIComponent(canonicalPostIdStr)}#${encodeURIComponent(canonicalPostIdStr)}`;

        await this.notificationsService.createNotification({
          recipientId: canonicalPost.authorId,
          actorId: userId,
          type: 'COMMUNITY_QUOTE',
          category: 'community',
          priority: 'NORMAL',
          title: 'Someone quoted your post',
          message: 'Someone quoted your post in the community',
          actionUrl: targetUrl,
          targetUrl: targetUrl,
          idempotencyKey: `quote:${createdPost._id}:${userId}`,
          metadata: {
            quotedPostId: canonicalPostIdStr,
            quotePostId: quotePostIdStr,
            originalPostId: canonicalPostIdStr,
            postId: canonicalPostIdStr,
            ...(orgIdStr ? { organizationId: orgIdStr } : {}),
          },
        });
      } catch (err) {
        // Notification is best-effort
      }
    }

    const populatedPost = await this.postRepository.findByIdPopulated(
      createdPost._id,
      userId,
    );

    if (populatedPost) {
      this.communityGateway.emitPostCreated(
        populatedPost.courseId,
        populatedPost,
      );
    }

    const postToReturn = populatedPost || createdPost;
    if (postToReturn) {
      await this.resolveMediaUrls([postToReturn]);
    }

    return postToReturn;
  }
}
