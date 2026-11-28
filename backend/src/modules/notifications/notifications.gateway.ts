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
import { Logger, Optional, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { socketCorsConfig } from '../../config/cors.config';
import { User, UserDocument } from '../auth/schemas/user.schema';
import { onSessionRevoked } from '../../common/events/session-revocation.bus';
import {
  verifyAndValidateSocketUser,
  disconnectRevokedSockets,
} from '../../common/utils/socket-auth.util';

@WebSocketGateway({
  cors: socketCorsConfig,
  namespace: '/notifications',
  path: '/api/socket.io/',
})
export class NotificationsGateway
  implements
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  private readonly logger = new Logger(NotificationsGateway.name);

  @WebSocketServer()
  server!: Server;

  // Track connected users (userId -> set of socket IDs)
  private userSockets: Map<string, Set<string>> = new Map();
  private unsubscribeRevocation?: () => void;

  constructor(
    private readonly jwtService: JwtService,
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
      const token =
        client.handshake.auth?.token ||
        client.handshake.headers?.authorization?.split(' ')[1] ||
        client.handshake.query?.token;

      if (!token || typeof token !== 'string') {
        this.logger.warn(
          `Rejected unauthenticated notification socket connection: ${client.id}`,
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
          `Invalid or revoked session for notification socket: ${client.id}`,
        );
        client.disconnect();
        return;
      }
      const userId = authResult.userId;

      if (!this.userSockets.has(userId as string)) {
        this.userSockets.set(userId as string, new Set());
      }
      this.userSockets.get(userId as string)?.add(client.id);

      // Join personal room for targeted notification broadcasts
      await client.join(`user_${userId}`);
      this.logger.log(
        `User connected to notification socket: ${userId} (${client.id})`,
      );
    } catch (err) {
      this.logger.warn(
        `JWT verification failed for notification socket ${client.id}: ${err.message}`,
      );
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket) {
    const userId = client.data?.userId;
    if (userId && this.userSockets.has(userId as string)) {
      this.userSockets.get(userId as string)?.delete(client.id);
      if (this.userSockets.get(userId as string)?.size === 0) {
        this.userSockets.delete(userId as string);
      }
      this.logger.log(
        `User disconnected from notification socket: ${userId} (${client.id})`,
      );
    }
  }

  // Method to send a notification to a specific verified user
  sendNotificationToUser(userId: string, notification: any) {
    this.server.to(`user_${userId}`).emit('notification', notification);
  }

  // Method to broadcast to everyone
  broadcastAnnouncement(announcement: any) {
    this.server.emit('announcement', announcement);
  }

  // Get active connected user IDs
  getConnectedUserIds(): string[] {
    return Array.from(this.userSockets.keys());
  }

  @SubscribeMessage('markAsRead')
  handleMarkAsRead(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { notificationId: string },
  ) {
    const userId = client.data?.userId;
    if (userId && payload?.notificationId) {
      this.server
        .to(`user_${userId}`)
        .emit('notificationRead', payload.notificationId);
    }
  }
}
