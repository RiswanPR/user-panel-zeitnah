import { BadRequestException } from '@nestjs/common';

export interface UploadRule {
  canonicalExt: string;
  allowedExts: string[];
  matchesMagicBytes: (buf: Buffer) => boolean;
}

const hasPrefix = (buf: Buffer, bytes: number[], offset = 0): boolean => {
  if (!buf || buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false;
  }
  return true;
};

const hasAscii = (buf: Buffer, text: string, offset = 0): boolean => {
  if (!buf || buf.length < offset + text.length) return false;
  return buf.subarray(offset, offset + text.length).toString('ascii') === text;
};

const DANGEROUS_EXTENSIONS = new Set([
  'html',
  'htm',
  'xhtml',
  'svg',
  'svgz',
  'xml',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'php',
  'phtml',
  'asp',
  'aspx',
  'jsp',
  'py',
  'rb',
  'pl',
  'sh',
  'bash',
  'zsh',
  'bat',
  'cmd',
  'ps1',
  'exe',
  'dll',
  'msi',
  'com',
  'scr',
  'jar',
  'war',
  'swf',
  'hta',
  'vbs',
]);

const ACTIVE_MARKUP_RE =
  /^\s*(?:<\?xml[\s\S]{0,200})?(?:<!doctype\s+html|<html\b|<svg\b|<script\b)/i;

export const UPLOAD_RULES: Record<string, UploadRule> = {
  'image/jpeg': {
    canonicalExt: 'jpg',
    allowedExts: ['jpg', 'jpeg', 'jpe'],
    matchesMagicBytes: (buf) => hasPrefix(buf, [0xff, 0xd8, 0xff]),
  },
  'image/png': {
    canonicalExt: 'png',
    allowedExts: ['png'],
    matchesMagicBytes: (buf) =>
      hasPrefix(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  'image/webp': {
    canonicalExt: 'webp',
    allowedExts: ['webp'],
    matchesMagicBytes: (buf) =>
      hasAscii(buf, 'RIFF', 0) && hasAscii(buf, 'WEBP', 8),
  },
  'image/gif': {
    canonicalExt: 'gif',
    allowedExts: ['gif'],
    matchesMagicBytes: (buf) =>
      hasAscii(buf, 'GIF87a', 0) || hasAscii(buf, 'GIF89a', 0),
  },
  'application/pdf': {
    canonicalExt: 'pdf',
    allowedExts: ['pdf'],
    matchesMagicBytes: (buf) => hasAscii(buf, '%PDF-', 0),
  },
  'application/zip': {
    canonicalExt: 'zip',
    allowedExts: ['zip'],
    matchesMagicBytes: (buf) =>
      hasPrefix(buf, [0x50, 0x4b, 0x03, 0x04]) ||
      hasPrefix(buf, [0x50, 0x4b, 0x05, 0x06]),
  },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    canonicalExt: 'docx',
    allowedExts: ['docx'],
    matchesMagicBytes: (buf) => hasPrefix(buf, [0x50, 0x4b, 0x03, 0x04]),
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    canonicalExt: 'xlsx',
    allowedExts: ['xlsx'],
    matchesMagicBytes: (buf) => hasPrefix(buf, [0x50, 0x4b, 0x03, 0x04]),
  },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    canonicalExt: 'pptx',
    allowedExts: ['pptx'],
    matchesMagicBytes: (buf) => hasPrefix(buf, [0x50, 0x4b, 0x03, 0x04]),
  },
  'audio/mpeg': {
    canonicalExt: 'mp3',
    allowedExts: ['mp3'],
    matchesMagicBytes: (buf) =>
      hasAscii(buf, 'ID3', 0) ||
      (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0),
  },
  'audio/wav': {
    canonicalExt: 'wav',
    allowedExts: ['wav'],
    matchesMagicBytes: (buf) =>
      hasAscii(buf, 'RIFF', 0) && hasAscii(buf, 'WAVE', 8),
  },
  'audio/ogg': {
    canonicalExt: 'ogg',
    allowedExts: ['ogg', 'oga'],
    matchesMagicBytes: (buf) => hasAscii(buf, 'OggS', 0),
  },
  'video/mp4': {
    canonicalExt: 'mp4',
    allowedExts: ['mp4', 'm4v'],
    matchesMagicBytes: (buf) => hasAscii(buf, 'ftyp', 4),
  },
  'audio/mp4': {
    canonicalExt: 'm4a',
    allowedExts: ['m4a', 'mp4'],
    matchesMagicBytes: (buf) => hasAscii(buf, 'ftyp', 4),
  },
  'video/webm': {
    canonicalExt: 'webm',
    allowedExts: ['webm'],
    matchesMagicBytes: (buf) => hasPrefix(buf, [0x1a, 0x45, 0xdf, 0xa3]),
  },
  'audio/webm': {
    canonicalExt: 'weba',
    allowedExts: ['weba', 'webm'],
    matchesMagicBytes: (buf) => hasPrefix(buf, [0x1a, 0x45, 0xdf, 0xa3]),
  },
  'text/plain': {
    canonicalExt: 'txt',
    allowedExts: ['txt', 'log', 'md'],
    matchesMagicBytes: (buf) => !buf.subarray(0, 512).includes(0x00),
  },
  'text/csv': {
    canonicalExt: 'csv',
    allowedExts: ['csv'],
    matchesMagicBytes: (buf) => !buf.subarray(0, 512).includes(0x00),
  },
};

