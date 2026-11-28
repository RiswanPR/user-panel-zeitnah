import {
  Injectable,
  Logger,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { S3Service } from '../../common/aws/s3.service';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';

const execFilePromise = promisify(execFile);

@Injectable()
export class HlsService {
  private readonly logger = new Logger(HlsService.name);
  private readonly activeConversions = new Set<string>();

  constructor(
    private s3Service: S3Service,
    private signedUrlService: SignedUrlService,
  ) {}

  /**
   * Checks whether FFmpeg is available on the system.
   */
  async isFfmpegAvailable(): Promise<boolean> {
    try {
      await execFilePromise('ffmpeg', ['-version']);
      return true;
    } catch {
      return false;
    }
  }

  public normalizeObjectKey(rawKey: string): string {
    let clean = String(rawKey || '').trim();
    if (!clean) return '';

    clean = clean.replace(/^s3:\/\/[^/]+\//i, '');
    if (/^https?:\/\//i.test(clean)) {
      try {
        const parsed = new URL(clean);
        clean = parsed.pathname;
      } catch {
        // Keep string if malformed URL
      }
    }
    return clean.replace(/^\/+/, '');
  }

  /**
   * Convert an existing MP4 file in S3 to HLS format and upload back to S3.
   * Uses file-based streaming to ensure multi-GB videos never load into Node.js heap.
   */
  async convertVideoToHls(
    objectKey: string,
  ): Promise<{ success: boolean; hlsPath?: string; error?: any }> {
    const normalizedKey = this.normalizeObjectKey(objectKey);
    if (!normalizedKey) {
      return { success: false, error: 'Invalid video object key' };
    }

    // 0. Concurrency and FFmpeg pre-checks
    if (this.activeConversions.has(normalizedKey)) {
      this.logger.warn(`Conversion already in progress for ${normalizedKey}`);
      return {
        success: false,
        error: 'A conversion job is already in progress for this video',
      };
    }

    const ffmpegReady = await this.isFfmpegAvailable();
    if (!ffmpegReady) {
      this.logger.error('FFmpeg is not installed or not available in PATH');
      return {
        success: false,
        error: 'FFmpeg is not installed on the server',
      };
    }

    this.activeConversions.add(normalizedKey);
    this.logger.log(`Starting HLS conversion for ${normalizedKey}`);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hls-'));
    const inputFilePath = path.join(tempDir, 'input.mp4');
    const outputDir = path.join(tempDir, 'output');
    fs.mkdirSync(outputDir, { recursive: true });

    try {
      // 1. Download from S3 via streaming pipeline (Zero heap buffering)
      this.logger.log(`Downloading ${normalizedKey} to ${inputFilePath}`);
      const command = new GetObjectCommand({
        Bucket: this.s3Service.bucketName,
        Key: normalizedKey,
      });
      const response = await this.s3Service.s3Client.send(command);

      if (!response.Body) {
        throw new Error('Empty body from S3');
      }

      const writeStream = fs.createWriteStream(inputFilePath);
      if (typeof (response.Body as any).pipe === 'function') {
        await pipeline(response.Body as any, writeStream);
      } else if (
        typeof (response.Body as any).transformToWebStream === 'function'
      ) {
        const webStream = (response.Body as any).transformToWebStream();
        await pipeline(Readable.fromWeb(webStream), writeStream);
      } else {
        await pipeline(Readable.from(response.Body as any), writeStream);
      }

      // 2. Convert to HLS using FFmpeg
      this.logger.log(`Converting ${inputFilePath} to HLS`);
      const lastDotIdx = normalizedKey.lastIndexOf('.');
      const lastSlashIdx = normalizedKey.lastIndexOf('/');
      const hlsPrefix =
        lastDotIdx > lastSlashIdx
          ? normalizedKey.substring(0, lastDotIdx)
          : normalizedKey;
      const m3u8Filename = 'playlist.m3u8';
      const outputM3u8Path = path.join(outputDir, m3u8Filename);

      await execFilePromise(
        'ffmpeg',
        [
          '-i',
          inputFilePath,
          '-profile:v',
          'baseline',
          '-level',
          '3.0',
          '-s',
          '1280x720',
          '-start_number',
          '0',
          '-hls_time',
          '10',
          '-hls_list_size',
          '0',
          '-f',
          'hls',
          outputM3u8Path,
        ],
        { maxBuffer: 50 * 1024 * 1024 },
      );
      this.logger.log(`HLS conversion completed in ${outputDir}`);

      // 3. Upload all generated files back to S3 via streams (Zero heap buffering)
      const files = fs.readdirSync(outputDir);
      for (const file of files) {
        const filePath = path.join(outputDir, file);
        const s3Key = `hls/${hlsPrefix}/${file}`;

        let contentType = 'application/octet-stream';
        if (file.endsWith('.m3u8')) {
          contentType = 'application/vnd.apple.mpegurl';
        } else if (file.endsWith('.ts')) {
          contentType = 'video/MP2T';
        }

        const putCommand = new PutObjectCommand({
          Bucket: this.s3Service.bucketName,
          Key: s3Key,
          Body: fs.createReadStream(filePath),
          ContentType: contentType,
        });

        await this.s3Service.s3Client.send(putCommand);
        this.logger.log(`Uploaded ${file} to ${s3Key}`);
      }

      // 4. Cleanup
      fs.rmSync(tempDir, { recursive: true, force: true });

      return { success: true, hlsPath: `hls/${hlsPrefix}/${m3u8Filename}` };
    } catch (error) {
      this.logger.error(`Error converting ${objectKey} to HLS`, error);
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (e) {}
      return { success: false, error };
    } finally {
      this.activeConversions.delete(normalizedKey);
    }
  }

  private resolvePlaylistChildKey(folderPrefix: string, uri: string): string {
    const cleanUri = uri.trim();
    if (!cleanUri || cleanUri.includes('\0') || cleanUri.includes('\\')) {
      throw new BadRequestException('Invalid playlist child path');
    }

    let decoded = cleanUri;
    try {
      decoded = decodeURIComponent(cleanUri);
    } catch {
      throw new BadRequestException('Malformed playlist child path');
    }

    if (
      decoded.includes('\0') ||
      decoded.includes('\\') ||
      /^[a-z][a-z0-9+.-]*:/i.test(cleanUri) ||
      /^[a-z][a-z0-9+.-]*:/i.test(decoded)
    ) {
      throw new BadRequestException('Unsupported external or scheme playlist URI');
    }

    const strippedLead = decoded.replace(/^\/+/, '');
    const resolved = decoded.startsWith('/')
      ? path.posix.normalize(strippedLead)
      : path.posix.normalize(folderPrefix + strippedLead);

    if (
      !resolved ||
      resolved === '.' ||
      resolved === '..' ||
      resolved.startsWith('../') ||
      resolved.includes('/../') ||
      (folderPrefix && !resolved.startsWith(folderPrefix))
    ) {
      throw new BadRequestException('Playlist URI escapes course media prefix');
    }

    return resolved;
  }

  private isPlaylistManifestPath(target: string): boolean {
    return String(target || '')
      .split('?')[0]
      .trim()
      .toLowerCase()
      .endsWith('.m3u8');
  }

  /**
   * Fetches the m3u8 playlist from S3, parses it, and replaces segment/key/variant URIs
   * with dynamically generated S3 Signed URLs (or proxied backend playlist URLs for variant .m3u8 manifests).
   */
  async getSecurePlaylist(
    objectKey: string,
    options?: { rewriteVariantPlaylistUrl?: (childKey: string) => string },
  ): Promise<string> {
    try {
      const normalizedKey = this.normalizeObjectKey(objectKey);
      if (!this.isPlaylistManifestPath(normalizedKey)) {
        throw new BadRequestException(
          'Requested video target is not an HLS playlist',
        );
      }

      const command = new GetObjectCommand({
        Bucket: this.s3Service.bucketName,
        Key: normalizedKey,
      });
      const response = await this.s3Service.s3Client.send(command);

      if (!response.Body) {
        throw new NotFoundException('Playlist not found');
      }

      const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
      if (
        typeof response.ContentLength === 'number' &&
        response.ContentLength > MAX_MANIFEST_BYTES
      ) {
        throw new BadRequestException(
          'HLS playlist manifest exceeds size limit',
        );
      }

      const playlistContent = await response.Body.transformToString();
      const lines = playlistContent.split('\n');
      const folderPrefix = normalizedKey.substring(
        0,
        normalizedKey.lastIndexOf('/') + 1,
      );

      const signOrProxyChild = async (childKey: string) => {
        if (
          options?.rewriteVariantPlaylistUrl &&
          this.isPlaylistManifestPath(childKey) &&
          !/^https?:\/\//i.test(childKey)
        ) {
          return options.rewriteVariantPlaylistUrl(childKey);
        }
        return this.signedUrlService.generateSignedVideoUrl(childKey, 86400);
      };

      const signedLines = await Promise.all(
        lines.map(async (line) => {
          const trimmed = line.trim();
          if (!trimmed) {
            return line;
          }

          // Sign URI="..." attributes in tags such as #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA
          if (trimmed.startsWith('#')) {
            const matches = Array.from(line.matchAll(/URI="([^"]+)"/gi));
            if (matches.length === 0) {
              return line;
            }
            let rewritten = '';
            let lastIndex = 0;
            for (const match of matches) {
              const matchIndex = match.index ?? 0;
              const rawUri = match[1];
              rewritten += line.slice(lastIndex, matchIndex);
              if (rawUri) {
                const targetKey = this.resolvePlaylistChildKey(
                  folderPrefix,
                  rawUri,
                );
                const signedUri = await signOrProxyChild(targetKey);
                rewritten += `URI="${signedUri}"`;
              } else {
                rewritten += match[0];
              }
              lastIndex = matchIndex + match[0].length;
            }
            rewritten += line.slice(lastIndex);
            return rewritten;
          }

          // Sign media segments (.ts, .m4s, .mp4, .aac) or route variant manifests (.m3u8) back through playlist signer
          const childKey = this.resolvePlaylistChildKey(folderPrefix, trimmed);
          return signOrProxyChild(childKey);
        }),
      );

      return signedLines.join('\n');
    } catch (error: any) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      if (
        error?.name === 'NoSuchKey' ||
        error?.Code === 'NoSuchKey' ||
        error?.$metadata?.httpStatusCode === 404
      ) {
        throw new NotFoundException('Playlist not found');
      }
      this.logger.error(
        `Error generating secure playlist for ${objectKey}`,
        error,
      );
      throw new InternalServerErrorException(
        'Failed to generate secure playlist',
      );
    }
  }
}
