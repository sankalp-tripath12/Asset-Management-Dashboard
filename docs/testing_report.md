# Testing Report — Asset Management Dashboard

**Date:** 2026-12-26  
**Environment:** macOS, Node.js `v24.11.1`, npm `11.6.2`

---

## 1. Automated Test & Build Results

| Check | Command | Status | Summary |
|---|---|---|---|
| Backend test suite | `cd backend && npm test -- --exit` | PASS | **39 passing (712ms)**, 0 failures, 0 deprecation warnings |
| Backend JS syntax check | `find backend -name "*.js" -not -path "./node_modules/*" -exec node --check {} \;` | PASS | `ALL BACKEND JS SYNTAX OK` |
| Backend startup fail-safe (missing `DB_URL`) | `node backend/server.js` with `DB_URL=""` | PASS | Exited with code `1` and logged `ERROR: DB_URL is missing from environment variables.` |
| Backend startup fail-safe (prod missing secrets) | `node backend/server.js` with `NODE_ENV=production` and empty `JWT_SECRET`/`AUTH_ENCRYPTION_KEY` | PASS | Exited with code `1` and logged explicit errors for both secrets |
| Frontend dependency install | `cd frontend && npm install --legacy-peer-deps` | PASS | Installed cleanly (added `typescript@^4.9.5`, `date-fns@^2.30.0`, and `postcss-safe-parser` → `postcss@8.2.15` override) |
| Frontend test suite | `cd frontend && npm test -- --watchAll=false` | PASS | **4/4 suites passed, 6/6 tests passed** |
| Frontend production build | `cd frontend && npm run build` | PASS | `Compiled successfully.` (`NODE_OPTIONS=--openssl-legacy-provider` now embedded in `frontend/package.json` scripts) |
| Backend dependency audit | `cd backend && npm audit` / `--omit=dev` | PARTIAL | Reduced from **53 → 35 → 17 total** (68% reduction) and **16 → 8 production-only** (50% reduction) without `--force` |
| Frontend dependency audit | `cd frontend && npm audit` | PARTIAL | **229 total / 228 `--omit=dev`** (legacy CRA 4 / Webpack 4 toolchain; no `--force` applied) |

---

## 2. Backend Test Coverage Details (`backend/test/back.test.js`)

The previous placeholder test (`assert.deepStrictEqual(testing, "Just testing")`) was replaced with 39 unit and HTTP integration tests:

- **Environment & Configuration (4 tests):** Missing `DB_URL`, missing production secrets, multi-origin CORS normalization, Redis-disabled config.
- **Cryptography & Password Hashing (6 tests):** AES-256-GCM random IV uniqueness & roundtrip, tamper detection, rejection of unauthenticated legacy payloads without env key, bcrypt hash/verify, legacy plaintext migration flag, JWT and scoped attachment token verification.
- **Validation Utilities (3 tests):** `safeDecodeURI` handling of `undefined`/malformed input, `sort_by` allowlist & operator-key blocking, `ObjectId` / pagination / password strength validation.
- **Persistent Storage Service (4 tests):** Memory adapter upload/get/delete lifecycle, path traversal rejection on local adapter, missing Cloudinary/S3 credential reporting, production block on local ephemeral disk storage.
- **HTTP Server & Route Security Integration via `supertest` (11 tests):**
  - `GET /health` returns 200 OK with security headers and no `X-Powered-By`.
  - `GET /ready` returns 503 when MongoDB is disconnected.
  - CORS allows configured origins and omits header for disallowed origins.
  - Unknown routes return 404 JSON; malformed JSON returns 400 safe JSON.
  - `POST /auth/login` rejects empty credentials with 400.
  - All 21 protected resource, attachment, and `/load` endpoints reject unauthenticated requests with 401.
  - `PATCH /employees/:employeeId` returns 403 and does **not** call `Employee.updateOne` when targeting another employee.
  - `GET /locations?type=%E0%A4%A` returns 400 instead of crashing.
  - Sample-data `/load` routes return 403 in `NODE_ENV=production`.
  - Disallowed file upload (`.exe` / `application/x-msdownload`) rejected with 400.
  - Expired JWT tokens rejected with 401.
- **Authentication, Authorization & Migration Flows — Mocked DB (5 tests):**
  - Successful `POST /auth/login` with bcrypt user (omits password, returns JWT & GCM `uniqueId`).
  - Successful `POST /auth/login` with legacy plaintext password auto-upgrades stored password to bcrypt.
  - Uniform `401` for unknown user and wrong password (prevents enumeration).
  - `GET /auth/:user` returns masked profile (`passwordLength: 8`, no `password`) for self and `403` for another user.
  - `PATCH /employees/:employeeId` hashes new password with bcrypt and ignores disallowed fields (`employeeId`, `user`).
