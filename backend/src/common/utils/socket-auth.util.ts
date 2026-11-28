import type { JwtService } from '@nestjs/jwt';
import type { Model } from 'mongoose';
import type { Server, Socket } from 'socket.io';
import type { SessionRevocationEvent } from '../events/session-revocation.bus';

export interface SocketAuthResult {
  userId: string;
  deviceId?: string;
  payload: Record<string, any>;
}

export async function verifyAndValidateSocketUser(params: {
  client: Socket;
  token: string;
  jwtService: JwtService;
  userModel?: Model<any>;
}): Promise<SocketAuthResult | null> {
  const { client, token, jwtService, userModel } = params;
  if (!token || typeof token !== 'string') {
    return null;
  }

  let payload: Record<string, any>;
  try {
    payload = jwtService.verify(token, { algorithms: ['HS256'] });
  } catch {
    return null;
  }

  if (payload?.tokenType && payload.tokenType !== 'access') {
    return null;
  }

  const rawUserId =
    payload?.userId || payload?._id || payload?.id || payload?.sub;
  if (!rawUserId) {
    return null;
  }
  const userId = String(rawUserId);
  const deviceId = payload?.deviceId ? String(payload.deviceId) : undefined;

  if (userModel && typeof userModel.findById === 'function') {
    const query: any = userModel.findById(userId);
    const user: any =
      typeof query?.select === 'function'
        ? await query.select('account_Status devices').lean()
        : await query;

    if (!user) {
      return null;
    }
    if (
      user.account_Status?.isBlocked ||
      user.account_Status?.isDeleted ||
      user.account_Status?.isActive === false
    ) {
      return null;
    }

    if (deviceId && Array.isArray(user.devices)) {
      const activeDevice = user.devices.find(
        (d: any) => String(d?.deviceId) === deviceId,
      );
      if (!activeDevice) {
        return null;
      }
      if (
        activeDevice.refreshTokenExpiry &&
        new Date(activeDevice.refreshTokenExpiry).getTime() <= Date.now()
      ) {
        return null;
      }
    }
  }

  client.data.user = payload;
  client.data.userId = userId;
  if (deviceId) {
    client.data.deviceId = deviceId;
  }

  return { userId, deviceId, payload };
}

export function disconnectRevokedSockets(
  server: Server | undefined,
  event: SessionRevocationEvent,
): void {
  const socketsMap = (server as any)?.sockets?.sockets;
  if (!socketsMap || typeof socketsMap.values !== 'function') {
    return;
  }

  for (const socket of socketsMap.values()) {
    const sockUserId = socket?.data?.userId ? String(socket.data.userId) : '';
    if (sockUserId !== event.userId) {
      continue;
    }
    if (event.deviceId) {
      const sockDeviceId = socket?.data?.deviceId
        ? String(socket.data.deviceId)
        : '';
      if (sockDeviceId !== event.deviceId) {
        continue;
      }
    }
    try {
      socket.disconnect(true);
    } catch {
      // Ignore disconnect errors on already-closing sockets
    }
  }
}
