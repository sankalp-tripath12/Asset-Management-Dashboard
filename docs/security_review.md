# Security Review — Asset Management Dashboard

**Date:** 2026-12-26  
**Scope:** Backend API, authentication, authorization, cryptography, file storage, frontend auth handling, and dependency audit

---

## 1. Vulnerabilities Found & Remediated

| Area | Original Vulnerability | Remediation Applied |
|---|---|---|
| Password storage | Plaintext password storage and comparison (`user.password === req.body.password`) | Implemented `bcryptjs` hashing (cost 10), `select: false` on `Employee.password`, timing-safe legacy plaintext comparison with transparent auto-upgrade to bcrypt on successful login. |
| Password length leak | `GET /auth/:user` returned actual `passwordLength` | Replaced with fixed display mask (`passwordLength: 8`) and excluded `password` from queries. |
| Cryptography | Hardcoded secret key (`naJwEpJ6HeUJQ8pCmd4KB3jDXgSzpkhb`), static module-level IV reused across calls, unauthenticated `aes-256-ctr` | Upgraded `backend/auth.utils.js` to `aes-256-gcm` with unique 12-byte random IV per call, GCM auth tag verification, and env-managed `AUTH_ENCRYPTION_KEY` (ephemeral random key in dev only). Legacy CTR decryption disabled unless `LEGACY_ENCRYPTION_KEY` is explicitly configured. |
| Authentication | No token expiration, no Bearer JWT middleware, unauthenticated read/write/attachment endpoints | Added signed HS256 JWT issuance/verification (`jsonwebtoken`, default `24h` expiry), `backend/middleware/auth.middleware.js`, and enforced `requireAuth` across all resource and attachment routes (keeping `/health`, `/ready`, `/api-docs`, and `/auth/login` accessible). |
| Account enumeration | `POST /auth/login` returned `404` for unknown user vs `403` for wrong password | Unified to `401 Invalid username/email or password`. |
| Brute-force protection | No rate limiting on login | Added `express-rate-limit` on `POST /auth/login` (default 20 requests / 15 min / IP, `trust proxy` enabled in production). |
| Authorization bypass | `PATCH /employees/:employeeId` sent `401` without `return`, falling through to `Employee.updateOne` | Added immediate `return res.status(403)...` and allowlisted editable fields (`username`, `email`, `password`, `firstName`, `lastName`, `jobTitle`) to block mass assignment. |
| Account profile access | `GET /auth/:user` lacked caller verification and hung on error | Enforced `requireAuth` + caller `employeeId === requestedEmployeeId` check (`403`), and returned safe JSON errors in `catch`. |
| Sample-data loaders | Unprotected `PUT /*/load` and `PUT /assets/assembly/schema` routes; unawaited `forEach(async ...)` | Protected with `requireAuth` + `requireSampleLoadAllowed` (blocked with `403` in production unless `ALLOW_SAMPLE_DATA_LOAD=true`), replaced unawaited `forEach` with `Promise.all`, hashed sample employee passwords. |
| File storage & path traversal | Unauthenticated attachment upload/download/delete, arbitrary file types, unsanitized path interpolation into `public/uploads/${uuid}` | Migrated to `multer.memoryStorage()` + persistent object storage adapter (Cloudinary / S3-compatible / dev-only safe local / memory test). Added strict extension + MIME allowlist, 15 MB & 10-file limits, filename sanitization, path traversal checks, `X-Content-Type-Options: nosniff`, authentication (`Bearer` JWT or 5-min scoped `?token=`), and rollback/cleanup on DB errors. |
| Injection & input validation | Unvalidated `sort_by`, raw query filter keys passed to `$match`, unvalidated `ObjectId`, malformed `decodeURI` crashes | Added `backend/utils/validation.utils.js` with `safeDecodeURI`, `sanitizeSortBy`, `isSafeFilterKey`, `isValidObjectId`, bounded pagination (`max 100`), range creation cap (`500`), and password strength checks (min 8 chars). |
| HTTP headers & error leakage | Default Express `X-Powered-By`, no security headers, inconsistent error responses | Added `helmet`, disabled `x-powered-by`, strict multi-origin CORS, explicit JSON payload limits (`10mb`), safe `400`/`413`/`500` JSON handlers without leaking stack traces. |
| Frontend secret/password handling | Password fields rendered as plaintext inputs; `AccountDetails.jsx` merged submitted password into state | Changed inputs to `type="password"`, stripped password/user from local state merge, centralized Bearer token attachment via `frontend/src/utils/api.js` (including authenticated Blob preview/download in `FilePreview.jsx` and `downloads.utils.ts`). |

---

## 2. Dependency Audit Summary

### Backend (`backend/`)
- **Original upstream:** 53 vulnerabilities (4 low, 13 moderate, 29 high, 7 critical)
- **After non-breaking `npm audit fix`:** 35 vulnerabilities (1 low, 11 moderate, 17 high, 6 critical) / 16 production-only (`--omit=dev`)
- **After safe dependency cleanup (`uuidv4` removed, `forever` removed, `mocha` moved to `devDependencies`, `nodemon` → `2.0.22`):**
  - **Total:** **17 vulnerabilities** (1 low, 2 moderate, 12 high, 2 critical) — **68% reduction** from original 53
  - **Production-only (`npm audit --omit=dev`):** **8 vulnerabilities** (0 low, 2 moderate, 4 high, 2 critical) — **50% reduction** from 16
