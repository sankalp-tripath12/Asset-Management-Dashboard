# Deployment Guide — Asset Management Dashboard

This guide covers the exact deployment architecture prepared in this repository:
- **Database:** MongoDB Atlas (replica set — required for multi-document transactions)
- **Backend API:** Render Web Service (`backend/`)
- **Frontend SPA:** Vercel (`frontend/`)
- **Redis Caching:** Disabled initially (`ENABLE_CACHE=false`)
- **File Storage:** Persistent external object storage (Cloudinary recommended, or S3-compatible storage)

---

## 1. MongoDB Atlas Setup

1. Create a MongoDB Atlas cluster (M0 free tier or higher). All Atlas clusters run as replica sets, which satisfies Mongoose transaction requirements used by `POST`/`PATCH` routes in Assets, Assemblies, and Shipments.
2. Create a dedicated database user with read/write access to your target database (e.g., `asset_management`).
3. Configure **Network Access** to allow connections from Render (or `0.0.0.0/0` temporarily while obtaining outbound IPs).
4. Copy the connection string:
   ```
   mongodb+srv://<USERNAME>:<PASSWORD>@<CLUSTER>.mongodb.net/asset_management?retryWrites=true&w=majority
   ```
5. Store this value ONLY in `backend/.env` (local) or Render's `DB_URL` environment variable. Never commit it.

---

## 2. Generate Production Security Secrets

Generate two independent random secrets locally:
```bash
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('AUTH_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

---

## 3. Persistent File Storage Setup

Render's local filesystem is ephemeral and local disk storage is disabled when `NODE_ENV=production` unless explicitly overridden. Choose one provider:

### Option A: Cloudinary (Default in `render.yaml`)
1. Create a Cloudinary account and retrieve your **Cloud Name**, **API Key**, and **API Secret**.
2. Set in Render:
   - `STORAGE_PROVIDER=cloudinary`
   - `CLOUDINARY_CLOUD_NAME=<your_cloud_name>`
   - `CLOUDINARY_API_KEY=<your_api_key>`
   - `CLOUDINARY_API_SECRET=<your_api_secret>`
   - Optional: `CLOUDINARY_FOLDER=asset-management-attachments`
3. Files are uploaded with `resource_type: 'raw'` and `type: 'authenticated'` so they cannot be accessed publicly without going through the authenticated backend API.

### Option B: S3-Compatible Object Storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO)
Set in Render:
- `STORAGE_PROVIDER=s3`
- `S3_BUCKET=<bucket_name>`
- `S3_REGION=<region>`
- `S3_ACCESS_KEY_ID=<access_key>`
- `S3_SECRET_ACCESS_KEY=<secret_key>`
- Optional: `S3_PREFIX=attachments`
- Optional (non-AWS providers): `S3_ENDPOINT=<endpoint_url>`, `S3_FORCE_PATH_STYLE=false`

---

## 4. Backend Deployment (Render)

A Blueprint file is provided at [render.yaml](../render.yaml). Alternatively, configure manually:

- **Root Directory:** `backend`
- **Build Command:** `npm install`
- **Start Command:** `npm start`
- **Health Check Path:** `/health`

### Required Environment Variables (Render)
| Variable | Example / Value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Enables strict env checks, proxy trust, disables sample data loaders and local disk storage |
| `DB_URL` | `mongodb+srv://...` | MongoDB Atlas connection string |
| `PORT` | `4000` (Render sets automatically) | HTTP listening port |
| `CORS_URL` | `https://your-app.vercel.app` | Comma-separated allowed frontend origins (no trailing slash) |
| `JWT_SECRET` | 64-char hex string | Required in production (min 16 chars) |
| `AUTH_ENCRYPTION_KEY` | 64-char hex string | Required in production (min 32 chars) |
| `STORAGE_PROVIDER` | `cloudinary` or `s3` | Persistent external object storage |
| `ENABLE_CACHE` | `false` | Redis disabled initially |
| `CACHE_MINUTES` | `60` | Cache TTL when Redis is enabled |
| `ALLOW_SAMPLE_DATA_LOAD` | `false` | Keep `false` in production |

### Optional Environment Variables
| Variable | Notes |
|---|---|
| `JWT_EXPIRES_IN` | Defaults to `24h` |
| `AUTH_RATE_LIMIT_MAX` | Max login attempts per 15 min per IP (default `20`) |
| `ALLOW_LEGACY_PLAINTEXT_PASSWORDS` | Set `false` after all legacy users have logged in and upgraded to bcrypt |
| `LEGACY_ENCRYPTION_KEY` | Only set temporarily if decrypting pre-migration AES-256-CTR payloads |
| `REDIS_CLIENT` | Required only when `ENABLE_CACHE=true` |
| `PRODUCTION_URL` | Sets the production server URL in Swagger UI (`/api-docs`) |

