# Implementation Audit — Asset Management Dashboard

**Date:** 2026-12-25  
**Scope:** Phases 1–8 Production Readiness, Security, Persistent Storage, Cloud Deployment, Testing, and Documentation  
**Repository:** `Asset-Management-Dashboard` (branch `main`, no commits yet; all files currently untracked)

---

## 1. Current Project Architecture

| Layer | Technology | Entry / Location |
|---|---|---|
| Frontend | React 16.13.1, Create React App (`react-scripts` 4.0.1), Material-UI v4, React Router v5, Leaflet, React-PDF | `frontend/` |
| Backend | Node.js (local environment `v24.11.1`, npm `11.6.2`), Express 4.17.1, Mongoose 5.10.19, MongoDB Driver 3.6.2, Redis 3.1.0, Multer 1.4.2, Swagger UI Express 4.1.4 | `backend/` |
| Database | MongoDB (Atlas planned; multi-document transactions used on asset/assembly/shipment writes, requiring a replica set) | `backend/models/` |
| Cache | Optional Redis (`redis` v3.x callback API wrapped with `util.promisify`) | `backend/cache/` |
| File Storage | Local Multer disk storage under `backend/public/uploads/` (5 existing sample files present) | `backend/routes/attachments.routes.js` |
| API Docs | OpenAPI 3.0.3 served at `/api-docs` | `backend/documentation/` |

### Existing Work Verified
- Git repository initialized on `main` with remote `origin` pointing to `https://github.com/sankalp-tripath12/Asset-Management-Dashboard.git`. Zero commits exist yet.
- `backend/package.json` already contains `start`, `run`, `dev`, `test`, and `engines` (`node >=18.18.0`, `npm >=9.0.0`).
- `backend/node_modules/` is installed. `frontend/node_modules/` and root `node_modules/` are not yet installed.
- `backend/server.js` already includes `DB_URL` validation, multi-origin CORS, optional Redis initialization, `/health`, `/ready`, MongoDB connection prior to listen, and basic graceful shutdown.
- `backend/sample.env` and `frontend/sample.env` exist with placeholder values only. No real `.env` files exist in the repository.

---

## 2. Findings by Category

### A. Configuration & Deployment Incompatibilities
1. **`.gitignore` gaps:** Only ignores `.env`; does not ignore `.env.*` (e.g. `.env.local`, `.env.production`), `frontend/build/`, `backend/tmp/`, or `coverage/`. Must explicitly keep `sample.env` and `.env.example` tracked.
2. **Backend environment validation:** `backend/server.js` validates `DB_URL`, but does not validate auth secrets (`JWT_SECRET`, `AUTH_ENCRYPTION_KEY`) or storage configuration.
3. **Graceful shutdown:** `server.close()` is not awaited before disconnecting MongoDB/Redis; no shutdown timeout fallback exists; no `unhandledRejection` / `uncaughtException` handlers exist.
4. **Redis cache helper bugs (`backend/cache/cache.js`):**
   - Module-level `clearCache()` references `mongo?.buildCacheKeyFromQuery` instead of `mUtil?.buildCacheKeyFromQuery`.
   - `allKeys.filter(...)` throws if `prom?.keys('*')` returns `undefined`.
   - `JSON.parse(item)` on Redis keys throws if any non-JSON key exists in Redis.
   - `backend/cache/utils.js` computes `cacheTime` at require time before `dotenv.config()` if imported early.
5. **No deployment manifests:** Missing `render.yaml` and `frontend/vercel.json` (SPA routing fallback).
6. **Node.js v24 + CRA 4 / Webpack 4 compatibility:** Local environment runs Node.js `v24.11.1`, which uses OpenSSL 3 and breaks Webpack 4 MD4 hashing unless `NODE_OPTIONS=--openssl-legacy-provider` is used during build/start/test.

### B. Critical & High Security Vulnerabilities
1. **Plaintext passwords (`backend/models/employee.model.js`, `backend/routes/auth.routes.js`):**
   - Passwords stored and compared in plaintext (`user.password === req.body.password`).
   - `GET /auth/:user` exposes `passwordLength`.
   - `backend/sample_data/sampleEmployee.data.js` contains plaintext `"password1"`.
