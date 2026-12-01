import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Optional, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { Model, Types } from 'mongoose';
import { socketCorsConfig } from '../../../config/cors.config';
import { CoursesService } from '../../courses/courses.service';
import { User, UserDocument } from '../../auth/schemas/user.schema';
import { onSessionRevoked } from '../../../common/events/session-revocation.bus';
import {
  verifyAndValidateSocketUser,
  disconnectRevokedSockets,
} from '../../../common/utils/socket-auth.util';

@WebSocketGateway({
  cors: socketCorsConfig,
  namespace: '/community',
  path: '/api/socket.io/',
})
export class CommunityGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy
{
  @WebSocketServer()
  server: Server;

  private static readonly MAX_EMIT_CACHE_SIZE = 1000;
  private static readonly EMIT_THROTTLE_MS = 1000;
  private static readonly EMIT_TTL_MS = 10000;
  private unsubscribeRevocation?: () => void;

  constructor(
    private readonly jwtService: JwtService,
    @Optional() private readonly coursesService?: CoursesService,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<UserDocument>,
  ) {}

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
      // Basic JWT auth extraction from handshake
      const token =
        client.handshake.auth?.token ||
        client.handshake.headers?.authorization?.split(' ')[1];
      if (!token || typeof token !== 'string') {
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
        client.disconnect();
        return;
      }