### Post-Deploy Backend Checks
1. `GET https://<your-backend>.onrender.com/health` → `200 OK` (`status: "OK"`, `cache: "disabled"`).
2. `GET https://<your-backend>.onrender.com/ready` → `200 OK` (`database: "connected"`).
3. `GET https://<your-backend>.onrender.com/api-docs` → Swagger UI loads.
4. `GET https://<your-backend>.onrender.com/assets` (without token) → `401 Unauthorized`.

---

## 5. Frontend Deployment (Vercel)

Configuration is provided in [frontend/vercel.json](../frontend/vercel.json):
- **Root Directory:** `frontend`
- **Install Command:** `npm install --legacy-peer-deps`
- **Build Command:** `NODE_OPTIONS=--openssl-legacy-provider CI=false npm run build`
- **Output Directory:** `build`
- **SPA Routing Fallback:** All routes rewrite to `/index.html` so direct navigation and browser refresh work for React Router paths.

### Required Environment Variable (Vercel)
| Variable | Value |
|---|---|
| `REACT_APP_API_URL` | `https://<your-backend>.onrender.com` (no trailing slash) |

> Do **NOT** place backend secrets (`DB_URL`, `JWT_SECRET`, `AUTH_ENCRYPTION_KEY`, storage keys) in Vercel. Every `REACT_APP_*` variable is embedded into the public JavaScript bundle.

---

## 6. Local vs. Production Environment Checklist

| Variable | Local Development | Production (Render / Vercel) |
|---|---|---|
| Backend URL | `http://localhost:4000` | `https://<your-backend>.onrender.com` |
| Frontend URL | `http://localhost:3000` | `https://<your-app>.vercel.app` |
| `DB_URL` (backend) | Local MongoDB replica set or dev Atlas URI | MongoDB Atlas replica set URI |
| `NODE_ENV` (backend) | `development` | `production` |
| `CORS_URL` (backend) | `http://localhost:3000` | `https://<your-app>.vercel.app` |
| `JWT_SECRET` (backend) | Optional (ephemeral random in dev) | **Required** (≥32 random chars) |
| `AUTH_ENCRYPTION_KEY` (backend) | Optional (ephemeral random in dev) | **Required** (≥32 chars or 64-char hex) |
| `ENABLE_CACHE` (backend) | `false` | `false` (enable only after provisioning Redis) |
| `ALLOW_SAMPLE_DATA_LOAD` (backend) | unset (`true` in dev) | `false` |
| `STORAGE_PROVIDER` (backend) | `local` | `cloudinary` **or** `s3` (not both) |
| Storage secrets (backend) | None needed for `local` | Either Cloudinary triplet or S3 vars |
| `REACT_APP_API_URL` (frontend) | `http://localhost:4000` | `https://<your-backend>.onrender.com` |

## 7. Production Readiness & Post-Deployment Checklist

- [x] Backend unit/integration tests passing (`39/39`)
- [x] Frontend unit tests passing (`4/4` suites, `6/6` tests)
- [x] Frontend production build passing (`npm run build` → `frontend/build/`)
- [x] `render.yaml` and `frontend/vercel.json` validated with zero hardcoded secrets
- [x] Safe backend dependency cleanup completed (`53 → 17` total, `8` prod-only)
- [ ] Provision MongoDB Atlas replica set, database user, and network access
- [ ] Provision Cloudinary account or S3-compatible bucket
- [ ] Generate and configure `JWT_SECRET` and `AUTH_ENCRYPTION_KEY` in Render
- [ ] Deploy Render (`backend/`) and verify `GET /health` (`200 OK`) and `GET /ready` (`200 READY`)
- [ ] Deploy Vercel (`frontend/`) with `REACT_APP_API_URL` set to Render URL (no trailing slash)
- [ ] Set `CORS_URL` on Render to match the exact Vercel URL
- [ ] Seed at least one employee account with a bcrypt password hash (or migrate legacy user on first login)
- [ ] Verify login, dashboard search, asset/shipment CRUD, map view, and attachment upload/preview/zip/delete
- [ ] Confirm direct browser refresh on `/assets/view-all` and `/shipments/<key>` returns HTTP 200
- [ ] Set `ALLOW_LEGACY_PLAINTEXT_PASSWORDS=false` after all legacy accounts have upgraded to bcrypt
