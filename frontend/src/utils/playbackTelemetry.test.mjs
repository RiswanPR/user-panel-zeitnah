import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPlaybackTelemetry,
  readPlaybackDiagnostics,
  clearPlaybackDiagnostics,
} from './playbackTelemetry.mjs';

test('attempt telemetry preserves order, bounds output and cancels', () => {
  const output = [];
  let time = 0;
  const recorder = createPlaybackTelemetry(
    '12345678-1234-1234-1234-123456789abc',
    (e) => output.push(e),
    () => time,
  );
  recorder.record('playback_requested');
  recorder.record('authorization_completed');
  recorder.record('credentials_received');
  recorder.record('credentials_received');
  time = 42;
  recorder.record('playback_started', 99);
  recorder.record('https://secret?otp=secret');
  recorder.cancel();
  recorder.record('playback_failed');
  assert.deepEqual(
    output.map((e) => e.event),
    [
      'playback_requested',
      'authorization_completed',
      'credentials_received',
      'playback_started',
    ],
  );
  assert.equal(output[3].elapsedMs, 42);
  assert.equal(output[3].retryCount, 3);
  assert.ok(!JSON.stringify(output).includes('secret'));
});

test('untrusted correlation identifiers never enter telemetry', () => {
  const output = [];
  createPlaybackTelemetry('email@example.com', (e) => output.push(e)).record(
    'playback_started',
  );
  createPlaybackTelemetry('------------------------------------', (e) =>
    output.push(e),
  ).record('playback_started');
  assert.deepEqual(output, []);
});

test('diagnostic ring buffer bounds to 64 frozen sanitized events', () => {
  clearPlaybackDiagnostics();
  for (let i = 0; i < 70; i += 1) {
    const suffix = String(i).padStart(12, '0');
    const recorder = createPlaybackTelemetry(`12345678-1234-1234-1234-${suffix}`);
    recorder.record('playback_requested', i);
  }
  const snapshot = readPlaybackDiagnostics();
  assert.equal(snapshot.length, 64);
  assert.equal(snapshot[0].attemptId, '12345678-1234-1234-1234-000000000006');
  assert.equal(snapshot[63].retryCount, 3);
});
