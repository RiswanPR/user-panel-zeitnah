import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MANIFEST_PATH = 'zeitnah-drm-recovery/release-manifest.json';
const LOCKFILES = ['frontend/package-lock.json', 'backend/package-lock.json'];
const REQUIRED_ENV_NAMES = [
  'VDOCIPHER_API_SECRET',
  'MONGO_URL',
  'MONGO_DB_NAME',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
];

const INCLUDED_PHOENIX_SOURCE_FILES = [
  'backend/src/modules/courses/courses.service.ts',
  'backend/src/modules/redis/redis.service.ts',
  'frontend/package.json',
  'frontend/src/components/classroom/CurriculumSidebar.jsx',
  'frontend/src/components/classroom/LearningHeader.jsx',
  'frontend/src/components/classroom/VideoStage.jsx',
  'frontend/src/pages/courses/ClassView.jsx',
  'frontend/src/utils/playbackLifecycle.mjs',
  'frontend/src/utils/playbackTelemetry.mjs',
];

const EXCLUDED_WORKSPACE_CHANGES = [
  'frontend/src/components/courses/CourseHero.jsx',
  'frontend/src/components/navigation/MainNavbar.jsx',
  'frontend/src/context/AuthContext.tsx',
  'frontend/src/services/api.ts',
  'frontend/src/services/authRetry.mjs',
  'frontend/src/utils/authRetry.test.mjs',
  'docs/ui-ux-audit/',
];

const FORBIDDEN_ARTIFACT_PATTERNS = [
  /^\.env($|\.)/i,
  /\.pem$/i,
  /\.key$/i,
  /id_rsa/i,
  /(^|[._-])(secret|secrets|credentials?|auth-tokens?)(\.(json|ya?ml|env|txt))?$/i,
];

const hash = (filePath) => createHash('sha256').update(readFileSync(filePath)).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

export function collectArtifactHashes(rootDir, baseRoot = '.') {
  const result = {};
  const absRoot = baseRoot === '.' ? rootDir : path.join(baseRoot, rootDir);
  function visit(relDir) {
    const absDir = baseRoot === '.' ? relDir : path.join(baseRoot, relDir);
    for (const entry of readdirSync(absDir).sort()) {
      const relPath = `${relDir}/${entry}`;
      const absPath = baseRoot === '.' ? relPath : path.join(baseRoot, relPath);
      if (statSync(absPath).isDirectory()) {
        visit(relPath);
      } else {
        result[relPath] = hash(absPath);
      }
    }
  }
  if (!existsSync(absRoot)) {
    throw new Error(`Missing build directory: ${absRoot}`);
  }
  visit(rootDir);
  if (!Object.keys(result).length) {
    throw new Error(`Empty build directory: ${absRoot}`);
  }
  return result;
}

export function computeSourceInputFingerprint(baseRoot = '.') {
  const digests = {};
  for (const relPath of INCLUDED_PHOENIX_SOURCE_FILES) {
    const absPath = baseRoot === '.' ? relPath : path.join(baseRoot, relPath);
    if (!existsSync(absPath)) {
      throw new Error(`Missing candidate source file: ${absPath}`);
    }
    digests[relPath] = hash(absPath);
  }
  return {
    digest: createHash('sha256').update(JSON.stringify(digests)).digest('hex'),
    files: digests,
  };
}

