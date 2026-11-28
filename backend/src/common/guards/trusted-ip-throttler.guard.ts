import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { getTrustedClientIp } from '../../config/proxy.config';

@Injectable()
export class TrustedIpThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const trustedIp = getTrustedClientIp(req as any);
    if (trustedIp && trustedIp !== 'unknown') {
      return trustedIp;
    }
    return req?.ip || 'unknown';
  }
}