- **Fixed directly:** `express` (4.17.1 → 4.22.3), `body-parser` (1.19.0 → 1.20.9), `proxy-addr` (critical → 2.0.8), `qs`, `send`, `serve-static`, `path-to-regexp`, `cookie`, `swagger-ui-express` (4.1.6 → 4.6.3), `swagger-ui-dist`, `redis` (3.1.0 → 3.1.2), `normalize-url`, `nodemon` (2.0.7 → 2.0.22), plus removal of unused `uuidv4` (and `uuid`) and unused `forever` (12 vulns incl. 4 critical), and relocation of `mocha` to `devDependencies`.

#### Complete Remaining Backend Vulnerability Breakdown (17 total: 8 prod + 9 dev/test)
| Package | Severity | Classification | Prod Affected | Exploitability in This App | Recommended Remediation |
|---|---|---|---|---|---|
| `mongodb` (3.7.4) | critical | direct-prod | Yes | **Low–Moderate** (requires compromised DNS SRV record or event-listener logging of auth events; not exposed to user-controlled connection strings) | Migrate to Mongoose 8 / MongoDB driver 6+ |
| `mongoose` (5.10.19) | critical | direct-prod | Yes | **Low–Moderate** (mitigated by strict field allowlists, `isSafeFilterKey` blocking `$`/`.`, and `isValidObjectId` checks) | Migrate to Mongoose 8+ (breaking query/return-shape updates) |
| `mongoose-fuzzy-searching` (2.0.2) | high | direct-prod | Yes | Transitive dependency on `mongoose@5` | Replace with MongoDB Atlas Search or indexed `$regex`/text search during Mongoose 8 migration |
| `mpath`, `mquery` | moderate | transitive (via `mongoose`) | Yes | **Low** (mitigated by filter key & `sort_by` allowlists) | Resolved with `mongoose` 8+ upgrade |
| `multer` (1.4.4) | high | direct-prod | Yes | **Moderate** (mitigated by `requireAuth`, `memoryStorage`, 15 MB / 10-file caps, and strict MIME + extension allowlists) | Upgrade to Multer 2.x after multipart regression testing |
| `busboy`, `dicer` | high | transitive (via `multer`) | Yes | Transitive multipart parser risk behind `requireAuth` | Resolved with `multer` 2.x upgrade |
| `mocha` (8.4.0) | high | direct-dev | No (test-only) | Not installed or executed in `--omit=dev` production | Upgrade Mocha major version in future dev maintenance |
| `js-yaml`, `minimatch`, `nanoid`, `serialize-javascript` | high | transitive (via `mocha`) | No (test-only) | Test-only | Resolved with Mocha upgrade |
| `diff` | low | transitive (via `mocha`) | No (test-only) | Test-only | Resolved with Mocha upgrade |
| `nodemon` (2.0.22), `simple-update-notifier`, `semver` | high/moderate | direct-dev / transitive (via `nodemon`) | No (dev-only) | Local dev watcher only; Render runs `node server.js` | Upgrade `nodemon` to `3.x` when convenient |

### Frontend (`frontend/`)
- **Current audit:** 229 vulnerabilities (6 low, 124 moderate, 71 high, 28 critical)
- **Production-flagged (`--omit=dev`):** 228 (because `react-scripts` and `@testing-library/jest-dom` are placed in `dependencies` upstream)
- **Direct vulnerable packages (7):**
  - `lodash` (critical — pulled via `react-file-viewer`; fix requires breaking change)
  - `react-scripts` (high — build-time toolchain only; NOT shipped to browser runtime; fix requires `5.0.1` or Vite migration)
  - `react-pdf` (high — client PDF viewer; mitigated partially by authenticated Blob loading & strict server upload allowlist; fix requires `11.x`)
  - `react-file-viewer` (high — client previewer; only previews authenticated allowlisted files; fix requires breaking downgrade/replacement)
  - `@testing-library/jest-dom` (high — test-only; fix requires `8.x`)
  - `jszip` (moderate — used client-side for downloading shipment attachment zips; fix requires `3.10.x`)
  - `coveralls` (moderate — CI/coverage-only, no fix available)
- **Future migration plan:** Migrate frontend from CRA 4 + React 16 to Vite + React 18+ (replacing `react-file-viewer` and upgrading `react-pdf` + `jszip`) as a dedicated separate project so UI/routes remain verified.

---

## 3. Remaining Risks & Recommendations
1. **Legacy plaintext password migration:** Once all existing user records have been upgraded to bcrypt, set `ALLOW_LEGACY_PLAINTEXT_PASSWORDS=false` in production.
2. **Role-based access control (RBAC):** The upstream app does not define roles (all employees are equal peers except for self-only profile editing). If admin-only operations are needed in the future, add a `role` field to `Employee`.
3. **Major framework upgrades (future roadmap):**
   - Migrate backend from Mongoose 5 / MongoDB driver 3 to Mongoose 8 / MongoDB driver 6 and remove `mongoose-fuzzy-searching`.
   - Upgrade `multer` to 2.x once tested across upload flows.
   - Migrate frontend from `react-scripts@4.0.1` to Vite + React 18+ to clear build-time vulnerabilities and remove `--openssl-legacy-provider`.
4. **External storage credentials:** Live Cloudinary or S3 credentials must be configured in Render before production attachment uploads will succeed.
5. **Sample `backend/sample_data/sampleEmployee.data.js`:** Still contains placeholder password `"password1"` strictly for non-production sample loading (`PUT /employees/load` hashes it with bcrypt before saving). Never load sample data into production.