export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const IMAGE_OR_PDF_MIME_TYPES = [...IMAGE_MIME_TYPES, 'application/pdf'];
export const PDF_MIME_TYPES = ['application/pdf'];
export const MESSAGING_ATTACHMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'audio/mp4',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'text/plain',
  'text/csv',
];

export interface ValidatedUpload {
  mimeType: string;
  safeExtension: string;
  sanitizedOriginalName: string;
}

export function sanitizeFilename(name: string): string {
  const base = String(name || 'file')
    .replace(/[/\\]/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  return base || 'file';
}

export function validateUploadedFile(
  file: Express.Multer.File | undefined,
  options: {
    allowedMimeTypes: string[];
    maxBytes: number;
    label?: string;
  },
): ValidatedUpload {
  const label = options.label || 'Uploaded file';
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new BadRequestException(`${label} is required and must not be empty.`);
  }

  const size = typeof file.size === 'number' ? file.size : file.buffer.length;
  if (size > options.maxBytes || file.buffer.length > options.maxBytes) {
    const maxMb = Math.round((options.maxBytes / (1024 * 1024)) * 10) / 10;
    throw new BadRequestException(`${label} exceeds maximum limit of ${maxMb}MB.`);
  }

  const mime = String(file.mimetype || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (!options.allowedMimeTypes.includes(mime)) {
    throw new BadRequestException(`Unsupported ${label.toLowerCase()} type: ${mime || 'unknown'}.`);
  }

  const rule = UPLOAD_RULES[mime];
  if (!rule) {
    throw new BadRequestException(`Unsupported ${label.toLowerCase()} format.`);
  }

  const sanitizedName = sanitizeFilename(file.originalname || `upload.${rule.canonicalExt}`);
  const dotIdx = sanitizedName.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < sanitizedName.length - 1) {
    const ext = sanitizedName.slice(dotIdx + 1).toLowerCase();
    if (DANGEROUS_EXTENSIONS.has(ext) || !rule.allowedExts.includes(ext)) {
      throw new BadRequestException(
        `${label} extension '.${ext}' does not match allowed format (${mime}).`,
      );
    }
  }

  // Reject HTML / SVG / script signatures hidden inside any upload (including text/* or spoofed binary headers)
  const headText = file.buffer
    .subarray(0, 512)
    .toString('utf8')
    .split('\0')
    .join('');
  if (ACTIVE_MARKUP_RE.test(headText)) {
    throw new BadRequestException(
      `${label} contains disallowed active HTML/SVG/script content.`,
    );
  }

  if (!rule.matchesMagicBytes(file.buffer)) {
    throw new BadRequestException(
      `${label} binary content does not match declared MIME type (${mime}).`,
    );
  }

  return {
    mimeType: mime,
    safeExtension: rule.canonicalExt,
    sanitizedOriginalName: sanitizedName,
  };
}
