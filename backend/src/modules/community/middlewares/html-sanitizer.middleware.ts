import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import sanitizeHtml from 'sanitize-html';

const SANITIZED_KEYS = new Set([
  'content',
  'text',
  'description',
  'title',
  'caption',
  'bio',
  'summary',
]);

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: sanitizeHtml.defaults.allowedTags.filter((tag) => tag !== 'img'),
  allowedAttributes: {
    a: ['href', 'name', 'target', 'rel'],
    '*': ['class'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: {
    a: ['http', 'https', 'mailto'],
  },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }, true),
  },
};

@Injectable()
export class HtmlSanitizerMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    if (req.body && typeof req.body === 'object') {
      this.sanitizeValue(req.body, 0);
    }
    next();
  }

  private sanitizeValue(node: any, depth: number): void {
    if (!node || typeof node !== 'object' || depth > 10) {
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === 'object') {
          this.sanitizeValue(item, depth + 1);
        }
      }
      return;
    }

    for (const key of Object.keys(node)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      const value = node[key];
      if (typeof value === 'string') {
        if (SANITIZED_KEYS.has(key)) {
          node[key] = sanitizeHtml(value, SANITIZE_OPTIONS);
        }
      } else if (value && typeof value === 'object') {
        this.sanitizeValue(value, depth + 1);
      }
    }
  }
}
