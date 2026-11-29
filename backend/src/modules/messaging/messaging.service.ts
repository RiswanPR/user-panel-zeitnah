import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Optional,
  Inject,
  forwardRef,
} from '@nestjs/common';
import {
  MESSAGING_ATTACHMENT_MIME_TYPES,
  validateUploadedFile,
} from '../../common/utils/file-validation.util';
import { escapeRegex } from '../../common/utils/regex.util';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Conversation,
  ConversationDocument,
  ConversationType,
  RequestStatus,
} from './schemas/conversation.schema';
import {
  Message,
  MessageDocument,
  MessageStatus,
} from './schemas/message.schema';
import { User, UserDocument } from '../auth/schemas/user.schema';
import {
  NetworkConnection,
  NetworkConnectionDocument,
} from '../network/schemas/connection.schema';
import { ModerationService } from '../moderation/moderation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagesGateway } from './messages.gateway';
import {
  CreateDirectConversationDto,
  CreateGroupConversationDto,
  SendMessageDto,
  EditMessageDto,
  QueryConversationsDto,
  QueryMessagesDto,
  QuerySavedMessagesDto,
  SearchMessagingDto,
  MuteConversationDto,
  ArchiveConversationDto,
  ReportConversationDto,
  QueryMentionSuggestionsDto,
  CreateThreadReplyDto,
  QueryThreadRepliesDto,
  ForwardMessageDto,
  AddGroupMembersDto,
  UpdateGroupMemberRoleDto,
  UpdateGroupMetadataDto,
} from './dto/messaging.dto';
import {
  SavedMessage,
  SavedMessageDocument,
} from './schemas/saved-message.schema';
import { ReportTargetType } from '../moderation/schemas/report.schema';
import { UploadService } from '../../common/aws/upload.service';
import { SignedUrlService } from '../../common/aws/signed-url.service';

@Injectable()
export class MessagingService {
  constructor(
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
    @InjectModel(Message.name)
    private readonly messageModel: Model<MessageDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(NetworkConnection.name)
    private readonly connectionModel: Model<NetworkConnectionDocument>,
    private readonly moderationService: ModerationService,
    @Inject(forwardRef(() => MessagesGateway))
    private readonly messagesGateway: MessagesGateway,
    @Optional()
    @InjectModel(SavedMessage.name)
    private readonly savedMessageModel?: Model<SavedMessageDocument>,
    @Optional()
    private readonly notificationsService?: NotificationsService,
    @Optional()
    private readonly uploadService?: UploadService,
    @Optional()
    private readonly signedUrlService?: SignedUrlService,
  ) {}

  private parseObjectId(id: unknown): Types.ObjectId | null {
    if (id instanceof Types.ObjectId) return id;
    if (typeof id === 'string' && Types.ObjectId.isValid(id)) {
      return new Types.ObjectId(id);
    }
    return null;
  }

  private toObjectId(id: string | Types.ObjectId): Types.ObjectId {
    const parsed = this.parseObjectId(id);
    if (!parsed) {
      throw new BadRequestException('Invalid ID format');
    }
    return parsed;
  }

  /**
   * Verifies whether a user is a participant in the specified conversation.
   * Fails closed (returns false) for invalid IDs or database errors.
   */
  async isUserParticipant(
    conversationId: string | Types.ObjectId,
    userId: string | Types.ObjectId,
  ): Promise<boolean> {
    const convObjId = this.parseObjectId(conversationId);
    const userObjId = this.parseObjectId(userId);
    if (!convObjId || !userObjId) {
      return false;
    }

    try {
      const match = await this.conversationModel.exists({
        _id: convObjId,
        participants: userObjId,
      });
      return Boolean(match);
    } catch {
      return false;
    }
  }

  /**
   * Safely sanitize participant profile data ensuring no sensitive fields are exposed.
   */
  sanitizeParticipant(p: any, isOnline = false) {
    if (!p) return null;
    const pId = String(p._id || p.id || p);
    if (typeof p === 'string' || p instanceof Types.ObjectId) {
      return {
        id: pId,
        _id: pId,
        name: '',
        username: '',
        avatar: '',
        avatarUrl: '',
        role: 'STUDENT',
        primaryRole: 'STUDENT',
        currentRole: '',
        headline: '',
        primaryDiscipline: '',
        specializations: [],
        online: isOnline,
      };
    }
    return {
      id: pId,
      _id: pId,
      name: p.name || '',
      username: p.username || '',
      avatar: p.avatar || '',
      avatarUrl: p.avatar || '',
      role: p.primaryRole || p.role || 'STUDENT',
      primaryRole: p.primaryRole || 'STUDENT',
      currentRole: p.currentRole || '',
      headline: p.headline || '',
      primaryDiscipline: p.primaryDiscipline || '',
      specializations: p.specializations || [],
      account_Status: p.account_Status || 'ACTIVE',
      online: isOnline,
    };
  }

