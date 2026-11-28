import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Optional } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';
import { socketCorsConfig } from '../../../config/cors.config';
import { CoursesService } from '../../courses/courses.service';

@WebSocketGateway({
  cors: socketCorsConfig,
  namespace: '/community',
  path: '/api/socket.io/',
})
export class CommunityGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private static readonly MAX_EMIT_CACHE_SIZE = 1000;
  private static readonly EMIT_THROTTLE_MS = 1000;
  private static readonly EMIT_TTL_MS = 10000;

  constructor(
    private readonly jwtService: JwtService,
    @Optional() private readonly coursesService?: CoursesService,
  ) {}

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

      const payload = this.jwtService.verify(token);
      if (payload?.tokenType && payload.tokenType !== 'access') {
        client.disconnect();
        return;
      }

      const userId =
        payload?.userId || payload?._id || payload?.id || payload?.sub;
      if (!userId) {
        client.disconnect();
        return;
      }

      client.data.user = payload;
      client.data.userId = String(userId);

      // Join user's personal room for direct notifications
      await client.join(`user_${String(userId)}`);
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

    if (courseId) {
      this.server.to(`course_${courseId}`).emit('post_created', post);
    } else {
      this.server.emit('post_created', post); // Public feed broadcast
    }
  }

  emitStoryCreated(story: any) {
    this.server.emit('story_created', story);
  }

  emitCommentAdded(postId: string, comment: any) {
    this.server.emit(`post_${postId}_comments`, { action: 'added', comment });
  }

  emitReaction(entityId: string, reaction: any) {
    this.server.emit(`entity_${entityId}_reaction`, reaction);
  }

  emitNotification(userId: string, notification: any) {
    this.server.to(`user_${userId}`).emit('new_notification', notification);
  }
}
