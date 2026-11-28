import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  Logger,
  Optional,
  Inject,
  forwardRef,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { socketCorsConfig } from '../../config/cors.config';
import {
  Conversation,
  ConversationDocument,
} from './schemas/conversation.schema';
import { User, UserDocument } from '../auth/schemas/user.schema';
import { MessagingService } from './messaging.service';
import { onSessionRevoked } from '../../common/events/session-revocation.bus';
import {
  verifyAndValidateSocketUser,
  disconnectRevokedSockets,
} from '../../common/utils/socket-auth.util';

@WebSocketGateway({
  cors: socketCorsConfig,
  namespace: '/messages',
  path: '/api/socket.io/',
})
export class MessagesGateway
  implements
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  private readonly logger = new Logger(MessagesGateway.name);

  @WebSocketServer()
  server!: Server;

  // Track connected sockets per user: userId -> Set of socket IDs
  private userSockets: Map<string, Set<string>> = new Map();
  private unsubscribeRevocation?: () => void;

  constructor(
    private readonly jwtService: JwtService,
    @Optional()
    @InjectModel(Conversation.name)
    private readonly conversationModel?: Model<ConversationDocument>,
    @Optional()
    @Inject(forwardRef(() => MessagingService))
    private readonly messagingService?: MessagingService,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<UserDocument>,
  ) { }

  onModuleInit() {
    this.unsubscribeRevocation = onSessionRevoked((event) => {
      disconnectRevokedSockets(this.server, event);
    });
  }

  onModuleDestroy() {
    this.unsubscribeRevocation?.();
  }

  async handleConnection(client: Socket) {
    try {
      const token =
        client.handshake.auth?.token ||
        client.handshake.headers?.authorization?.split(' ')[1] ||
        client.handshake.query?.token;

      if (!token || typeof token !== 'string') {
        this.logger.warn(
          `Rejected unauthenticated messages socket: ${client.id}`,
        );
        client.disconnect();
        return;
      }

      const authResult = await verifyAndValidateSocketUser({
        client,
        token,
        jwtService: this.jwtService,
        userModel: this.userModel,
      });

      if (!authResult) {
        this.logger.warn(
          `Invalid or revoked session for messages socket: ${client.id}`,
        );
        client.disconnect();
        return;
      }

      const sUserId = authResult.userId;

      if (!this.userSockets.has(sUserId)) {
        this.userSockets.set(sUserId, new Set());
      }
      this.userSockets.get(sUserId)?.add(client.id);

      // Join individual user room for targeted updates and unread count badges
      await client.join(`user_${sUserId}`);
      this.logger.log(
        `User connected to messages socket: ${sUserId} (${client.id})`,
      );

      // Broadcast online status to any listeners
      this.server.emit('presence_change', {
        userId: sUserId,
        status: 'online',
        timestamp: new Date(),
      });
    } catch (err: any) {
      this.logger.warn(
        `JWT verification failed for messages socket ${client.id}: ${err.message}`,
      );
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket) {
    const userId = client.data?.userId;
    if (userId && this.userSockets.has(userId)) {
      this.userSockets.get(userId)?.delete(client.id);
      if (this.userSockets.get(userId)?.size === 0) {
        this.userSockets.delete(userId);
        this.server.emit('presence_change', {
          userId,
          status: 'offline',
          timestamp: new Date(),
        });
      }
      this.logger.log(
        `User disconnected from messages socket: ${userId} (${client.id})`,
      );
    }
  }

  isUserOnline(userId: string): boolean {
    const sId = String(userId);
    return Boolean(
      this.userSockets.get(sId)?.size && this.userSockets.get(sId).size > 0,
    );
  }

  getOnlineUserIds(): string[] {
    return Array.from(this.userSockets.keys());
  }

  @SubscribeMessage('join_conversation')
  async handleJoinConversation(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { conversationId: string } | undefined,
  ) {
    const userId = client.data?.userId ? String(client.data.userId) : '';
    if (!userId) {
      client.emit?.('error', {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required to join conversation',
      });
      return;
    }

    const conversationId = payload?.conversationId
      ? String(payload.conversationId).trim()
      : '';
    if (!conversationId || !Types.ObjectId.isValid(conversationId)) {
      client.emit?.('error', {
        code: 'INVALID_CONVERSATION_ID',
        message:
          'Invalid conversation ID format (must be a 24-character hexadecimal ID)',
      });
      return;
    }

    try {
      let isMember = false;
      if (this.messagingService) {
        isMember = await this.messagingService.isUserParticipant(
          conversationId,
          userId,
        );
      } else if (
        this.conversationModel &&
        typeof this.conversationModel.exists === 'function'
      ) {
        const candidateUserIds: any[] = Types.ObjectId.isValid(userId)
          ? [new Types.ObjectId(userId), userId]
          : [userId];
        const exists = await this.conversationModel.exists({
          _id: new Types.ObjectId(conversationId),
          $or: [
            { participants: { $in: candidateUserIds } },
            { 'members.userId': { $in: candidateUserIds } },
          ],
        });
        isMember = Boolean(exists);
      } else {
        client.emit?.('error', {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Authorization service is unavailable',
        });
        return;
      }

      if (!isMember) {
        this.logger.warn(
          `Rejected unauthorized join_conversation room=${conversationId} by user=${userId}`,
        );
        client.emit?.('error', {
          code: 'FORBIDDEN',
          message: 'You are not a participant in this conversation',
        });
        return;
      }

      await client.join(`conversation_${conversationId}`);
      client.emit?.('joined_conversation', { conversationId });
    } catch {
      client.emit?.('error', {
        code: 'INTERNAL_ERROR',
        message: 'Failed to verify conversation membership',
      });
    }
  }

  @SubscribeMessage('leave_conversation')
  async handleLeaveConversation(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { conversationId: string } | undefined,
  ) {
    const conversationId = payload?.conversationId
      ? String(payload.conversationId).trim()
      : '';
    if (conversationId) {
      await client.leave(`conversation_${conversationId}`);
      client.emit?.('left_conversation', { conversationId });
    }
  }

  @SubscribeMessage('typing')
  handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: { conversationId: string; isTyping: boolean; userName?: string },
  ) {
    const userId = client.data?.userId ? String(client.data.userId) : '';
    const conversationId = payload?.conversationId
      ? String(payload.conversationId).trim()
      : '';
    if (!userId || !conversationId) return;

    const roomName = `conversation_${conversationId}`;
    if (!client.rooms?.has(roomName)) {
      return;
    }

    // Ephemeral broadcast to room members (excluding the sender)
    client.to(roomName).emit('user_typing', {
      conversationId,
      userId,
      userName: payload.userName || client.data?.user?.name || 'Someone',
      isTyping: Boolean(payload.isTyping),
    });
  }

  // ── Helper methods called from MessagingService ──

  notifyNewMessage(
    conversationId: string,
    message: any,
    participantIds: string[],
  ) {
    // 1. Broadcast to the active conversation room
    this.server.to(`conversation_${conversationId}`).emit('new_message', {
      conversationId,
      message,
    });

    // 2. Also notify each participant's private user room for badge update and push/toast
    for (const pid of participantIds) {
      this.server.to(`user_${pid}`).emit('message_received', {
        conversationId,
        message,
      });
    }
  }

  notifyMessageUpdated(conversationId: string, message: any) {
    this.server.to(`conversation_${conversationId}`).emit('message_updated', {
      conversationId,
      message,
    });
  }

  notifyMessageDeleted(
    conversationId: string,
    messageId: string,
    isDeletedForEveryone: boolean,
  ) {
    this.server.to(`conversation_${conversationId}`).emit('message_deleted', {
      conversationId,
      messageId,
      isDeletedForEveryone,
    });
  }

  notifyReadReceipt(conversationId: string, userId: string, lastReadAt: Date) {
    this.server.to(`conversation_${conversationId}`).emit('messages_read', {
      conversationId,
      userId,
      lastReadAt,
    });
  }

  notifyReaction(conversationId: string, messageId: string, reactions: any[]) {
    this.server.to(`conversation_${conversationId}`).emit('reaction_updated', {
      conversationId,
      messageId,
      reactions,
    });
  }

  notifyConversationUpdated(participantIds: string[], conversation: any) {
    if (!this.server) return;
    for (const pid of participantIds) {
      this.server.to(`user_${pid}`).emit('conversation_updated', conversation);
    }
  }

  notifyThreadReply(
    conversationId: string,
    rootMessageId: string,
    reply: any,
    updatedRoot: any,
    participantIds: string[],
  ) {
    if (!this.server) return;
    this.server.to(`conversation_${conversationId}`).emit('thread_reply', {
      conversationId,
      rootMessageId,
      reply,
    });
    if (updatedRoot) {
      this.server.to(`conversation_${conversationId}`).emit('message_updated', {
        conversationId,
        message: updatedRoot,
      });
    }
    for (const pid of participantIds) {
      this.server.to(`user_${pid}`).emit('thread_activity', {
        conversationId,
        rootMessageId,
        reply,
      });
    }
  }
}
