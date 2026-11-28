import { Module } from '@nestjs/common';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginHistoryModule } from '../login-history/login-history.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';

import { MongooseModule } from '@nestjs/mongoose';

import { User, UserSchema } from './schemas/user.schema';

import { JwtStrategy } from '../strategies/jwt.strategy';
import type { StringValue } from 'ms';
import { resolveJwtSecrets } from './jwt-secrets.util';

import { UsernameModule } from '../profile/services/username.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AwsModule } from '../../common/aws/aws.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: User.name,
        schema: UserSchema,
      },
    ]),

    PassportModule,

    JwtModule.registerAsync({
      useFactory: () => {
        const { accessSecret } = resolveJwtSecrets();
        return {
          secret: accessSecret,
          signOptions: {
            algorithm: 'HS256',
            expiresIn: (process.env.JWT_ACCESS_EXPIRES_IN ||
              '15m') as StringValue,
          },
          verifyOptions: {
            algorithms: ['HS256'],
          },
        };
      },
    }),
    LoginHistoryModule,
    AuditLogsModule,
    UsernameModule,
    NotificationsModule,
    AwsModule,
  ],

  controllers: [AuthController],

  providers: [AuthService, JwtStrategy],

  exports: [JwtModule, PassportModule],
})
export class AuthModule {}