export function buildReleaseManifest({ candidateRoot = '.' } = {}) {
  const frontend = collectArtifactHashes('frontend/dist', candidateRoot);
  const backend = collectArtifactHashes('backend/dist', candidateRoot);
  const identifier = (files) =>
    createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const sourceFingerprint = computeSourceInputFingerprint(candidateRoot);
  const isolated = candidateRoot !== '.';

  return {
    commit: git('rev-parse', 'HEAD'),
    branch: git('branch', '--show-current'),
    dirty: Boolean(git('status', '--porcelain')),
    candidateIsolated: isolated,
    candidateRoot,
    generatedAt: new Date().toISOString(),
    frontendId: identifier(frontend),
    backendId: identifier(backend),
    compatibility: 'phoenix-playback-v1',
    sourceInputFingerprint: sourceFingerprint.digest,
    sourceInputFiles: sourceFingerprint.files,
    includedChanges: INCLUDED_PHOENIX_SOURCE_FILES,
    excludedWorkspaceChanges: EXCLUDED_WORKSPACE_CHANGES,
    lockfiles: Object.fromEntries(
      LOCKFILES.map((p) => [
        p,
        hash(candidateRoot === '.' ? p : path.join(candidateRoot, p)),
      ]),
    ),
    requiredEnvironmentNames: REQUIRED_ENV_NAMES,
    artifacts: { frontend, backend },
  };
}

export function verifyReleaseManifest(manifestPath = MANIFEST_PATH) {
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest missing: ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const baseRoot = manifest.candidateRoot || '.';
  const identifier = (files) =>
    createHash('sha256').update(JSON.stringify(files)).digest('hex');

  for (const [lockfile, expectedHash] of Object.entries(manifest.lockfiles || {})) {
    const absLock = baseRoot === '.' ? lockfile : path.join(baseRoot, lockfile);
    if (!existsSync(absLock) || hash(absLock) !== expectedHash) {
      throw new Error(`Lockfile hash mismatch for ${lockfile}`);
    }
  }

  for (const [group, files] of Object.entries(manifest.artifacts || {})) {
    const entries = Object.entries(files || {});
    if (!entries.length) {
      throw new Error(`Empty artifact inventory for ${group}`);
    }
    for (const [filePath, expectedHash] of entries) {
      for (const pattern of FORBIDDEN_ARTIFACT_PATTERNS) {
        if (pattern.test(path.basename(filePath))) {
          throw new Error(`Sensitive file forbidden in manifest: ${filePath}`);
        }
      }
      const absPath = baseRoot === '.' ? filePath : path.join(baseRoot, filePath);
      if (!existsSync(absPath) || hash(absPath) !== expectedHash) {
        throw new Error(`Artifact mismatch for ${filePath}`);
      }
    }
  }

  if (manifest.sourceInputFingerprint && manifest.sourceInputFiles) {
    const recomputed = createHash('sha256')
      .update(JSON.stringify(manifest.sourceInputFiles))
      .digest('hex');
    if (recomputed !== manifest.sourceInputFingerprint) {
      throw new Error('sourceInputFingerprint mismatch');
    }
  }

  if (identifier(manifest.artifacts.frontend) !== manifest.frontendId) {
    throw new Error('frontendId digest mismatch');
  }
  if (identifier(manifest.artifacts.backend) !== manifest.backendId) {
    throw new Error('backendId digest mismatch');
  }

  return {
    ok: true,
    candidateIsolated: Boolean(manifest.candidateIsolated),
    candidateRoot: baseRoot,
    frontendCount: Object.keys(manifest.artifacts.frontend).length,
    backendCount: Object.keys(manifest.artifacts.backend).length,
    compatibility: manifest.compatibility,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--verify')) {
    const summary = verifyReleaseManifest();
    console.log(
      `Manifest verified: isolated=${summary.candidateIsolated} root=${summary.candidateRoot} compatibility=${summary.compatibility} frontend=${summary.frontendCount} backend=${summary.backendCount}`,
    );
  } else {
    const rootArgIdx = process.argv.indexOf('--candidate');
    const candidateRoot =
      rootArgIdx !== -1 && process.argv[rootArgIdx + 1]
        ? process.argv[rootArgIdx + 1]
        : '.';
    const manifest = buildReleaseManifest({ candidateRoot });
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(
      `Manifest generated: isolated=${manifest.candidateIsolated} root=${candidateRoot} dirty=${manifest.dirty}`,
    );
  }
}
