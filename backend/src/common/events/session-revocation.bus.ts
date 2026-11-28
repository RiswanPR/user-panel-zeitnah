import { EventEmitter } from 'events';

export interface SessionRevocationEvent {
  userId: string;
  deviceId?: string;
  reason: string;
}

const SESSION_REVOKED_EVENT = 'session:revoked';
const sessionRevocationBus = new EventEmitter();
sessionRevocationBus.setMaxListeners(50);

export function emitSessionRevoked(event: SessionRevocationEvent): void {
  if (!event?.userId) return;
  sessionRevocationBus.emit(SESSION_REVOKED_EVENT, {
    userId: String(event.userId),
    deviceId: event.deviceId ? String(event.deviceId) : undefined,
    reason: event.reason,
  } satisfies SessionRevocationEvent);
}

export function onSessionRevoked(
  listener: (event: SessionRevocationEvent) => void,
): () => void {
  sessionRevocationBus.on(SESSION_REVOKED_EVENT, listener);
  return () => {
    sessionRevocationBus.off(SESSION_REVOKED_EVENT, listener);
  };
}