2. **Hardcoded cryptographic secret & static IV (`backend/auth.utils.js`):**
   - Hardcoded `secretKey = 'naJwEpJ6HeUJQ8pCmd4KB3jDXgSzpkhb'`.
   - Single module-level `iv = crypto.randomBytes(16)` reused across every encryption call.
   - Uses unauthenticated `aes-256-ctr` instead of authenticated encryption (`aes-256-gcm`).
3. **No real token expiration or auth middleware:**
   - Auth relies solely on an encrypted JSON object `{ employeeId }` sent in `req.body.user`.
   - Most routes (including `GET` endpoints, `attachments`, `PUT /*/load`, `PUT /assets/assembly/schema`) have no authentication or authorization checks.
   - No rate limiting on `POST /auth/login`.
   - No HTTP security headers (`helmet`) or query sanitization.
4. **Route-level bugs & security issues:**
   - `backend/routes/employees.routes.js`:
     - `PATCH /:employeeId` sends `401` when `username.employeeId !== employeeId` **without `return`**, falling through and executing `Employee.updateOne` anyway.
     - Spreads `{ ...req.body }` directly into `Employee.updateOne` (mass assignment, can overwrite `employeeId` or store plaintext `password`).
     - `PUT /load` uses unawaited `sampleEmployees.forEach(async ...)` and stores `birthDate` override incorrectly.
   - `backend/routes/locations.routes.js`:
     - Calls `decodeURI(req.query.type)` outside `try` and without checking if `type` is defined or valid URI encoding (turns `undefined` into `"undefined"` and crashes on malformed `%` sequences).
   - `backend/routes/events.routes.js`:
     - `PUT /load` uses unawaited `sampleEvents.forEach(async ...)`.
     - `GET /:serial` `catch (err)` only calls `console.log(err)` and never sends a response (hangs the request).
     - No protection on `PUT /load` in production.
   - `backend/routes/customers.routes.js`:
     - `PUT /load` uses unawaited `sampleCustomers.forEach(async ...)`.
     - `GET /` error message copy-pasted from sample-data loader.
   - `backend/routes/attachments.routes.js`:
     - No authentication or authorization on upload, download, listing, or delete.
     - No MIME type / extension validation (allows arbitrary file uploads).
     - Path traversal risk on `GET /:uuid` (`fs.readFile(\`public/uploads/${uuid}\`)` with unsanitized param).
     - Ephemeral local disk storage unsuitable for Render.
     - Orphaned files left on disk if shipment update fails or shipment not found.
   - `backend/routes/auth.routes.js`:
     - `GET /:user` calls `res.status(500)` without `.json()` / `.send()` in `catch` (hangs request).
     - Missing `try/catch` in `POST /login`.
     - Account enumeration (`404 no_user_found` vs `403 incorrect_password`).
   - `backend/routes/shipments.routes.js`:
     - `PUT /load` uses undefined variable `item` inside `sampleShipment.map(shipment => ({ ...item, ... }))` (guaranteed `ReferenceError`) and checks `item["shipFrom"]` for `shipTo`.
     - `POST /` line 552: `[].push(...)` returns `1` (number) instead of an array, causing `parents[key].map is not a function` crash when overriding assemblies.
     - `POST /` and `PATCH /` `allowedUpdates` / `ObjectId` casting lack input validation.
   - `backend/routes/assets.routes.js`:
     - `GET /` `decodeURI` and `JSON.parse` on `req.query.exclude` lack safe guards; `Object.keys(assemblySchema)` throws if `assemblySchema` is `null`.
     - `GET /assembly/schema` calls `decodeURI(req.query.type)` unconditionally and `schema.length` can throw when `schema` is `null`.
     - `POST /` and `PATCH /` lack field validation and `sort_by` allowlisting.
     - Duplicate `checkedOut` field in `backend/models/asset.model.js`.
     - `PUT /assembly/schema` has double `await await`.
   - `backend/routes/assemblies.routes.js`:
     - Misleading error message copy-pasted from locations.
   - **NoSQL / regex / sort injection:** Unvalidated `req.query.sort_by`, raw query filter keys passed straight into `$match` across `assets`, `events`, `shipments`.