      // Join user's personal room for direct notifications and public community feed room
      await client.join(`user_${authResult.userId}`);
      await client.join('community_public');
    } catch {
      client.disconnect();
    }
  }

  handleDisconnect(_client: Socket) {
    // Cleanup on disconnect
  }

  @SubscribeMessage('join_course_room')
  async handleJoinCourseRoom(
    @MessageBody() data: { courseId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const userId = client.data?.userId ? String(client.data.userId) : '';
    if (!userId) {
      client.emit?.('error', {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required to join course room',
      });
      return;
    }

    const courseId = data?.courseId ? String(data.courseId).trim() : '';
    if (!courseId || !Types.ObjectId.isValid(courseId)) {
      client.emit?.('error', {
        code: 'INVALID_COURSE_ID',
        message:
          'Invalid course ID format (must be a 24-character hexadecimal ID)',
      });
      return;
    }

    if (!this.coursesService) {
      client.emit?.('error', {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Course authorization service is unavailable',
      });
      return;
    }

    try {
      const role =
        client.data?.user?.primaryRole || client.data?.user?.role || undefined;
      const authorized = await this.coursesService.canUserAccessCourse(
        courseId,
        userId,
        role,
      );
      if (!authorized) {
        client.emit?.('error', {
          code: 'FORBIDDEN',
          message: 'You are not authorized to access this course room',
        });
        return;
      }

      await client.join(`course_${courseId}`);
      client.emit?.('joined_course_room', { courseId });
    } catch {
      client.emit?.('error', {
        code: 'INTERNAL_ERROR',
        message: 'Failed to verify course authorization',
      });
    }
  }

  @SubscribeMessage('leave_course_room')
  async handleLeaveCourseRoom(
    @MessageBody() data: { courseId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const courseId = data?.courseId ? String(data.courseId).trim() : '';
    if (courseId) {
      await client.leave(`course_${courseId}`);
    }
  }

  private async verifyCourseAccessIfScoped(
    courseId: string | undefined,
    client: Socket,
  ): Promise<boolean> {
    if (!courseId) return true;
    const cleanCourseId = String(courseId).trim();
    if (!Types.ObjectId.isValid(cleanCourseId) || !this.coursesService) {
      client.emit?.('error', {
        code: !Types.ObjectId.isValid(cleanCourseId)
          ? 'INVALID_COURSE_ID'
          : 'SERVICE_UNAVAILABLE',
        message: !Types.ObjectId.isValid(cleanCourseId)
          ? 'Invalid course ID format (must be a 24-character hexadecimal ID)'
          : 'Course authorization service is unavailable',
      });
      return false;
    }
    const userId = client.data?.userId ? String(client.data.userId) : '';
    const role =
      client.data?.user?.primaryRole || client.data?.user?.role || undefined;
    const authorized = await this.coursesService.canUserAccessCourse(
      cleanCourseId,
      userId,
      role,
    );
    if (!authorized) {
      client.emit?.('error', {
        code: 'FORBIDDEN',
        message: 'You are not authorized to access this course room',
      });
      return false;
    }
    return true;
  }

  @SubscribeMessage('join_post_room')
  async handleJoinPostRoom(
    @MessageBody() data: { postId: string; courseId?: string },
    @ConnectedSocket() client: Socket,
  ) {
    const userId = client.data?.userId ? String(client.data.userId) : '';
    if (!userId) {
      client.emit?.('error', {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required to join post room',
      });
      return;
    }
    const postId = data?.postId ? String(data.postId).trim() : '';
    if (!postId || !Types.ObjectId.isValid(postId)) {
      client.emit?.('error', {
        code: 'INVALID_POST_ID',
        message: 'Invalid post ID format',
      });
      return;
    }
    if (!(await this.verifyCourseAccessIfScoped(data?.courseId, client))) {
      return;
    }
    await client.join(`post_${postId}`);
    client.emit?.('joined_post_room', { postId });
  }

  @SubscribeMessage('leave_post_room')
  async handleLeavePostRoom(
    @MessageBody() data: { postId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const postId = data?.postId ? String(data.postId).trim() : '';
    if (postId) {
      await client.leave(`post_${postId}`);
    }
  }

  @SubscribeMessage('join_entity_room')
  async handleJoinEntityRoom(
    @MessageBody() data: { entityId: string; courseId?: string },
    @ConnectedSocket() client: Socket,
  ) {
    const userId = client.data?.userId ? String(client.data.userId) : '';
    if (!userId) {
      client.emit?.('error', {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required to join entity room',
      });
      return;
    }
    const entityId = data?.entityId ? String(data.entityId).trim() : '';
    if (!entityId || !Types.ObjectId.isValid(entityId)) {
      client.emit?.('error', {
        code: 'INVALID_ENTITY_ID',
        message: 'Invalid entity ID format',
      });
      return;
    }
    if (!(await this.verifyCourseAccessIfScoped(data?.courseId, client))) {
      return;
    }
    await client.join(`entity_${entityId}`);
    client.emit?.('joined_entity_room', { entityId });
  }

  private resolveCommunityRoom(
    payload: any,
    fallbackPublic = true,
  ): string | null {
    const courseId = payload?.courseId ? String(payload.courseId).trim() : '';
    if (courseId) {
      return `course_${courseId}`;
    }
    const groupId = payload?.groupId || payload?.learningSpaceId || payload?.spaceId;
    if (groupId) {
      return `group_${String(groupId).trim()}`;
    }
    const isRestrictedAudience =
      (payload?.audience && payload.audience !== 'PUBLIC') ||
      (payload?.visibility && payload.visibility !== 'PUBLIC');
    if (isRestrictedAudience || !fallbackPublic) {
      return null;
    }
    return 'community_public';
  }

  // Helper methods to be called from Services

  private lastEmitTimes = new Map<string, number>();

  private pruneEmitCache(now: number) {
    for (const [key, timestamp] of this.lastEmitTimes.entries()) {
      if (now - timestamp >= CommunityGateway.EMIT_TTL_MS) {
        this.lastEmitTimes.delete(key);
      }
    }
    while (this.lastEmitTimes.size >= CommunityGateway.MAX_EMIT_CACHE_SIZE) {
      const oldestKey = this.lastEmitTimes.keys().next().value;
      if (!oldestKey) break;
      this.lastEmitTimes.delete(oldestKey);
    }
  }

  emitPostCreated(courseId: string | undefined, post: any) {
    const now = Date.now();
    const throttleKey = `post_created_${post._id}`;

    // Throttle duplicate post emissions (e.g. within 1 second)
    const previousEmit = this.lastEmitTimes.get(throttleKey);
    if (
      previousEmit !== undefined &&
      now - previousEmit < CommunityGateway.EMIT_THROTTLE_MS
    ) {
      return;
    }
    if (this.lastEmitTimes.size >= CommunityGateway.MAX_EMIT_CACHE_SIZE) {
      this.pruneEmitCache(now);
    }
    this.lastEmitTimes.set(throttleKey, now);

    const room = courseId
      ? `course_${String(courseId).trim()}`
      : this.resolveCommunityRoom(post, true);
    if (room) {
      this.server.to(room).emit('post_created', post);
    }
  }

  emitStoryCreated(story: any) {
    const room = this.resolveCommunityRoom(story, true);
    if (room) {
      this.server.to(room).emit('story_created', story);
    }
  }

  emitCommentAdded(postId: string, comment: any, targetRoom?: string) {
    const room =
      targetRoom ||
      this.resolveCommunityRoom(comment, false) ||
      `post_${postId}`;
    this.server.to(room).emit(`post_${postId}_comments`, {
      action: 'added',
      comment,
    });
  }

  emitReaction(entityId: string, reaction: any, targetRoom?: string) {
    const room =
      targetRoom ||
      this.resolveCommunityRoom(reaction, false) ||
      `entity_${entityId}`;
    this.server.to(room).emit(`entity_${entityId}_reaction`, reaction);
  }

  emitNotification(userId: string, notification: any) {
    this.server.to(`user_${userId}`).emit('new_notification', notification);
  }
}
