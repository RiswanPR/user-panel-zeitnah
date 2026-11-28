import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { Express } from 'express';

import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { corsOriginDelegate } from './config/cors.config';
import { getTrustProxyConfig } from './config/proxy.config';
import { csrfOriginMiddleware } from './common/middleware/csrf-origin.middleware';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  // TRUST PROXY (explicit boundary from proxy.config.ts, never unconditional `true`)
  const expressApp = app.getHttpAdapter().getInstance() as Express;
  expressApp.set('trust proxy', getTrustProxyConfig());

  // BOUND JSON/URLENCODED BODY PAYLOAD SIZE LIMIT (uploads use streaming multipart)
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ limit: '2mb', extended: true }));

  // COOKIE PARSER
  app.use(cookieParser());

  // CSRF ORIGIN / CUSTOM HEADER GUARD FOR COOKIE-AUTH MUTATIONS
  app.use(csrfOriginMiddleware);

  // GLOBAL PREFIX (exclude .well-known for native Android & iOS verification)
  app.setGlobalPrefix('api', {
    exclude: [
      '.well-known/assetlinks.json',
      '.well-known/apple-app-site-association',
    ],
  });

  // HELMET SECURITY
  app.use(
    helmet({
      crossOriginResourcePolicy: false,
      frameguard: { action: 'sameorigin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: {
        maxAge: 31536000,
        includeSubDomains: true,
      },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          frameAncestors: ["'self'"],
          frameSrc: [
            "'self'",
            'https://player.vdocipher.com',
            'https://*.vdocipher.com',
          ],
          imgSrc: [
            "'self'",
            'data:',
            'blob:',
            'https://*.amazonaws.com',
            'https://*.vdocipher.com',
            'https://cdn01.vdocipher.com',
          ],
          mediaSrc: [
            "'self'",
            'blob:',
            'https://*.amazonaws.com',
            'https://*.vdocipher.com',
          ],
          connectSrc: [
            "'self'",
            'wss:',
            'https://*.amazonaws.com',
            'https://player.vdocipher.com',
            'https://*.vdocipher.com',
          ],
          fontSrc: ["'self'", 'https:', 'data:'],
          scriptSrc: ["'self'"],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", 'https:', "'unsafe-inline'"],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: [],
        },
      },
    }),
  );

  // GLOBAL VALIDATION
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // GLOBAL EXCEPTION FILTER
  app.useGlobalFilters(new GlobalExceptionFilter());

  // SWAGGER (disabled in production unless explicitly enabled for internal audit)
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.ENABLE_SWAGGER_DOCS === 'true'
  ) {
    const config = new DocumentBuilder()
      .setTitle('Zeitnah LMS Platform API')
      .setDescription('Zeitnah LMS Platform API documentation')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  // CORS ALLOWLIST (Web + Capacitor Native Mobile + Local Dev)
  app.enableCors({
    origin: corsOriginDelegate,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-correlation-id',
      'Idempotency-Key',
      'idempotency-key',
      'X-Idempotency-Key',
      'x-idempotency-key',
      'X-Requested-With',
      'x-requested-with',
      'X-CSRF-Token',
      'x-csrf-token',
    ],
  });

  // PORT
  const PORT = process.env.PORT || 3000;

  await app.listen(PORT, '0.0.0.0');

  console.log(`🚀 Server running on port ${PORT}`);
}

void bootstrap();