### C. Frontend Findings
- **Hardcoded localhost URLs:** None found in `frontend/src/` (only in `serviceWorker.js` host check comments/logic). All API calls already use `process.env.REACT_APP_API_URL`.
- **No centralized API client:** `fetch()` calls are scattered across ~25+ files without shared auth headers, error handling, or trailing-slash normalization.
- **Auth header omission:** Frontend stores `{ uniqueId, firstName, lastName }` in `localStorage` under `'user'` and passes `req.body.user` only on mutations. Does not send `Authorization: Bearer <token>`.
- **Attachment preview/download:** `FilePreview.jsx` and `downloads.utils.ts` fetch `${REACT_APP_API_URL}/attachments/${file.link}` without authentication headers.
- **`AccountDetails.jsx`:** Password fields are plain text inputs (not `type="password"`), and `setEmployee(emp => ({ ...emp, ...data }))` leaks `user` / plaintext `password` into component state.
- **Tests:** `frontend/src/App.test.js` and `frontend/src/test/front.test.js` are trivial `expect(true).toEqual(true)` placeholders. `backend/test/back.test.js` is a trivial placeholder assertion.
- **Duplicate Leaflet CSS:** `frontend/public/index.html` includes the Leaflet `<link>` tag twice.

### D. Dependency Vulnerability Audit (`backend`)
Total: **53 vulnerabilities** (4 low, 13 moderate, 29 high, 7 critical).

Direct vulnerable packages:
- **Critical:** `mongodb@3.6.2`, `mongoose@5.10.19` (fix requires major upgrades to Mongoose 7/8 + MongoDB driver 5/6+, which breaks `mongoose-fuzzy-searching` and Mongoose 5 APIs like `useNewUrlParser`, `nModified`, `updateOne` return shape).
- **High:** `express@4.17.1`, `body-parser@1.19.0`, `multer@1.4.2`, `redis@3.1.0`, `mocha@8.1.3`, `forever@3.0.4` (devDep), `mongoose-fuzzy-searching@2.0.2`.
- **Moderate:** `nodemon@2.0.7` (devDep), `swagger-ui-express@4.1.4`, `uuidv4@6.2.6`.

Non-breaking targeted upgrades should be evaluated carefully in Phase 7 without running `npm audit fix --force`.

---

## 3. Remediation Plan (Phases 2–8)
1. **Phase 2:** Harden `backend/server.js`, `backend/cache/`, and `.gitignore`; add `backend/config/env.js`.
2. **Phase 3:** Add `bcryptjs`, `jsonwebtoken`, `helmet`, `express-rate-limit`; refactor `auth.utils.js` to AES-256-GCM; create `auth.middleware.js`; fix route-level bugs and enforce auth/authorization/validation across all routes.
3. **Phase 4:** Implement persistent storage service (`backend/services/storage.service.js`) supporting Cloudinary, S3-compatible storage (AWS S3 / R2 / etc.), and safe local/memory test adapter; update `attachments.routes.js` with strict validation, auth, and consistent delete/rollback behavior.
4. **Phase 5:** Add centralized `frontend/src/utils/api.js`, update auth/login/account/attachment/mutation flows to use Bearer tokens and handle errors cleanly, fix `AccountDetails.jsx` password input types and duplicate Leaflet CSS, verify CRA production build with Node 24 OpenSSL compatibility.
5. **Phase 6:** Add `render.yaml`, `frontend/vercel.json`, update `backend/sample.env` and `frontend/sample.env`, verify Mongoose Atlas connection settings and indexes.
6. **Phase 7:** Add meaningful backend & frontend tests, run targeted safe dependency remediation, execute full test/build/audit verification.
7. **Phase 8:** Update `README.md` and create/update `docs/deployment_guide.md`, `docs/security_review.md`, `docs/testing_report.md`, `docs/implementation_progress.md`; final git status/diff check.
