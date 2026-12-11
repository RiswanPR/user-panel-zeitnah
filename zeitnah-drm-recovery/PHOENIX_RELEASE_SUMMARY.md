# Project Phoenix — Public Release Summary (`phoenix-playback-v1`)

- **Production Release Identifier:** `phoenix-20261211T125443Z`
- **Compatibility Identifier:** `phoenix-playback-v1`
- **Base Commit:** `03ae43bd293529d923b5120d725a828e9114003b`
- **Verified Source Input Fingerprint:** `3201570fc748e408855e41937eb4ca0aea840e114262b1bc12864a9f62eaba73`
- **Deployed Artifact Identifiers:**
  - Frontend (`287` files): `b12e35dfc1ca1966b8cba24fd6db13f1827777ae909ce0ee6deb5fcbc0e5ee22`
  - Backend (`864` files): `a04aa484dcd1659cf132b3739b7f5c7b891cd43daedcc94ce21a1d875cce93c7`

## Included Changes
- **Backend:** Typed `playbackAvailability` additive response contract, bounded provider request handling, sanitized `[Playback]` lifecycle logging with opaque attempt UUIDs, and privacy-safe Redis logging (`courses.service.ts`, `redis.service.ts`).
- **Frontend:** Explicit classroom playback lifecycle state machine (`playbackLifecycle.mjs`), verified media-advancement gating for `Playing` and saved progress, bounded in-memory telemetry (`playbackTelemetry.mjs`), bounded retries with cooldown feedback and request cancellation on lesson switch/unmount, LMS-controlled unavailable overlay, and `test:web` script (`ClassView.jsx`, `VideoStage.jsx`, `LearningHeader.jsx`, `CurriculumSidebar.jsx`, `frontend/package.json`).
- **Tests & Tooling:** Backend course unit specs, frontend web playback lifecycle/telemetry/acceptance tests, Playwright lifecycle & responsive UI specs, and `scripts/release-manifest.mjs`.