- **Route Correctness, Async Loads & Attachment Lifecycle — Mocked DB (5 tests):**
  - `GET /locations` rejects invalid `type` with `400` and returns valid filtered results.
  - `PUT /events/load` awaits all async saves before sending `200`.
  - `PUT /shipments/load` runs cleanly without `ReferenceError: item is not defined`.
  - Full attachment lifecycle (`404` on missing shipment before upload → upload PDF → `401` unauth download → `200` auth download with `nosniff` → `200` scoped `?token=` download → `200` delete clearing DB & storage).
  - Rollback of uploaded storage object if DB update fails.
- **Cache Helper Safety (1 test):**
  - Safe no-op behavior when `redisClient` is `null` or `cacheEnabled=false`, including `clearCache()`.

---

## 3. Frontend Test & Build Notes
- Added [api.test.js](../frontend/src/test/api.test.js) covering `getApiBaseUrl`, `apiUrl`, `getAuthToken`, `getAuthHeaders`, and `apiFetch` Bearer attachment (omitting token on `/auth/login`).
- Fixed `FilePreview.jsx` `useEffect` dependency loop by storing `onFailure` in a `useRef`.
- Fixed `apiFetch` TDZ ordering bug (reading `url` before using it in the login skip check).
- Updated `frontend/package.json` `start`, `build`, and `test` scripts to include `NODE_OPTIONS=--openssl-legacy-provider` so plain `npm run build` works directly on Node 18+/20+/24+.
- Existing [Search.test.js](../frontend/src/test/Search.test.js) passes.
- Two legacy placeholder tests (`App.test.js`, `front.test.js`) remain intact and passing.
- **Build compatibility fixes required for Node.js v24 + CRA 4.0.1:**
  1. Installed missing `typescript` devDependency (npm resolved `4.9.5`).
  2. Installed missing `date-fns@^2.16.1` peer dependency required by `@date-io/date-fns`.
  3. Added scoped `overrides` entry (`postcss-safe-parser -> postcss@8.2.15`) to fix `ERR_PACKAGE_PATH_NOT_EXPORTED` on `./lib/tokenize`.
  4. Used `NODE_OPTIONS=--openssl-legacy-provider` for OpenSSL 3 / Webpack 4 compatibility (configured in `frontend/vercel.json`).
- **Known non-blocking warning:** `@typescript-eslint/typescript-estree` warns that TypeScript `4.9.5` is newer than its officially supported `<4.2.0` range. Build and tests both succeed.

---

## 4. Live External Integration Results (MongoDB Atlas + Cloudinary)
Executed against the live backend on `http://localhost:4000` with temporary records (all cleaned up afterward; zero real business records touched):

- **MongoDB Atlas connectivity:** PASS (`readyState=1`)
- **`GET /health`:** PASS (`HTTP 200`, `cache: "disabled"`)
- **`GET /ready`:** PASS (`HTTP 200`, `database: "connected"`)
- **Cloudinary API ping:** PASS (`status=ok`)
- **Live PDF upload (`POST /attachments/shipment/:key`):** PASS (`HTTP 200`)
- **Cloudinary folder verification:** PASS (`inFolder=true` under `asset-management-attachments/`, `resource_type: 'raw'`, `type: 'authenticated'`, `bytes=74`)
- **MongoDB metadata verification:** PASS (`storageProvider: 'cloudinary'`, `storageKey` inside `asset-management-attachments/`, HTTPS `storageUrl`)
- **Unauthorized download rejection:** PASS (`HTTP 401`)
- **Authenticated download (`GET /attachments/:uuid`):** PASS (`HTTP 200`, exact byte match, `X-Content-Type-Options: nosniff`)
- **Delete & verification:** PASS (`DELETE HTTP 200`, MongoDB remaining=`0`, Cloudinary lookup returned `HTTP 404`)
- **Temp test-data cleanup:** PASS (`leftoverShip=0`, `leftoverLoc=0`)

Still pending post-deployment smoke tests:
- Live MongoDB Atlas multi-document transactions across Assets, Assemblies, and Shipments on deployed Render service.
- Live login with a real Atlas employee document (including automatic bcrypt upgrade of any legacy plaintext record).
- Live Redis caching mode (`ENABLE_CACHE=true`, currently disabled by design).