  /**
   * Formats a conversation object with complete identity resolution for direct and group chats.
   * Resolves the OTHER participant for direct chats, deterministic group titles, and unified keys.
   */
  formatConversation(conv: any, callerUserId: string, unreadCount = 0) {
    if (!conv) return null;
    const isDirect =
      conv.type === ConversationType.DIRECT ||
      conv.type === ConversationType.MESSAGE_REQUEST;

    const participants = (conv.participants || []).map((p: any) =>
      this.sanitizeParticipant(p),
    );

    let partner: any = null;
    let isPartnerOnline = false;

    if (isDirect) {
      const rawPartner = (conv.participants || []).find(
        (p: any) => String(p._id || p.id || p) !== String(callerUserId),
      );
      if (rawPartner) {
        const presenceAllowed =
          rawPartner.privacySettings?.onlinePresence !== false;
        isPartnerOnline =
          presenceAllowed &&
          typeof this.messagesGateway?.isUserOnline === 'function'
            ? Boolean(
                this.messagesGateway.isUserOnline(
                  String(rawPartner._id || rawPartner.id || rawPartner),
                ),
              )
            : false;
        partner = this.sanitizeParticipant(rawPartner, isPartnerOnline);
      }
    }

    // Deterministic Display Name
    let computedName = '';
    if (isDirect) {
      if (partner?.name?.trim()) {
        computedName = partner.name.trim();
      } else if (partner?.username?.trim()) {
        computedName = `@${partner.username.trim()}`;
      } else if (conv.name && conv.name !== 'Direct Message') {
        computedName = conv.name.trim();
      } else {
        computedName = 'Zeitnah Member';
      }
    } else {
      // GROUP
      if (conv.name?.trim()) {
        computedName = conv.name.trim();
      } else {
        const otherParticipants = (conv.participants || []).filter(
          (p: any) => String(p._id || p.id || p) !== String(callerUserId),
        );
        const names = otherParticipants
          .map(
            (p: any) =>
              p.name?.trim() || (p.username ? `@${p.username}` : null),
          )
          .filter(Boolean);

        if (names.length === 1) {
          computedName = names[0];
        } else if (names.length === 2) {
          computedName = `${names[0]}, ${names[1]}`;
        } else if (names.length > 2) {
          computedName = `${names[0]}, ${names[1]} + ${otherParticipants.length - 2} others`;
        } else {
          computedName = 'Infrastructure Group';
        }
      }
    }

    const computedAvatar = conv.avatar || partner?.avatar || '';
    const memberCount = conv.participants?.length || conv.members?.length || 0;

    const myMember = (conv.members || []).find(
      (m: any) => String(m.userId) === String(callerUserId),
    );

    const membersWithRole = (conv.members || []).map((m: any) => ({
      userId: String(m.userId?._id || m.userId),
      role: m.role || 'MEMBER',
      joinedAt: m.joinedAt,
      isMuted: Boolean(m.mutedUntil && new Date(m.mutedUntil) > new Date()),
    }));

    const isCreator = conv.createdBy
      ? String(conv.createdBy?._id || conv.createdBy) === String(callerUserId)
      : false;
    const callerRole = isCreator ? 'ADMIN' : myMember?.role || 'MEMBER';

    return {
      id: String(conv._id || conv.id),
      _id: conv._id || conv.id,
      type: conv.type,
      name: computedName,
      title: computedName, // Alias for frontend compatibility
      description: conv.description || '',
      avatar: computedAvatar,
      avatarUrl: computedAvatar, // Alias for frontend compatibility
      memberCount,
      partner,
      otherParticipant: partner, // Alias for frontend compatibility
      isPartnerOnline,
      participants,
      members: membersWithRole,
      createdBy: conv.createdBy
        ? String(conv.createdBy?._id || conv.createdBy)
        : null,
      callerRole,
      isAdmin: callerRole === 'ADMIN' || isCreator,
      lastMessage: conv.lastMessage,
      lastMessageAt: conv.lastMessageAt,
      requestStatus: conv.requestStatus,
      isRequestRecipient:
        String(conv.requestRecipientId) === String(callerUserId),
      unreadCount,
      isMuted: Boolean(
        myMember?.mutedUntil && new Date(myMember.mutedUntil) > new Date(),
      ),
      isArchived: Boolean(myMember?.isArchived),
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. CONVERSATIONS MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Start a direct conversation or send a message request
   */
  async startDirectConversation(
    callerId: string,
    dto: CreateDirectConversationDto,
  ) {
    if (callerId === dto.recipientId) {
      throw new BadRequestException(
        'You cannot start a conversation with yourself.',
      );
    }

    const callerObjId = this.toObjectId(callerId);
    const recipientObjId = this.toObjectId(dto.recipientId);

    // 1. Verify recipient exists
    const [callerUser, recipientUser] = await Promise.all([
      this.userModel.findById(callerObjId).lean(),
      this.userModel.findById(recipientObjId).lean(),
    ]);

    if (!recipientUser) {
      throw new NotFoundException('Recipient user not found.');
    }

    // 2. Safety & block check
    const isBlocked = await this.moderationService.hasBlockRelationship(
      callerId,
      dto.recipientId,
    );
    if (isBlocked) {
      throw new ForbiddenException(
        'You cannot message this user due to safety or privacy restrictions.',
      );
    }

    // 3. Check connection status between caller and recipient
    const connection = await this.connectionModel.findOne({
      $or: [
        { requesterId: callerObjId, recipientId: recipientObjId },
        { requesterId: recipientObjId, recipientId: callerObjId },
      ],
      status: 'accepted',
    });
    const isConnected = Boolean(connection);

    // 4. Check recipient messaging privacy settings
    const messagingPrivacy =
      recipientUser.privacySettings?.messaging || 'ANYONE';
    if (messagingPrivacy === 'NOBODY') {
      throw new ForbiddenException(
        'This user does not accept direct messages.',
      );
    }
    if (messagingPrivacy === 'CONNECTIONS_ONLY' && !isConnected) {
      throw new ForbiddenException(
        'This user only accepts messages from established connections.',
      );
    }

    // 5. Look for existing direct conversation between both users
    let conversation = await this.conversationModel.findOne({
      type: ConversationType.DIRECT,
      participants: { $all: [callerObjId, recipientObjId] },
    });

    const isMessageRequest = !isConnected;

    if (conversation) {
      // If it exists as a declined request from caller, reject
      if (
        conversation.requestStatus === RequestStatus.DECLINED &&
        String(conversation.requestRecipientId) === dto.recipientId
      ) {
        throw new ForbiddenException(
          'Your previous message request was declined by this user.',
        );
      }

      // If already pending
      if (
        conversation.requestStatus === RequestStatus.PENDING &&
        String(conversation.requestRecipientId) === dto.recipientId
      ) {
        throw new BadRequestException(
          'You already have a pending message request with this user.',
        );
      }
    } else {
      // Anti-spam safeguard: limit total pending requests initiated by a user
      if (isMessageRequest) {
        const pendingCount = await this.conversationModel.countDocuments({
          createdBy: callerObjId,
          requestStatus: RequestStatus.PENDING,
        });
        if (pendingCount >= 25) {
          throw new ForbiddenException(
            'You have reached the maximum number of pending message requests. Please wait for recipients to accept.',
          );
        }
      }

      // Create new conversation document
      conversation = await this.conversationModel.create({
        type: ConversationType.DIRECT,
        createdBy: callerObjId,
        participants: [callerObjId, recipientObjId],
        members: [
          {
            userId: callerObjId,
            role: 'ADMIN',
            joinedAt: new Date(),
            lastReadAt: new Date(),
            isArchived: false,
            isDeletedFor: false,
          },
          {
            userId: recipientObjId,
            role: 'MEMBER',
            joinedAt: new Date(),
            lastReadAt: new Date(0), // unread initially
            isArchived: false,
            isDeletedFor: false,
          },
        ],
        requestStatus: isMessageRequest
          ? RequestStatus.PENDING
          : RequestStatus.NONE,
        requestRecipientId: isMessageRequest ? recipientObjId : null,
        lastMessageAt: new Date(),
      });
    }

    // 6. If no message provided, this is a "find-or-create" navigation flow
    //    Return the conversation shell without creating a message.
    if (!dto.message?.trim()) {
      return {
        conversation,
        message: null,
        isMessageRequest,
      };
    }

    // 7. Create initial message
    const message = await this.messageModel.create({
      conversationId: conversation._id,
      senderId: callerObjId,
      body: dto.message.trim(),
      attachments: dto.attachments || [],
      status: MessageStatus.SENT,
    });

    // 8. Update conversation's lastMessage
    conversation.lastMessage = {
      messageId: message._id,
      senderId: callerObjId,
      body: dto.message.trim(),
      createdAt: new Date(),
      status: MessageStatus.SENT,
    };
    conversation.lastMessageAt = new Date();
    // Un-delete/un-archive for both members upon new interaction
    conversation.members.forEach((m) => {
      m.isDeletedFor = false;
      if (m.userId.equals(callerObjId)) {
        m.lastReadAt = new Date();
      }
    });
    await conversation.save();

    // 9. Real-time WebSocket emission
    this.messagesGateway.notifyNewMessage(String(conversation._id), message, [
      callerId,
      dto.recipientId,
    ]);

    // 10. Send Notification to recipient
    if (this.notificationsService) {
      try {
        const notifType = isMessageRequest ? 'MESSAGE_REQUEST' : 'MESSAGE';
        const senderName = callerUser?.name || 'A user';
        await this.notificationsService.createNotification({
          recipientId: dto.recipientId,
          actorId: callerId,
          type: notifType,
          category: 'network',
          priority: isMessageRequest ? 'IMPORTANT' : 'NORMAL',
          title: isMessageRequest
            ? `New message request from ${senderName}`
            : `New message from ${senderName}`,
          message: dto.message.slice(0, 120),
          targetUrl: `/messages?c=${conversation._id}`,
          actionUrl: `/messages?c=${conversation._id}`,
          metadata: {
            conversationId: String(conversation._id),
            senderId: callerId,
          },
        });
      } catch {
        // Notification failure should never roll back messaging
      }
    }

    // Return populated and formatted conversation
    let populated: any = null;
    try {
      const q: any = this.conversationModel.findById(conversation._id);
      if (q && typeof q.populate === 'function') {
        const p1 = q.populate(
          'participants',
          'name username avatar primaryRole currentRole headline primaryDiscipline specializations privacySettings account_Status',
        );
        if (p1 && typeof p1.populate === 'function') {
          populated = await p1
            .populate('createdBy', 'name username avatar')
            .lean();
        } else if (p1 && typeof p1.lean === 'function') {
          populated = await p1.lean();
        }
      }
    } catch {
      populated = null;
    }

    const formatted = this.formatConversation(
      populated || conversation,
      callerId,
      0,
    );

    return {
      conversation: formatted,
      message,
      isMessageRequest,
      ...formatted,
    };
  }

  /**
   * Create a group conversation
   */
  async createGroupConversation(
    creatorId: string,
    dto: CreateGroupConversationDto,
  ) {
    const creatorObjId = this.toObjectId(creatorId);

    // Deduplicate and filter participant IDs
    const uniqueIds = Array.from(
      new Set(dto.participantIds.filter((id) => id && id !== creatorId)),
    );

    if (uniqueIds.length < 1) {
      throw new BadRequestException(
        'A group conversation must have at least one other participant.',
      );
    }

    // Check block list for all participants
    for (const pid of uniqueIds) {
      const isBlocked = await this.moderationService.hasBlockRelationship(
        creatorId,
        pid,
      );
      if (isBlocked) {
        throw new ForbiddenException(
          `Cannot add user ${pid} due to safety or block restrictions.`,
        );
      }
    }

    const participantObjIds = uniqueIds.map((id) => this.toObjectId(id));
    const allParticipants = [creatorObjId, ...participantObjIds];

    const members = [
      {
        userId: creatorObjId,
        role: 'ADMIN',
        joinedAt: new Date(),
        lastReadAt: new Date(),
        isArchived: false,
        isDeletedFor: false,
      },
      ...participantObjIds.map((uid) => ({
        userId: uid,
        role: 'MEMBER',
        joinedAt: new Date(),
        lastReadAt: new Date(0),
        isArchived: false,
        isDeletedFor: false,
      })),
    ];

    const conversation = await this.conversationModel.create({
      type: ConversationType.GROUP,
      name: dto.name.trim(),
      avatar: dto.avatar || '',
      createdBy: creatorObjId,
      participants: allParticipants,
      members,
      requestStatus: RequestStatus.NONE,
      lastMessageAt: new Date(),
    });

    let message: any = null;
    if (dto.initialMessage?.trim()) {
      message = await this.messageModel.create({
        conversationId: conversation._id,
        senderId: creatorObjId,
        body: dto.initialMessage.trim(),
        status: MessageStatus.SENT,
      });

      conversation.lastMessage = {
        messageId: message._id as Types.ObjectId,
        senderId: creatorObjId,
        body: dto.initialMessage.trim(),
        createdAt: new Date(),
        status: MessageStatus.SENT,
      };
      await conversation.save();
    }

    // Notify all participants
    this.messagesGateway.notifyConversationUpdated(
      allParticipants.map(String),
      conversation,
    );

    let populated: any = null;
    try {
      const q: any = this.conversationModel.findById(conversation._id);
      if (q && typeof q.populate === 'function') {
        const p1 = q.populate(
          'participants',
          'name username avatar primaryRole currentRole headline primaryDiscipline specializations privacySettings',
        );
        if (p1 && typeof p1.populate === 'function') {
          populated = await p1
            .populate('createdBy', 'name username avatar')
            .lean();
        } else if (p1 && typeof p1.lean === 'function') {
          populated = await p1.lean();
        }
      }
    } catch {
      populated = null;
    }

    const formatted = this.formatConversation(
      populated || conversation,
      creatorId,
      0,
    );

    return {
      conversation: formatted,
      message,
      ...formatted,
    };
  }

  /**
   * Get list of conversations for current user
   */
  async getConversations(userId: string, query: QueryConversationsDto) {
    const userObjId = this.toObjectId(userId);
    const tab = query.tab || 'chats';
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const baseFilter: any = {
      'members.userId': userObjId,
      'members.isDeletedFor': { $ne: true },
    };

    if (tab === 'requests') {
      baseFilter.requestStatus = RequestStatus.PENDING;
      baseFilter.requestRecipientId = userObjId;
    } else if (tab === 'archived') {
      baseFilter.members = {
        $elemMatch: { userId: userObjId, isArchived: true },
      };
    } else if (tab === 'mentions') {
      const mentionedConvs = await this.messageModel.distinct(
        'conversationId',
        {
          'mentions.userId': userObjId,
          deletedFor: { $ne: userObjId },
        },
      );
      baseFilter._id = { $in: mentionedConvs };
      baseFilter.requestStatus = {
        $in: [RequestStatus.NONE, RequestStatus.ACCEPTED],
      };
      baseFilter.members = {
        $elemMatch: { userId: userObjId, isArchived: { $ne: true } },
      };
    } else {
      // Default: 'chats' (accepted or direct, not archived)
      baseFilter.requestStatus = {
        $in: [RequestStatus.NONE, RequestStatus.ACCEPTED],
      };
      baseFilter.members = {
        $elemMatch: { userId: userObjId, isArchived: { $ne: true } },
      };
    }

    if (query.q && query.q.trim()) {
      const escaped = query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(escaped, 'i');
      const matchingUsers = await this.userModel
        .find({
          $or: [{ name: searchRegex }, { username: searchRegex }],
        })
        .select('_id')
        .limit(50)
        .lean();
      const matchingUserIds = matchingUsers.map((u) => u._id);

      baseFilter.$or = [
        { name: searchRegex },
        { participants: { $in: matchingUserIds } },
        { 'lastMessage.body': searchRegex },
      ];
    }

    const [total, rawConversations] = await Promise.all([
      this.conversationModel.countDocuments(baseFilter),
      this.conversationModel
        .find(baseFilter)
        .populate(
          'participants',
          'name username avatar primaryRole currentRole headline primaryDiscipline specializations privacySettings account_Status',
        )
        .sort({ lastMessageAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    // Enrich with unread counts and formatted identity
    const conversations = await Promise.all(
      rawConversations.map(async (conv: any) => {
        const myMember = (conv.members || []).find(
          (m: any) => String(m.userId) === userId,
        );
        const lastReadAt = myMember?.lastReadAt || new Date(0);

        // Count messages created after caller's lastReadAt
        const unreadCount = await this.messageModel.countDocuments({
          conversationId: conv._id,
          senderId: { $ne: userObjId },
          createdAt: { $gt: lastReadAt },
          deletedFor: { $ne: userObjId },
        });

        return this.formatConversation(conv, userId, unreadCount);
      }),
    );

    return {
      conversations,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page * limit < total,
    };
  }

  /**
   * Get unread badges count for notifications & navigation
   */
  async getUnreadCounts(userId: string) {
    const userObjId = this.toObjectId(userId);

    // 1. Pending message requests count
    const unreadRequests = await this.conversationModel.countDocuments({
      requestStatus: RequestStatus.PENDING,
      requestRecipientId: userObjId,
      'members.isDeletedFor': { $ne: true },
    });

    // 2. Unread messages across active chats
    const activeConversations = await this.conversationModel
      .find({
        'members.userId': userObjId,
        'members.isDeletedFor': { $ne: true },
        requestStatus: { $in: [RequestStatus.NONE, RequestStatus.ACCEPTED] },
      })
      .select('members')
      .lean();

    let unreadMessages = 0;
    for (const conv of activeConversations) {
      const myMember = conv.members.find(
        (m: any) => String(m.userId) === userId,
      );
      if (myMember) {
        const count = await this.messageModel.countDocuments({
          conversationId: conv._id,
          senderId: { $ne: userObjId },
          createdAt: { $gt: myMember.lastReadAt || new Date(0) },
          deletedFor: { $ne: userObjId },
        });
        unreadMessages += count;
      }
    }

    return {
      unreadMessages,
      unreadRequests,
      total: unreadMessages + unreadRequests,
    };
  }

  /**
   * Get single conversation details
   */
  async getConversationById(userId: string, conversationId: string) {
    const convObjId = this.toObjectId(conversationId);

    const conversation = await this.conversationModel
      .findById(convObjId)
      .populate(
        'participants',
        'name username avatar primaryRole currentRole headline primaryDiscipline specializations privacySettings account_Status',
      )
      .populate('createdBy', 'name username avatar')
      .lean();

    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = (conversation.participants || []).some(
      (p: any) => String(p._id || p.id || p) === userId,
    );
    if (!isMember) {
      throw new ForbiddenException(
        'You are not authorized to view this conversation.',
      );
    }

    const myMember = (conversation.members || []).find(
      (m: any) => String(m.userId) === userId,
    );

    const formatted = this.formatConversation(conversation, userId, 0);

    return {
      ...formatted,
      conversation: formatted, // Ensures both res.conversation and direct read work
      myMember,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. MESSAGES MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get messages inside a conversation with cursor pagination
   */
  async getMessages(
    userId: string,
    conversationId: string,
    query: QueryMessagesDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel
      .findById(convObjId)
      .lean();
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = conversation.participants.some((p) => p.equals(userObjId));
    if (!isMember) {
      throw new ForbiddenException(
        'You are not authorized to view messages in this conversation.',
      );
    }

    const limit = Math.min(100, Math.max(1, Number(query.limit) || 30));

    // Handle historical message targeting: query.around
    if (query.around && Types.ObjectId.isValid(query.around)) {
      const targetMsg = await this.messageModel
        .findOne({
          _id: this.toObjectId(query.around),
          conversationId: convObjId,
          deletedFor: { $ne: userObjId },
        })
        .populate('senderId', 'name username avatar primaryRole')
        .populate('reactions.userId', 'name username')
        .lean();

      if (targetMsg) {
        let centerMsg = targetMsg;
        let targetThreadRootId: string | null = null;
        if (targetMsg.threadRootId) {
          targetThreadRootId = String(targetMsg.threadRootId);
          const root = await this.messageModel
            .findById(targetMsg.threadRootId)
            .populate('senderId', 'name username avatar primaryRole')
            .populate('reactions.userId', 'name username')
            .lean();
          if (root) {
            centerMsg = root;
          }
        }

        const half = Math.max(10, Math.floor(limit / 2));
        const [earlier, later] = await Promise.all([
          this.messageModel
            .find({
              conversationId: convObjId,
              deletedFor: { $ne: userObjId },
              threadRootId: { $in: [null, undefined] },
              createdAt: { $lt: centerMsg.createdAt },
            })
            .populate('senderId', 'name username avatar primaryRole')
            .populate('reactions.userId', 'name username')
            .sort({ createdAt: -1 })
            .limit(half)
            .lean(),
          this.messageModel
            .find({
              conversationId: convObjId,
              deletedFor: { $ne: userObjId },
              threadRootId: { $in: [null, undefined] },
              createdAt: { $gt: centerMsg.createdAt },
            })
            .populate('senderId', 'name username avatar primaryRole')
            .populate('reactions.userId', 'name username')
            .sort({ createdAt: 1 })
            .limit(half)
            .lean(),
        ]);

        earlier.reverse();
        const combined = [...earlier, centerMsg, ...later];

        const savedIds = this.savedMessageModel
          ? new Set(
              (
                await this.savedMessageModel
                  .find({
                    userId: userObjId,
                    messageId: { $in: combined.map((m: any) => m._id) },
                  })
                  .select('messageId')
                  .lean()
              ).map((s) => String(s.messageId)),
            )
          : new Set();

        return {
          messages: combined.map((m: any) => ({
            ...m,
            id: String(m._id),
            isOwn: String(m.senderId?._id || m.senderId) === userId,
            isPinned: Boolean(m.isPinned),
            isSaved: savedIds.has(String(m._id)),
            body: m.isDeleted ? 'This message was deleted' : m.body,
          })),
          hasMore: earlier.length >= half,
          nextCursor: earlier.length > 0 ? String(earlier[0]._id) : null,
          targetMessageId: String(targetMsg._id),
          targetThreadRootId,
        };
      }
    }

    const filter: any = {
      conversationId: convObjId,
      deletedFor: { $ne: userObjId },
      threadRootId: { $in: [null, undefined] },
    };

    if (query.before) {
      if (Types.ObjectId.isValid(query.before)) {
        const beforeMsg = await this.messageModel.findById(query.before).lean();
        if (beforeMsg) {
          filter.createdAt = { $lt: beforeMsg.createdAt };
        }
      } else {
        const beforeDate = new Date(query.before);
        if (!isNaN(beforeDate.getTime())) {
          filter.createdAt = { $lt: beforeDate };
        }
      }
    }

    if (query.q && query.q.trim()) {
      const escaped = escapeRegex(query.q.trim());
      if (escaped) {
        filter.body = new RegExp(escaped, 'i');
      }
    }

    // Fetch messages sorted newest-to-oldest, then reverse for chat display
    const rawMessages = await this.messageModel
      .find(filter)
      .populate('senderId', 'name username avatar primaryRole')
      .populate('reactions.userId', 'name username')
      .sort({ createdAt: -1 })
      .limit(limit + 1)
      .lean();

    const hasMore = rawMessages.length > limit;
    const messages = hasMore ? rawMessages.slice(0, limit) : rawMessages;
    messages.reverse(); // chronological order

    const nextCursor =
      hasMore && messages.length > 0 ? String(messages[0]._id) : null;

    // Check saved state for returned messages
    const savedIds = this.savedMessageModel
      ? new Set(
          (
            await this.savedMessageModel
              .find({
                userId: userObjId,
                messageId: { $in: messages.map((m: any) => m._id) },
              })
              .select('messageId')
              .lean()
          ).map((s) => String(s.messageId)),
        )
      : new Set();

    return {
      messages: messages.map((m: any) => ({
        ...m,
        id: String(m._id),
        isOwn: String(m.senderId?._id || m.senderId) === userId,
        isPinned: Boolean(m.isPinned),
        isSaved: savedIds.has(String(m._id)),
        body: m.isDeleted ? 'This message was deleted' : m.body,
      })),
      hasMore,
      nextCursor,
    };
  }

  /**
   * Send a message in an existing conversation
   */
  async sendMessage(
    userId: string,
    conversationId: string,
    dto: SendMessageDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = conversation.participants.some((p) => p.equals(userObjId));
    if (!isMember) {
      throw new ForbiddenException(
        'You are not authorized to post in this conversation.',
      );
    }

    // If this is a pending message request, only recipient can accept/reply
    if (conversation.requestStatus === RequestStatus.PENDING) {
      const isRecipient = conversation.requestRecipientId?.equals(userObjId);
      if (!isRecipient) {
        throw new ForbiddenException(
          'Cannot send additional messages while request is pending recipient approval.',
        );
      }
      // If recipient replies, automatically accept request!
      conversation.requestStatus = RequestStatus.ACCEPTED;
    } else if (conversation.requestStatus === RequestStatus.DECLINED) {
      throw new ForbiddenException(
        'Cannot send messages to a declined conversation.',
      );
    }

    // Safety & block verification for all participants
    for (const p of conversation.participants) {
      if (!p.equals(userObjId)) {
        const isBlocked = await this.moderationService.hasBlockRelationship(
          userId,
          String(p),
        );
        if (isBlocked) {
          throw new ForbiddenException(
            'Cannot deliver message due to safety/blocking restrictions.',
          );
        }
      }
    }

    // Resolve replyTo metadata if present
    let replyToObj: any = null;
    if (dto.replyToId && Types.ObjectId.isValid(dto.replyToId)) {
      const replyMsg = await this.messageModel
        .findById(dto.replyToId)
        .populate('senderId', 'name username')
        .lean();
      if (replyMsg && String(replyMsg.conversationId) === conversationId) {
        const sender = replyMsg.senderId as any;
        const senderName =
          sender?.name?.trim() ||
          (sender?.username ? `@${sender.username}` : 'Zeitnah Member');
        replyToObj = {
          messageId: replyMsg._id,
          senderId: sender?._id || replyMsg.senderId,
          senderName,
          bodySnippet: replyMsg.body ? replyMsg.body.slice(0, 80) : '',
        };
      }
    }

    // Resolve mentions: verify users exist, belong to participants, and extract details
    const validMentions: Array<{
      userId: Types.ObjectId;
      username: string;
      name: string;
    }> = [];
    const mentionedUserIdsSet = new Set<string>();

    const potentialMentionKeys = new Set<string>();
    if (Array.isArray(dto.mentions)) {
      dto.mentions.forEach((m) => {
        if (typeof m === 'string' && m.trim()) {
          potentialMentionKeys.add(m.trim().replace(/^@/, ''));
        }
      });
    }

    const bodyMentions = dto.body.match(/@([a-zA-Z0-9_.-]+)/g);
    if (bodyMentions) {
      bodyMentions.forEach((m) => potentialMentionKeys.add(m.slice(1)));
    }

    if (potentialMentionKeys.size > 0) {
      const keyArr = Array.from(potentialMentionKeys);
      const objectIdCandidates = keyArr
        .filter((k) => Types.ObjectId.isValid(k))
        .map((k) => this.toObjectId(k));

      const candidates = await this.userModel
        .find({
          _id: { $in: conversation.participants },
          $or: [
            { _id: { $in: objectIdCandidates } },
            { username: { $in: keyArr } },
          ],
        })
        .select('_id name username')
        .lean();

      candidates.forEach((u: any) => {
        const uId = String(u._id);
        if (uId !== userId && !mentionedUserIdsSet.has(uId)) {
          mentionedUserIdsSet.add(uId);
          validMentions.push({
            userId: u._id,
            username: u.username || '',
            name: u.name || '',
          });
        }
      });
    }

    const message = await this.messageModel.create({
      conversationId: convObjId,
      senderId: userObjId,
      body: dto.body.trim(),
      attachments: dto.attachments || [],
      replyTo: replyToObj,
      mentions: validMentions,
      status: MessageStatus.SENT,
    });

    // Update conversation metadata
    const lastBody =
      dto.body?.trim() ||
      (dto.attachments?.length
        ? `📎 ${dto.attachments[0].name}`
        : 'Sent a message');

    conversation.lastMessage = {
      messageId: message._id,
      senderId: userObjId,
      body: lastBody,
      createdAt: new Date(),
      status: MessageStatus.SENT,
    };
    conversation.lastMessageAt = new Date();

    // Reset deleted/archived states and update caller lastReadAt
    conversation.members.forEach((m) => {
      m.isDeletedFor = false;
      if (m.userId.equals(userObjId)) {
        m.lastReadAt = new Date();
      }
    });

    await conversation.save();

    // Populate sender info for frontend rendering
    const populated = await this.messageModel
      .findById(message._id)
      .populate('senderId', 'name username avatar primaryRole')
      .lean();

    // Real-time broadcast
    this.messagesGateway.notifyNewMessage(
      conversationId,
      populated,
      conversation.participants.map(String),
    );

    // Notify participants
    if (this.notificationsService) {
      const senderUser = await this.userModel.findById(userObjId).lean();
      const senderDisplayName =
        senderUser?.name?.trim() ||
        (senderUser?.username ? `@${senderUser.username}` : 'Zeitnah Member');

      const notifiedUsers = new Set<string>();

      // 1. Notify mentioned users with dedicated MESSAGE_MENTION notification
      for (const m of validMentions) {
        const mUserId = String(m.userId);
        if (mUserId !== userId) {
          notifiedUsers.add(mUserId);
          try {
            await this.notificationsService.createNotification({
              recipientId: mUserId,
              actorId: userId,
              type: 'MESSAGE_MENTION',
              category: 'network',
              title: `${senderDisplayName} mentioned you`,
              message: dto.body.slice(0, 100),
              targetUrl: `/messages?c=${conversationId}&m=${message._id}`,
              actionUrl: `/messages?c=${conversationId}&m=${message._id}`,
              idempotencyKey: `mention_${message._id}_${mUserId}`,
              metadata: { conversationId, messageId: String(message._id) },
            });
          } catch {
            // Notification errors should not block message delivery
          }
        }
      }

      // 2. Notify other unmuted participants with generic MESSAGE notification
      for (const m of conversation.members) {
        const mId = String(m.userId);
        if (mId !== userId && !notifiedUsers.has(mId)) {
          const isMuted = m.mutedUntil && new Date(m.mutedUntil) > new Date();
          if (!isMuted) {
            try {
              await this.notificationsService.createNotification({
                recipientId: mId,
                actorId: userId,
                type: 'MESSAGE',
                category: 'network',
                title: senderDisplayName,
                message: dto.body.slice(0, 100),
                targetUrl: `/messages?c=${conversationId}&m=${message._id}`,
                actionUrl: `/messages?c=${conversationId}&m=${message._id}`,
                idempotencyKey: `msg_${message._id}_${mId}`,
                metadata: { conversationId, messageId: String(message._id) },
              });
            } catch {
              // Notification errors should not block message delivery
            }
          }
        }
      }
    }

    return populated;
  }

  /**
   * Mark conversation read for caller
   */
  async markConversationRead(userId: string, conversationId: string) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const member = conversation.members.find((m) => m.userId.equals(userObjId));
    if (!member) {
      throw new ForbiddenException('Not a member of this conversation.');
    }

    const now = new Date();
    member.lastReadAt = now;
    await conversation.save();

    // Update readBy receipts on messages where caller is not sender
    await this.messageModel.updateMany(
      {
        conversationId: convObjId,
        senderId: { $ne: userObjId },
        'readBy.userId': { $ne: userObjId },
      },
      {
        $push: { readBy: { userId: userObjId, readAt: now } },
        $set: { status: MessageStatus.READ },
      },
    );

    this.messagesGateway.notifyReadReceipt(conversationId, userId, now);

    return { success: true, lastReadAt: now };
  }

  /**
   * Accept a message request
   */
  async acceptMessageRequest(userId: string, conversationId: string) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    if (
      !conversation.requestRecipientId?.equals(userObjId) ||
      conversation.requestStatus !== RequestStatus.PENDING
    ) {
      throw new ForbiddenException(
        'No pending request for this user to accept.',
      );
    }

    conversation.requestStatus = RequestStatus.ACCEPTED;
    await conversation.save();

    // Notify participants via WebSocket
    this.messagesGateway.notifyConversationUpdated(
      conversation.participants.map(String),
      conversation,
    );

    // Notify requester
    if (this.notificationsService) {
      try {
        const accepter = await this.userModel.findById(userObjId).lean();
        const accepterName =
          accepter?.name?.trim() ||
          (accepter?.username ? `@${accepter.username}` : 'Zeitnah Member');
        await this.notificationsService.createNotification({
          recipientId: String(conversation.createdBy),
          actorId: userId,
          type: 'MESSAGE_REQUEST_ACCEPTED',
          category: 'network',
          title: 'Message Request Accepted',
          message: `${accepterName} accepted your message request.`,
          targetUrl: `/messages?c=${conversationId}`,
          actionUrl: `/messages?c=${conversationId}`,
          metadata: { conversationId },
        });
      } catch {
        // Safe fail
      }
    }

    let populated: any = null;
    try {
      const q: any = this.conversationModel.findById(conversation._id);
      if (q && typeof q.populate === 'function') {
        const p1 = q.populate(
          'participants',
          'name username avatar primaryRole currentRole headline primaryDiscipline specializations privacySettings account_Status',
        );
        if (p1 && typeof p1.populate === 'function') {
          populated = await p1
            .populate('createdBy', 'name username avatar')
            .lean();
        } else if (p1 && typeof p1.lean === 'function') {
          populated = await p1.lean();
        }
      }
    } catch {
      populated = null;
    }

    const formatted = this.formatConversation(
      populated || conversation,
      userId,
      0,
    );

    return { success: true, conversation: formatted, ...formatted };
  }

  /**
   * Decline a message request
   */
  async declineMessageRequest(userId: string, conversationId: string) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    if (
      !conversation.requestRecipientId?.equals(userObjId) ||
      conversation.requestStatus !== RequestStatus.PENDING
    ) {
      throw new ForbiddenException(
        'No pending request for this user to decline.',
      );
    }

    conversation.requestStatus = RequestStatus.DECLINED;
    // Archive or hide for recipient
    const member = conversation.members.find((m) => m.userId.equals(userObjId));
    if (member) member.isArchived = true;

    await conversation.save();

    this.messagesGateway.notifyConversationUpdated(
      [userId, String(conversation.createdBy)],
      conversation,
    );

    return { success: true, message: 'Message request declined.' };
  }

  /**
   * Edit own recent message (within 15 minutes)
   */
  async editMessage(userId: string, messageId: string, dto: EditMessageDto) {
    const msgObjId = this.toObjectId(messageId);
    const userObjId = this.toObjectId(userId);

    const message = await this.messageModel.findById(msgObjId);
    if (!message) {
      throw new NotFoundException('Message not found.');
    }

    if (!message.senderId.equals(userObjId)) {
      throw new ForbiddenException('You can only edit your own messages.');
    }

    if (message.isDeleted) {
      throw new BadRequestException('Cannot edit a deleted message.');
    }

    // 15-minute edit window
    const fifteenMinutes = 15 * 60 * 1000;
    const isWithinWindow =
      Date.now() - new Date(message.createdAt).getTime() <= fifteenMinutes;

    if (!isWithinWindow) {
      throw new BadRequestException(
        'Messages can only be edited within 15 minutes of sending.',
      );
    }

    message.body = dto.body.trim();
    message.isEdited = true;
    message.editedAt = new Date();
    await message.save();

    // Update lastMessage on conversation if it was the last message
    await this.conversationModel.updateOne(
      { _id: message.conversationId, 'lastMessage.messageId': message._id },
      { $set: { 'lastMessage.body': dto.body.trim() } },
    );

    const populated = await this.messageModel
      .findById(message._id)
      .populate('senderId', 'name username avatar primaryRole')
      .lean();

    this.messagesGateway.notifyMessageUpdated(
      String(message.conversationId),
      populated,
    );

    return populated;
  }

  /**
   * Delete message: for me or for everyone
   */
  async deleteMessage(
    userId: string,
    messageId: string,
    mode: 'me' | 'everyone' = 'me',
  ) {
    const msgObjId = this.toObjectId(messageId);
    const userObjId = this.toObjectId(userId);

    const message = await this.messageModel.findById(msgObjId);
    if (!message) {
      throw new NotFoundException('Message not found.');
    }

    const conversation = await this.conversationModel.findById(
      message.conversationId,
    );
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = conversation.participants.some((p) => p.equals(userObjId));
    if (!isMember) {
      throw new ForbiddenException('Not a member of this conversation.');
    }

    if (mode === 'everyone') {
      const isSender = message.senderId.equals(userObjId);
      const member = conversation.members.find((m) =>
        m.userId.equals(userObjId),
      );
      const isAdmin = member?.role === 'ADMIN';

      if (!isSender && !isAdmin) {
        throw new ForbiddenException(
          'Only the message sender or group admin can delete for everyone.',
        );
      }

      message.isDeleted = true;
      message.deletedAt = new Date();
      message.body = 'This message was deleted';
      message.attachments = [];
      await message.save();

      // Update last message if applicable
      await this.conversationModel.updateOne(
        { _id: message.conversationId, 'lastMessage.messageId': message._id },
        { $set: { 'lastMessage.body': 'This message was deleted' } },
      );

      this.messagesGateway.notifyMessageDeleted(
        String(message.conversationId),
        messageId,
        true,
      );

      return { success: true, message: 'Message deleted for everyone.' };
    } else {
      // Delete for me
      if (!message.deletedFor.some((uid) => uid.equals(userObjId))) {
        message.deletedFor.push(userObjId);
        await message.save();
      }

      this.messagesGateway.notifyMessageDeleted(
        String(message.conversationId),
        messageId,
        false,
      );

      return { success: true, message: 'Message deleted for you.' };
    }
  }

  /**
   * Toggle emoji reaction on message
   */
  async toggleReaction(userId: string, messageId: string, emoji: string) {
    const msgObjId = this.toObjectId(messageId);
    const userObjId = this.toObjectId(userId);

    const message = await this.messageModel.findById(msgObjId);
    if (!message) {
      throw new NotFoundException('Message not found.');
    }

    const conversation = await this.conversationModel.findById(
      message.conversationId,
    );
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = conversation.participants.some((p) => p.equals(userObjId));
    if (!isMember) {
      throw new ForbiddenException('Not a member of this conversation.');
    }

    const existingIdx = message.reactions.findIndex(
      (r) => r.userId.equals(userObjId) && r.emoji === emoji,
    );

    if (existingIdx > -1) {
      // Remove reaction
      message.reactions.splice(existingIdx, 1);
    } else {
      // If user reacted with a different emoji, replace it or add new
      const otherIdx = message.reactions.findIndex((r) =>
        r.userId.equals(userObjId),
      );
      if (otherIdx > -1) {
        message.reactions.splice(otherIdx, 1);
      }
      message.reactions.push({
        userId: userObjId,
        emoji,
        reactedAt: new Date(),
      });
    }

    await message.save();

    const populated = await this.messageModel
      .findById(message._id)
      .populate('reactions.userId', 'name username')
      .lean();

    this.messagesGateway.notifyReaction(
      String(message.conversationId),
      messageId,
      populated?.reactions || [],
    );

    return { success: true, reactions: populated?.reactions || [] };
  }

  /**
   * Mute / Unmute conversation
   */
  async muteConversation(
    userId: string,
    conversationId: string,
    dto: MuteConversationDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const member = conversation.members.find((m) => m.userId.equals(userObjId));
    if (!member) {
      throw new ForbiddenException('Not a member of this conversation.');
    }

    member.mutedUntil = dto.muted
      ? dto.until
        ? new Date(dto.until)
        : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) // far future for indefinite
      : null;

    await conversation.save();

    return {
      success: true,
      isMuted: dto.muted,
      mutedUntil: member.mutedUntil,
    };
  }

  /**
   * Archive / Unarchive conversation
   */
  async archiveConversation(
    userId: string,
    conversationId: string,
    dto: ArchiveConversationDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const member = conversation.members.find((m) => m.userId.equals(userObjId));
    if (!member) {
      throw new ForbiddenException('Not a member of this conversation.');
    }

    member.isArchived = dto.archived;
    await conversation.save();

    return { success: true, isArchived: dto.archived };
  }

  /**
   * Report conversation to moderation
   */
  async reportConversation(
    userId: string,
    conversationId: string,
    dto: ReportConversationDto,
  ) {
    const convObjId = this.toObjectId(conversationId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const report = await this.moderationService.createReport(userId, {
      targetType: ReportTargetType.CONVERSATION,
      targetId: conversationId,
      reason: dto.reason,
      details: dto.details,
    });

    return { success: true, reportId: report._id };
  }

  /**
   * Report specific message to moderation
   */
  async reportMessage(
    userId: string,
    messageId: string,
    dto: ReportConversationDto,
  ) {
    const msgObjId = this.toObjectId(messageId);

    const message = await this.messageModel.findById(msgObjId);
    if (!message) {
      throw new NotFoundException('Message not found.');
    }

    const report = await this.moderationService.createReport(userId, {
      targetType: ReportTargetType.MESSAGE,
      targetId: messageId,
      reason: dto.reason,
      details: dto.details,
    });

    return { success: true, reportId: report._id };
  }

  /**
   * Leave a group conversation
   */
  async leaveGroup(userId: string, conversationId: string) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    if (conversation.type !== ConversationType.GROUP) {
      throw new BadRequestException('Cannot leave a direct conversation.');
    }

    conversation.participants = conversation.participants.filter(
      (p) => !p.equals(userObjId),
    );
    conversation.members = conversation.members.filter(
      (m) => !m.userId.equals(userObjId),
    );

    await conversation.save();

    this.messagesGateway.notifyConversationUpdated(
      conversation.participants.map(String),
      conversation,
    );

    return { success: true, message: 'You have left the group.' };
  }

  /**
   * Upload message attachment to S3 storage with presigned / permanent URL.
   */
  async uploadAttachment(userId: string, file: Express.Multer.File) {
    const validated = validateUploadedFile(file, {
      allowedMimeTypes: MESSAGING_ATTACHMENT_MIME_TYPES,
      maxBytes: 25 * 1024 * 1024,
      label: 'Attachment',
    });

    const userObjId = this.toObjectId(userId);
    const user = await this.userModel.findById(userObjId).lean();
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const baseName = validated.sanitizedOriginalName
      .replace(/\.[^.]+$/, '')
      .slice(-60) || 'attachment';
    const cleanName = `${baseName}.${validated.safeExtension}`;
    const timestamp = Date.now();
    const key = `messages/attachments/${userId}/${timestamp}-${cleanName}`;
    let url = '';

    if (this.uploadService) {
      await this.uploadService.uploadFile(key, file.buffer, validated.mimeType, {
        contentDisposition: `attachment; filename="${cleanName}"`,
      });
      if (this.signedUrlService) {
        url = await this.signedUrlService.generateSignedImageUrl(key);
      } else {
        const bucket = process.env.AWS_S3_BUCKET || 'zeitnahacademy-production';
        const region = process.env.AWS_REGION || 'ap-south-1';
        url = `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
      }
    } else if (process.env.NODE_ENV === 'production') {
      throw new BadRequestException('Attachment storage service unavailable');
    } else if (validated.mimeType.startsWith('image/')) {
      url = `data:${validated.mimeType};base64,${file.buffer.toString('base64')}`;
    } else {
      url = key;
    }

    const isImage = validated.mimeType.startsWith('image/');
    return {
      url,
      name: file.originalname || cleanName,
      type: isImage ? 'image' : 'file',
      size: typeof file.size === 'number' ? file.size : file.buffer.length,
      key,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. TIER 2: SAVED MESSAGES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Save a message for later reference.
   * Authorization: Caller must be a member of the conversation and message must not be deleted.
   */
  async saveMessage(userId: string, messageId: string) {
    const msgObjId = this.toObjectId(messageId);
    const userObjId = this.toObjectId(userId);

    const message = await this.messageModel.findById(msgObjId).lean();
    if (!message || message.isDeleted) {
      throw new NotFoundException('Message not found or deleted.');
    }

    const conversation = await this.conversationModel
      .findById(message.conversationId)
      .lean();
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = (conversation.participants || []).some((p: any) =>
      this.toObjectId(p).equals(userObjId),
    );
    if (!isMember) {
      throw new ForbiddenException(
        'Cannot save message from a conversation you do not belong to.',
      );
    }

    const existing = await this.savedMessageModel.findOne({
      userId: userObjId,
      messageId: msgObjId,
    });

    if (existing) {
      return {
        success: true,
        messageId,
        isSaved: true,
        savedAt: existing.savedAt,
      };
    }

    const saved = await this.savedMessageModel.create({
      userId: userObjId,
      messageId: msgObjId,
      conversationId: message.conversationId,
      savedAt: new Date(),
    });

    return { success: true, messageId, isSaved: true, savedAt: saved.savedAt };
  }

  /**
   * Remove a message from saved messages.
   */
  async unsaveMessage(userId: string, messageId: string) {
    const msgObjId = this.toObjectId(messageId);
    const userObjId = this.toObjectId(userId);

    await this.savedMessageModel.deleteOne({
      userId: userObjId,
      messageId: msgObjId,
    });

    return { success: true, messageId, isSaved: false };
  }

  /**
   * List user's saved messages with pagination and enriched metadata.
   */
  async getSavedMessages(userId: string, query: QuerySavedMessagesDto = {}) {
    const userObjId = this.toObjectId(userId);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const [total, rawSaved] = await Promise.all([
      this.savedMessageModel.countDocuments({ userId: userObjId }),
      this.savedMessageModel
        .find({ userId: userObjId })
        .populate({
          path: 'messageId',
          populate: [
            {
              path: 'senderId',
              select: 'name username avatar primaryRole currentRole headline',
            },
            { path: 'reactions.userId', select: 'name username' },
          ],
        })
        .populate({
          path: 'conversationId',
          populate: {
            path: 'participants',
            select: 'name username avatar primaryRole currentRole headline',
          },
        })
        .sort({ savedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    // Format saved messages and filter out orphaned or deleted messages
    const savedMessages = rawSaved
      .filter(
        (s: any) => s.messageId && !s.messageId.isDeleted && s.conversationId,
      )
      .map((s: any) => {
        const msg = s.messageId;
        const conv = s.conversationId;
        const formattedConv = this.formatConversation(conv, userId, 0);
        return {
          id: String(s._id),
          savedAt: s.savedAt,
          messageId: String(msg._id),
          conversationId: String(conv._id),
          conversation: formattedConv,
          message: {
            ...msg,
            id: String(msg._id),
            isOwn: String(msg.senderId?._id || msg.senderId) === userId,
            isPinned: Boolean(msg.isPinned),
            isSaved: true,
          },
        };
      });

    return {
      savedMessages,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page * limit < total,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. TIER 2: PINNED MESSAGES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Pin a message in a conversation.
   * Direct conversations: Both participants can pin.
   * Group conversations: Group ADMIN or conversation creator or message sender can pin.
   */
  async pinMessage(userId: string, conversationId: string, messageId: string) {
    const convObjId = this.toObjectId(conversationId);
    const msgObjId = this.toObjectId(messageId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = conversation.participants.some((p) => p.equals(userObjId));
    if (!isMember) {
      throw new ForbiddenException(
        'Not authorized to access this conversation.',
      );
    }

    const message = await this.messageModel.findById(msgObjId);
    if (!message || !message.conversationId.equals(convObjId)) {
      throw new NotFoundException('Message not found in this conversation.');
    }
    if (message.isDeleted) {
      throw new BadRequestException('Cannot pin a deleted message.');
    }

    // Authorization check for group conversations
    if (conversation.type === ConversationType.GROUP) {
      const myMember = conversation.members.find((m) =>
        m.userId.equals(userObjId),
      );
      const isAdmin =
        myMember?.role === 'ADMIN' || conversation.createdBy.equals(userObjId);
      const isSender = message.senderId.equals(userObjId);
      if (!isAdmin && !isSender) {
        throw new ForbiddenException(
          'Only group admins or message authors can pin messages.',
        );
      }
    }

    message.isPinned = true;
    message.pinnedAt = new Date();
    message.pinnedBy = userObjId;
    await message.save();

    let populated: any = null;
    try {
      populated = await this.messageModel
        .findById(message._id)
        .populate('senderId', 'name username avatar primaryRole')
        .populate('reactions.userId', 'name username')
        .lean();
    } catch {
      populated = null;
    }
    const finalDoc =
      populated || (message.toObject ? message.toObject() : message);

    const formatted = {
      ...finalDoc,
      id: String(finalDoc._id || message._id),
      isOwn: String(finalDoc.senderId?._id || finalDoc.senderId) === userId,
      isPinned: true,
    };

    // Real-time broadcast
    this.messagesGateway.notifyMessageUpdated(conversationId, formatted);
    if (this.messagesGateway.server) {
      this.messagesGateway.server
        .to(`conversation_${conversationId}`)
        .emit('message_pinned', { conversationId, message: formatted });
    }

    return formatted;
  }

  /**
   * Unpin a message in a conversation.
   */
  async unpinMessage(
    userId: string,
    conversationId: string,
    messageId: string,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const msgObjId = this.toObjectId(messageId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = conversation.participants.some((p) => p.equals(userObjId));
    if (!isMember) {
      throw new ForbiddenException(
        'Not authorized to access this conversation.',
      );
    }

    const message = await this.messageModel.findById(msgObjId);
    if (!message || !message.conversationId.equals(convObjId)) {
      throw new NotFoundException('Message not found in this conversation.');
    }

    // Authorization check for groups
    if (conversation.type === ConversationType.GROUP) {
      const myMember = conversation.members.find((m) =>
        m.userId.equals(userObjId),
      );
      const isAdmin =
        myMember?.role === 'ADMIN' || conversation.createdBy.equals(userObjId);
      const isSender = message.senderId.equals(userObjId);
      const isPinner = message.pinnedBy?.equals(userObjId);
      if (!isAdmin && !isSender && !isPinner) {
        throw new ForbiddenException(
          'Only group admins or message pinners can unpin.',
        );
      }
    }

    message.isPinned = false;
    message.pinnedAt = null;
    message.pinnedBy = null;
    await message.save();

    let populated: any = null;
    try {
      populated = await this.messageModel
        .findById(message._id)
        .populate('senderId', 'name username avatar primaryRole')
        .populate('reactions.userId', 'name username')
        .lean();
    } catch {
      populated = null;
    }
    const finalDoc =
      populated || (message.toObject ? message.toObject() : message);

    const formatted = {
      ...finalDoc,
      id: String(finalDoc._id || message._id),
      isOwn: String(finalDoc.senderId?._id || finalDoc.senderId) === userId,
      isPinned: false,
    };

    this.messagesGateway.notifyMessageUpdated(conversationId, formatted);
    if (this.messagesGateway.server) {
      this.messagesGateway.server
        .to(`conversation_${conversationId}`)
        .emit('message_unpinned', { conversationId, messageId });
    }

    return formatted;
  }

  /**
   * Get all pinned messages in a conversation.
   */
  async getPinnedMessages(userId: string, conversationId: string) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel
      .findById(convObjId)
      .lean();
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = (conversation.participants || []).some((p: any) =>
      this.toObjectId(p).equals(userObjId),
    );
    if (!isMember) {
      throw new ForbiddenException(
        'Not authorized to access this conversation.',
      );
    }

    const raw = await this.messageModel
      .find({
        conversationId: convObjId,
        isPinned: true,
        isDeleted: false,
        deletedFor: { $ne: userObjId },
      })
      .populate('senderId', 'name username avatar primaryRole')
      .populate('pinnedBy', 'name username')
      .sort({ pinnedAt: -1 })
      .lean();

    const pinned = raw.map((m: any) => ({
      ...m,
      id: String(m._id),
      isOwn: String(m.senderId?._id || m.senderId) === userId,
      isPinned: true,
    }));

    return { pinned, count: pinned.length };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. TIER 2: GLOBAL & CONVERSATION SEARCH
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Search across all user-accessible conversations:
   * Categorized by PEOPLE, CONVERSATIONS, MESSAGES, FILES, LINKS.
   */
  async searchMessages(userId: string, query: SearchMessagingDto) {
    const userObjId = this.toObjectId(userId);
    const qStr = (query.q || '').trim();
    if (!qStr) {
      return {
        query: '',
        people: [],
        conversations: [],
        messages: [],
        files: [],
        links: [],
      };
    }

    const escaped = qStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = new RegExp(escaped, 'i');
    const limit = Math.min(30, Math.max(1, Number(query.limit) || 15));

    // 1. Fetch user's accessible active conversations
    const userConversations = await this.conversationModel
      .find({
        'members.userId': userObjId,
        'members.isDeletedFor': { $ne: true },
      })
      .populate(
        'participants',
        'name username avatar primaryRole currentRole headline',
      )
      .sort({ lastMessageAt: -1 })
      .lean();

    const accessibleConvIds = userConversations.map((c) => c._id);
    const convMap = new Map(userConversations.map((c) => [String(c._id), c]));

    // 2. Search Conversations
    const matchedConversations = userConversations
      .filter((c: any) => {
        const title = this.formatConversation(c, userId, 0)?.name || '';
        const lastMsg = c.lastMessage?.body || '';
        const matchTitle = searchRegex.test(title);
        const matchLast = searchRegex.test(lastMsg);
        const matchParticipant = (c.participants || []).some(
          (p: any) =>
            searchRegex.test(p.name || '') ||
            searchRegex.test(p.username || ''),
        );
        return matchTitle || matchLast || matchParticipant;
      })
      .slice(0, limit)
      .map((c: any) => this.formatConversation(c, userId, 0));

    // 3. Search Messages
    const matchedMessagesRaw = await this.messageModel
      .find({
        conversationId: { $in: accessibleConvIds },
        body: searchRegex,
        isDeleted: false,
        deletedFor: { $ne: userObjId },
      })
      .populate('senderId', 'name username avatar primaryRole')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const matchedMessages = matchedMessagesRaw.map((m: any) => {
      const rawConv = convMap.get(String(m.conversationId));
      const formattedConv = rawConv
        ? this.formatConversation(rawConv, userId, 0)
        : null;
      return {
        ...m,
        id: String(m._id),
        conversationName: formattedConv?.name || 'Conversation',
        conversationType: rawConv?.type || 'DIRECT',
        isOwn: String(m.senderId?._id || m.senderId) === userId,
      };
    });

    // 4. Search Files (Attachments)
    const matchedFilesRaw = await this.messageModel
      .find({
        conversationId: { $in: accessibleConvIds },
        'attachments.name': searchRegex,
        isDeleted: false,
        deletedFor: { $ne: userObjId },
      })
      .populate('senderId', 'name username avatar')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const matchedFiles: any[] = [];
    matchedFilesRaw.forEach((m: any) => {
      const rawConv = convMap.get(String(m.conversationId));
      const formattedConv = rawConv
        ? this.formatConversation(rawConv, userId, 0)
        : null;
      (m.attachments || []).forEach((att: any) => {
        if (att.name && searchRegex.test(att.name)) {
          matchedFiles.push({
            ...att,
            messageId: String(m._id),
            conversationId: String(m.conversationId),
            conversationName: formattedConv?.name || 'Conversation',
            sender: m.senderId,
            createdAt: m.createdAt,
          });
        }
      });
    });

    // 5. Search Links (safe domain and URL matching)
    const matchedLinksRaw = await this.messageModel
      .find({
        conversationId: { $in: accessibleConvIds },
        body: /https?:\/\//i,
        isDeleted: false,
        deletedFor: { $ne: userObjId },
      })
      .populate('senderId', 'name username avatar')
      .sort({ createdAt: -1 })
      .limit(40)
      .lean();

    const matchedLinks: any[] = [];
    matchedLinksRaw.forEach((m: any) => {
      const urls = m.body?.match(/https?:\/\/[^\s]+/gi) || [];
      const rawConv = convMap.get(String(m.conversationId));
      const formattedConv = rawConv
        ? this.formatConversation(rawConv, userId, 0)
        : null;
      urls.forEach((url: string) => {
        if (searchRegex.test(url) || searchRegex.test(m.body)) {
          try {
            const parsed = new URL(url);
            matchedLinks.push({
              url,
              hostname: parsed.hostname,
              messageSnippet: m.body.slice(0, 100),
              messageId: String(m._id),
              conversationId: String(m.conversationId),
              conversationName: formattedConv?.name || 'Conversation',
              sender: m.senderId,
              createdAt: m.createdAt,
            });
          } catch {
            // Ignore malformed URLs
          }
        }
      });
    });

    // 6. Search People (participants in user's conversations)
    const peopleMap = new Map<string, any>();
    userConversations.forEach((c: any) => {
      (c.participants || []).forEach((p: any) => {
        const pId = String(p._id || p.id || p);
        if (pId !== userId && !peopleMap.has(pId)) {
          const name = p.name || '';
          const uname = p.username || '';
          if (searchRegex.test(name) || searchRegex.test(uname)) {
            peopleMap.set(pId, {
              ...this.sanitizeParticipant(p),
              conversationId: String(c._id),
            });
          }
        }
      });
    });

    return {
      query: qStr,
      conversations: matchedConversations,
      messages: matchedMessages,
      files: matchedFiles.slice(0, limit),
      links: matchedLinks.slice(0, limit),
      people: Array.from(peopleMap.values()).slice(0, limit),
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. TIER 3: MENTIONS, THREADS, FORWARDING & ADVANCED GROUP COLLABORATION
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get mention suggestions for a conversation.
   * Only returns participants belonging to the conversation.
   */
  async getMentionSuggestions(
    userId: string,
    conversationId: string,
    query: QueryMentionSuggestionsDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel
      .findById(convObjId)
      .lean();
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = (conversation.participants || []).some((p: any) =>
      this.toObjectId(p).equals(userObjId),
    );
    if (!isMember) {
      throw new ForbiddenException(
        'Not authorized to access this conversation.',
      );
    }

    const participantIds = (conversation.participants || [])
      .map((p: any) => this.toObjectId(p))
      .filter((pId: Types.ObjectId) => !pId.equals(userObjId));

    if (participantIds.length === 0) {
      return [];
    }

    const filter: any = { _id: { $in: participantIds } };
    if (query?.q && query.q.trim()) {
      const escaped = query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(escaped, 'i');
      filter.$or = [{ name: searchRegex }, { username: searchRegex }];
    }

    const users = await this.userModel
      .find(filter)
      .select('name username avatar primaryRole currentRole headline')
      .limit(20)
      .lean();

    return users.map((u: any) => {
      const s = this.sanitizeParticipant(u);
      return {
        id: String(u._id),
        _id: String(u._id),
        name: s.name,
        username: s.username,
        avatar: s.avatar || s.avatarUrl,
        avatarUrl: s.avatarUrl || s.avatar,
        role: s.role,
        headline: s.headline,
      };
    });
  }

  /**
   * Get thread discussion replies for a root message.
   */
  async getThreadReplies(
    userId: string,
    conversationId: string,
    rootMessageId: string,
    query: QueryThreadRepliesDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);
    const rootObjId = this.toObjectId(rootMessageId);

    const conversation = await this.conversationModel
      .findById(convObjId)
      .lean();
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = (conversation.participants || []).some((p: any) =>
      this.toObjectId(p).equals(userObjId),
    );
    if (!isMember) {
      throw new ForbiddenException(
        'Not authorized to access this conversation.',
      );
    }

    const rootMessageRaw = await this.messageModel
      .findOne({
        _id: rootObjId,
        conversationId: convObjId,
        deletedFor: { $ne: userObjId },
      })
      .populate(
        'senderId',
        'name username avatar primaryRole currentRole headline',
      )
      .populate('reactions.userId', 'name username')
      .lean();

    if (!rootMessageRaw) {
      throw new NotFoundException('Discussion root message not found.');
    }

    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 50));
    const filter: any = {
      conversationId: convObjId,
      threadRootId: rootObjId,
      deletedFor: { $ne: userObjId },
    };

    if (query?.before) {
      if (Types.ObjectId.isValid(query.before)) {
        const beforeMsg = await this.messageModel.findById(query.before).lean();
        if (beforeMsg) {
          filter.createdAt = { $lt: beforeMsg.createdAt };
        }
      } else {
        const beforeDate = new Date(query.before);
        if (!isNaN(beforeDate.getTime())) {
          filter.createdAt = { $lt: beforeDate };
        }
      }
    }

    const rawReplies = await this.messageModel
      .find(filter)
      .populate(
        'senderId',
        'name username avatar primaryRole currentRole headline',
      )
      .populate('reactions.userId', 'name username')
      .sort({ createdAt: 1 })
      .limit(limit + 1)
      .lean();

    const hasMore = rawReplies.length > limit;
    const replies = hasMore ? rawReplies.slice(0, limit) : rawReplies;
    const nextCursor =
      hasMore && replies.length > 0
        ? String(replies[replies.length - 1]._id)
        : null;

    const allMsgIds = [rootMessageRaw._id, ...replies.map((r: any) => r._id)];
    const savedIds = this.savedMessageModel
      ? new Set(
          (
            await this.savedMessageModel
              .find({
                userId: userObjId,
                messageId: { $in: allMsgIds },
              })
              .select('messageId')
              .lean()
          ).map((s) => String(s.messageId)),
        )
      : new Set();

    const formatMsg = (m: any) => ({
      ...m,
      id: String(m._id),
      isOwn: String(m.senderId?._id || m.senderId) === userId,
      isPinned: Boolean(m.isPinned),
      isSaved: savedIds.has(String(m._id)),
      body: m.isDeleted ? 'This message was deleted' : m.body,
    });

    return {
      rootMessage: formatMsg(rootMessageRaw),
      replies: replies.map(formatMsg),
      hasMore,
      nextCursor,
      replyCount: rootMessageRaw.threadReplyCount || replies.length,
    };
  }

  /**
   * Post a reply to a thread discussion.
   */
  async createThreadReply(
    userId: string,
    conversationId: string,
    rootMessageId: string,
    dto: CreateThreadReplyDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);
    const rootObjId = this.toObjectId(rootMessageId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const isMember = (conversation.participants || []).some((p: any) =>
      this.toObjectId(p).equals(userObjId),
    );
    if (!isMember) {
      throw new ForbiddenException(
        'Not authorized to access this conversation.',
      );
    }

    const rootMessage = await this.messageModel.findOne({
      _id: rootObjId,
      conversationId: convObjId,
    });

    if (!rootMessage || rootMessage.isDeleted) {
      throw new NotFoundException(
        'Discussion root message is no longer available.',
      );
    }

    // Resolve mentions for thread reply
    const validMentions: Array<{
      userId: Types.ObjectId;
      username: string;
      name: string;
    }> = [];
    const mentionedUserIdsSet = new Set<string>();
    const potentialMentionKeys = new Set<string>();

    if (Array.isArray(dto.mentions)) {
      dto.mentions.forEach((m) => {
        if (typeof m === 'string' && m.trim()) {
          potentialMentionKeys.add(m.trim().replace(/^@/, ''));
        }
      });
    }

    const bodyMentions = dto.body.match(/@([a-zA-Z0-9_.-]+)/g);
    if (bodyMentions) {
      bodyMentions.forEach((m) => potentialMentionKeys.add(m.slice(1)));
    }

    if (potentialMentionKeys.size > 0) {
      const keyArr = Array.from(potentialMentionKeys);
      const objectIdCandidates = keyArr
        .filter((k) => Types.ObjectId.isValid(k))
        .map((k) => this.toObjectId(k));

      const candidates = await this.userModel
        .find({
          _id: { $in: conversation.participants },
          $or: [
            { _id: { $in: objectIdCandidates } },
            { username: { $in: keyArr } },
          ],
        })
        .select('_id name username')
        .lean();

      candidates.forEach((u: any) => {
        const uId = String(u._id);
        if (uId !== userId && !mentionedUserIdsSet.has(uId)) {
          mentionedUserIdsSet.add(uId);
          validMentions.push({
            userId: u._id,
            username: u.username || '',
            name: u.name || '',
          });
        }
      });
    }

    const now = new Date();
    const reply = await this.messageModel.create({
      conversationId: convObjId,
      senderId: userObjId,
      threadRootId: rootObjId,
      body: dto.body.trim(),
      attachments: dto.attachments || [],
      mentions: validMentions,
      status: MessageStatus.SENT,
    });

    // Update root message reply count, last reply time, participants
    rootMessage.threadReplyCount = (rootMessage.threadReplyCount || 0) + 1;
    rootMessage.threadLastReplyAt = now;
    if (!rootMessage.threadParticipants) {
      rootMessage.threadParticipants = [];
    }
    if (!rootMessage.threadParticipants.some((p: any) => p.equals(userObjId))) {
      rootMessage.threadParticipants.push(userObjId);
    }
    await rootMessage.save();

    // Update conversation lastMessageAt
    conversation.lastMessageAt = now;
    await conversation.save();

    const populatedReply = await this.messageModel
      .findById(reply._id)
      .populate(
        'senderId',
        'name username avatar primaryRole currentRole headline',
      )
      .populate('reactions.userId', 'name username')
      .lean();

    const populatedRoot = await this.messageModel
      .findById(rootObjId)
      .populate(
        'senderId',
        'name username avatar primaryRole currentRole headline',
      )
      .populate('reactions.userId', 'name username')
      .lean();

    const formattedReply = {
      ...populatedReply,
      id: String(reply._id),
      isOwn: true,
      isPinned: false,
      isSaved: false,
    };

    const formattedRoot = populatedRoot
      ? {
          ...populatedRoot,
          id: String(populatedRoot._id),
          isOwn:
            String(populatedRoot.senderId?._id || populatedRoot.senderId) ===
            userId,
        }
      : null;

    // Real-time broadcast
    this.messagesGateway.notifyThreadReply(
      conversationId,
      rootMessageId,
      formattedReply,
      formattedRoot,
      conversation.participants.map(String),
    );

    // Notifications
    if (this.notificationsService) {
      const senderUser = await this.userModel.findById(userObjId).lean();
      const senderDisplayName =
        senderUser?.name?.trim() ||
        (senderUser?.username ? `@${senderUser.username}` : 'Zeitnah Member');

      // 1. Notify root message sender if not caller
      const rootSenderId = String(rootMessage.senderId);
      if (rootSenderId !== userId) {
        try {
          await this.notificationsService.createNotification({
            recipientId: rootSenderId,
            actorId: userId,
            type: 'THREAD_REPLY',
            category: 'network',
            title: `${senderDisplayName} replied to your thread`,
            message: dto.body.slice(0, 100),
            targetUrl: `/messages?c=${conversationId}&m=${rootMessageId}&t=${reply._id}`,
            actionUrl: `/messages?c=${conversationId}&m=${rootMessageId}&t=${reply._id}`,
            idempotencyKey: `thread_reply_${reply._id}_${rootSenderId}`,
            metadata: {
              conversationId,
              rootMessageId,
              replyId: String(reply._id),
            },
          });
        } catch {
          // Safe fail
        }
      }

      // 2. Notify mentioned users in thread
      for (const m of validMentions) {
        const mUserId = String(m.userId);
        if (mUserId !== userId && mUserId !== rootSenderId) {
          try {
            await this.notificationsService.createNotification({
              recipientId: mUserId,
              actorId: userId,
              type: 'MESSAGE_MENTION',
              category: 'network',
              title: `${senderDisplayName} mentioned you in a thread`,
              message: dto.body.slice(0, 100),
              targetUrl: `/messages?c=${conversationId}&m=${rootMessageId}&t=${reply._id}`,
              actionUrl: `/messages?c=${conversationId}&m=${rootMessageId}&t=${reply._id}`,
              idempotencyKey: `mention_${reply._id}_${mUserId}`,
              metadata: {
                conversationId,
                rootMessageId,
                replyId: String(reply._id),
              },
            });
          } catch {
            // Safe fail
          }
        }
      }
    }

    return formattedReply;
  }

  /**
   * Forward a message to one or multiple accessible conversations.
   * Preserves privacy: does not expose source conversation ID or other participants.
   */
  async forwardMessage(userId: string, dto: ForwardMessageDto) {
    const userObjId = this.toObjectId(userId);
    const sourceMsgObjId = this.toObjectId(dto.sourceMessageId);

    // 1. Validate source message access
    const sourceMessage = await this.messageModel
      .findById(sourceMsgObjId)
      .populate('senderId', 'name username')
      .lean();

    if (!sourceMessage || sourceMessage.isDeleted) {
      throw new NotFoundException(
        'Source message not found or has been deleted.',
      );
    }

    const sourceConv = await this.conversationModel
      .findById(sourceMessage.conversationId)
      .lean();
    if (!sourceConv) {
      throw new NotFoundException('Source conversation not found.');
    }

    const canAccessSource = (sourceConv.participants || []).some((p: any) =>
      this.toObjectId(p).equals(userObjId),
    );
    if (
      !canAccessSource ||
      (sourceMessage.deletedFor || []).some((uid: any) =>
        this.toObjectId(uid).equals(userObjId),
      )
    ) {
      throw new ForbiddenException(
        'Not authorized to access the source message.',
      );
    }

    const originalSender = sourceMessage.senderId as any;
    const originalSenderName =
      originalSender?.name?.trim() ||
      (originalSender?.username
        ? `@${originalSender.username}`
        : 'Zeitnah Member');

    // 2. Validate target conversations
    if (
      !Array.isArray(dto.targetConversationIds) ||
      dto.targetConversationIds.length === 0
    ) {
      throw new BadRequestException(
        'At least one target conversation must be specified.',
      );
    }

    if (dto.targetConversationIds.length > 10) {
      throw new BadRequestException(
        'Cannot forward to more than 10 conversations simultaneously.',
      );
    }

    const targetObjIds = dto.targetConversationIds.map((id) =>
      this.toObjectId(id),
    );
    const targetConvs = await this.conversationModel
      .find({
        _id: { $in: targetObjIds },
        participants: userObjId,
      })
      .lean();

    if (targetConvs.length !== targetObjIds.length) {
      throw new ForbiddenException(
        'You are not a participant in one or more target conversations.',
      );
    }

    const forwardedMessages: any[] = [];

    for (const targetConv of targetConvs) {
      const targetConvId = String(targetConv._id);

      // Create forwarded message
      const fwdMsg = await this.messageModel.create({
        conversationId: targetConv._id,
        senderId: userObjId,
        body: sourceMessage.body,
        attachments: sourceMessage.attachments || [],
        isForwarded: true,
        forwardedFrom: {
          originalSenderName,
        },
        status: MessageStatus.SENT,
      });

      // Update target conversation lastMessage
      await this.conversationModel.updateOne(
        { _id: targetConv._id },
        {
          $set: {
            lastMessage: {
              messageId: fwdMsg._id,
              senderId: userObjId,
              body: fwdMsg.body || 'Forwarded message',
              createdAt: new Date(),
              status: MessageStatus.SENT,
            },
            lastMessageAt: new Date(),
          },
        },
      );

      const populatedFwd = await this.messageModel
        .findById(fwdMsg._id)
        .populate('senderId', 'name username avatar primaryRole')
        .lean();

      this.messagesGateway.notifyNewMessage(
        targetConvId,
        populatedFwd,
        (targetConv.participants || []).map(String),
      );

      forwardedMessages.push(populatedFwd);

      // If user supplied an accompanying note, send it as a follow-up message
      if (dto.note && dto.note.trim()) {
        await this.sendMessage(userId, targetConvId, {
          body: dto.note.trim(),
        });
      }
    }

    return {
      success: true,
      forwardedCount: forwardedMessages.length,
      messages: forwardedMessages,
    };
  }

  private async safePopulateConversation(
    convObjId: Types.ObjectId,
    fallback: any,
  ) {
    try {
      const q: any = this.conversationModel.findById(convObjId);
      if (q && typeof q.populate === 'function') {
        const p1 = q.populate(
          'participants',
          'name username avatar primaryRole currentRole headline primaryDiscipline specializations privacySettings account_Status',
        );
        if (p1 && typeof p1.populate === 'function') {
          const res = await p1
            .populate('createdBy', 'name username avatar')
            .lean();
          if (res) return res;
        } else if (p1 && typeof p1.lean === 'function') {
          const res = await p1.lean();
          if (res) return res;
        }
      }
    } catch {
      // Fallback
    }
    return fallback;
  }

  /**
   * Add members to a group conversation (ADMIN only).
   */
  async addGroupMembers(
    userId: string,
    conversationId: string,
    dto: AddGroupMembersDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    if (conversation.type !== ConversationType.GROUP) {
      throw new BadRequestException(
        'Members can only be added to group conversations.',
      );
    }

    const callerMember = conversation.members.find((m) =>
      m.userId.equals(userObjId),
    );
    const isCreator = conversation.createdBy?.equals(userObjId);
    const isAdmin = callerMember?.role === 'ADMIN' || isCreator;

    if (!isAdmin) {
      throw new ForbiddenException(
        'Only group admins or the creator can add members.',
      );
    }

    if (!Array.isArray(dto.userIds) || dto.userIds.length === 0) {
      throw new BadRequestException('At least one user must be specified.');
    }

    const newUserObjIds = dto.userIds.map((id) => this.toObjectId(id));
    const validUsers = await this.userModel
      .find({ _id: { $in: newUserObjIds } })
      .select('_id name username')
      .lean();

    let addedCount = 0;
    const now = new Date();

    validUsers.forEach((u) => {
      const alreadyInParticipants = conversation.participants.some((p) =>
        p.equals(u._id),
      );
      if (!alreadyInParticipants) {
        conversation.participants.push(u._id);
        conversation.members.push({
          userId: u._id,
          role: 'MEMBER',
          joinedAt: now,
          lastReadAt: now,
          isArchived: false,
          isDeletedFor: false,
        });
        addedCount++;
      }
    });

    if (addedCount > 0) {
      await conversation.save();
    }

    const populated = await this.safePopulateConversation(
      convObjId,
      conversation,
    );
    const formatted = this.formatConversation(
      populated || conversation,
      userId,
      0,
    );
    this.messagesGateway.notifyConversationUpdated(
      conversation.participants.map(String),
      formatted,
    );

    return { success: true, addedCount, conversation: formatted };
  }

  /**
   * Remove a member from a group (ADMIN only, or self-leave).
   */
  async removeGroupMember(
    userId: string,
    conversationId: string,
    targetUserId: string,
  ) {
    if (userId === targetUserId) {
      return this.leaveGroup(userId, conversationId);
    }

    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);
    const targetObjId = this.toObjectId(targetUserId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    if (conversation.type !== ConversationType.GROUP) {
      throw new BadRequestException(
        'Only group conversations have member removal.',
      );
    }

    const callerMember = conversation.members.find((m) =>
      m.userId.equals(userObjId),
    );
    const isCreator = conversation.createdBy?.equals(userObjId);
    const isAdmin = callerMember?.role === 'ADMIN' || isCreator;

    if (!isAdmin) {
      throw new ForbiddenException(
        'Only group admins or the creator can remove members.',
      );
    }

    if (conversation.createdBy?.equals(targetObjId)) {
      throw new ForbiddenException('Cannot remove the group creator.');
    }

    const prevParticipants = conversation.participants.map(String);

    conversation.participants = conversation.participants.filter(
      (p) => !p.equals(targetObjId),
    );
    conversation.members = conversation.members.filter(
      (m) => !m.userId.equals(targetObjId),
    );

    await conversation.save();

    const populated = await this.safePopulateConversation(
      convObjId,
      conversation,
    );
    const formatted = this.formatConversation(
      populated || conversation,
      userId,
      0,
    );
    this.messagesGateway.notifyConversationUpdated(prevParticipants, formatted);

    return { success: true, message: 'Member removed from group.' };
  }

  /**
   * Update a member's role in a group (ADMIN only).
   */
  async updateGroupMemberRole(
    userId: string,
    conversationId: string,
    targetUserId: string,
    dto: UpdateGroupMemberRoleDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);
    const targetObjId = this.toObjectId(targetUserId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    if (conversation.type !== ConversationType.GROUP) {
      throw new BadRequestException(
        'Roles can only be updated in group conversations.',
      );
    }

    const callerMember = conversation.members.find((m) =>
      m.userId.equals(userObjId),
    );
    const isCreator = conversation.createdBy?.equals(userObjId);
    const isAdmin = callerMember?.role === 'ADMIN' || isCreator;

    if (!isAdmin) {
      throw new ForbiddenException(
        'Only group admins or the creator can modify roles.',
      );
    }

    if (conversation.createdBy?.equals(targetObjId) && dto.role !== 'ADMIN') {
      throw new ForbiddenException('Cannot demote the group creator.');
    }

    const targetMember = conversation.members.find((m) =>
      m.userId.equals(targetObjId),
    );
    if (!targetMember) {
      throw new NotFoundException('Target user is not a member of this group.');
    }

    targetMember.role = dto.role;
    await conversation.save();

    const populated = await this.safePopulateConversation(
      convObjId,
      conversation,
    );
    const formatted = this.formatConversation(
      populated || conversation,
      userId,
      0,
    );
    this.messagesGateway.notifyConversationUpdated(
      conversation.participants.map(String),
      formatted,
    );

    return { success: true, conversation: formatted };
  }

  /**
   * Update group metadata: name, description, avatar (ADMIN only).
   */
  async updateGroupMetadata(
    userId: string,
    conversationId: string,
    dto: UpdateGroupMetadataDto,
  ) {
    const convObjId = this.toObjectId(conversationId);
    const userObjId = this.toObjectId(userId);

    const conversation = await this.conversationModel.findById(convObjId);
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    if (conversation.type !== ConversationType.GROUP) {
      throw new BadRequestException(
        'Metadata updates only apply to group conversations.',
      );
    }

    const callerMember = conversation.members.find((m) =>
      m.userId.equals(userObjId),
    );
    const isCreator = conversation.createdBy?.equals(userObjId);
    const isAdmin = callerMember?.role === 'ADMIN' || isCreator;

    if (!isAdmin) {
      throw new ForbiddenException(
        'Only group admins or the creator can update group details.',
      );
    }

    if (dto.name !== undefined) {
      conversation.name = dto.name.trim();
    }
    if (dto.description !== undefined) {
      conversation.description = dto.description.trim();
    }
    if (dto.avatar !== undefined) {
      conversation.avatar = dto.avatar.trim();
    }

    await conversation.save();

    const populated = await this.safePopulateConversation(
      convObjId,
      conversation,
    );
    const formatted = this.formatConversation(
      populated || conversation,
      userId,
      0,
    );
    this.messagesGateway.notifyConversationUpdated(
      conversation.participants.map(String),
      formatted,
    );

    return { success: true, conversation: formatted };
  }
}
