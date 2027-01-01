# Asset Management Dashboard

A full [MERN](https://www.mongodb.com/mern-stack) stack application for managing industrial assets, assemblies, events, locations, customers, and shipments with a centralized dashboard, map views, and persistent shipment attachments.

Formerly known as **Product Management Portal** (originally developed by the upstream contributors listed below).

## Features
- **Central dashboard** with global search
- Listing, filtering, and provisioning of assets and shipments
- **Map views** (Leaflet) for asset locations and shipment routes
- **Shipment attachments** with upload validation, authenticated preview (React-PDF / file viewer), zip download, and deletion via persistent object storage
- Error-checking and **schema validation** of assemblies
- "Shopping cart"-style tools for **creating and managing assemblies and shipments**
- OpenAPI 3.0.3 API documentation served at `/api-docs` (Swagger UI)

## Technology Stack
- **Frontend:** React 16.13, Create React App (`react-scripts` 4.0.1), Material-UI v4, React Router v5, Leaflet, React-PDF, TypeScript
- **Backend:** Node.js (`>=18.18.0`, Node 22 LTS pinned on Render/Vercel), Express 4, Mongoose 5, MongoDB Atlas (replica set required for transactions), optional Redis (`redis` v3), Multer 2.5, Swagger UI Express
- **Security:** `bcryptjs` password hashing, `jsonwebtoken` (HS256) Bearer auth, AES-256-GCM authenticated encryption, `helmet`, `express-rate-limit`
- **File Storage:** Cloudinary or S3-compatible object storage (AWS S3 / Cloudflare R2 / Backblaze B2 / MinIO), with safe local dev and memory test adapters

## Deployment Architecture
- **Frontend:** Vercel (`frontend/`, [vercel.json](frontend/vercel.json))
- **Backend:** Render (`backend/`, [render.yaml](render.yaml))
- **Database:** MongoDB Atlas
- **Redis Caching:** Disabled initially (`ENABLE_CACHE=false`)
- **File Storage:** Persistent external object storage (Cloudinary recommended or S3-compatible)

See the full guides under `docs/`:
- [Implementation Audit](docs/implementation_audit.md)
- [Deployment Guide](docs/deployment_guide.md)
- [Security Review](docs/security_review.md)
- [Testing Report](docs/testing_report.md)
- [Implementation Progress](docs/implementation_progress.md)

## Local Development Setup

### Prerequisites
- Node.js `>=18.18.0` and npm `>=9.0.0` (verified locally on Node.js `v24.11.1`)
- A MongoDB replica set or MongoDB Atlas cluster (required for Mongoose multi-document transactions)
- Optional: Redis server (only if `ENABLE_CACHE=true`)

### Backend Setup
```bash
cd backend
npm install
cp sample.env .env
# Edit .env with your MongoDB URL and local secrets
npm run dev   # development (nodemon)
# or
npm start     # production
```
Health and readiness endpoints:
- `GET /health` — liveness probe (`200 OK`)
- `GET /ready` — readiness probe (`200 READY` when MongoDB is connected, `503 NOT_READY` otherwise)
- `GET /api-docs` — Swagger UI

### Initial Database Bootstrap (First Login)
On a fresh database, initialize the `events` counter (`next: 1`) and your first bcrypt-hashed administrator account using the idempotent script in [backend/scripts/bootstrap-db.js](backend/scripts/bootstrap-db.js):
```bash
cd backend
read -r -p "Admin username: " BOOTSTRAP_USERNAME
read -r -p "Admin email (optional): " BOOTSTRAP_EMAIL
read -r -s -p "Admin password (min 8 chars): " BOOTSTRAP_PASSWORD; echo

BOOTSTRAP_EMPLOYEE_ID=10000001 \
BOOTSTRAP_USERNAME="$BOOTSTRAP_USERNAME" \
BOOTSTRAP_FIRST_NAME="Admin" \
BOOTSTRAP_LAST_NAME="User" \
BOOTSTRAP_EMAIL="$BOOTSTRAP_EMAIL" \
BOOTSTRAP_JOB_TITLE="Administrator" \
BOOTSTRAP_GENDER="unspecified" \
BOOTSTRAP_PASSWORD="$BOOTSTRAP_PASSWORD" \
node --no-deprecation scripts/bootstrap-db.js

unset BOOTSTRAP_PASSWORD BOOTSTRAP_USERNAME BOOTSTRAP_EMAIL
```

### Frontend Setup
```bash
cd frontend
npm install --legacy-peer-deps
cp sample.env .env
# Set REACT_APP_API_URL=http://localhost:4000
npm start
```
Production build:
```bash
cd frontend
npm run build
```

> `frontend/package.json` scripts include `NODE_OPTIONS=--openssl-legacy-provider` for Node.js 17+ (OpenSSL 3) compatibility with `react-scripts@4.0.1` / Webpack 4.

## Environment Variables
- Backend variables (database, CORS, JWT/encryption secrets, storage provider, optional Redis): see [backend/sample.env](backend/sample.env) and [docs/deployment_guide.md](docs/deployment_guide.md).
- Frontend variables (`REACT_APP_API_URL` only — never add backend secrets here): see [frontend/sample.env](frontend/sample.env).

## Testing
```bash
# Backend unit and HTTP integration tests (53 passing)
cd backend && npm test -- --exit

# Frontend unit tests (4 suites, 6 passing)
cd frontend && npm test -- --watchAll=false
```

## API & Data Integrity Notes
- Transactional write routes (`POST/PATCH /assets`, `POST/PATCH /assets/assembly`, `POST/PATCH /shipments`) invalidate cache and send HTTP responses only after the MongoDB transaction commits, preventing stale read-after-write results.
- Mongoose `ValidationError` and `CastError` responses return HTTP `400` (`validation_error`) instead of HTTP `500`.
- Attachment download and deletion use `GET/DELETE /attachments/:uuid`; upload uses `POST /attachments/shipment/:key`.
- Note: The upstream data model does not expose `DELETE /assets/:serial`, `DELETE /shipments/:key`, or a collection-listing `GET /employees` route.

## Security Notes
- Passwords are hashed with `bcryptjs` and excluded by default (`select: false`). Legacy plaintext accounts automatically upgrade to bcrypt on successful login while `ALLOW_LEGACY_PLAINTEXT_PASSWORDS` is not set to `false`.
- All resource, employee, sample-data, and attachment endpoints require authentication (`Authorization: Bearer <token>`).
- Sample data `/load` endpoints are automatically blocked (`403`) in production unless `ALLOW_SAMPLE_DATA_LOAD=true`.
- Local disk attachment storage is disabled in production to prevent data loss on ephemeral filesystems (Render). Configure Cloudinary or S3-compatible storage before enabling production uploads.
- `multer` is upgraded to `2.5.0` (removing legacy `busboy`/`dicer` DoS advisories) and direct frontend `lodash` is upgraded to `4.18.1`. Remaining `npm audit` findings are tied to major legacy dependencies (`mongoose` 5 → 8, CRA 4 / React 16 → Vite / React 18) and should be scheduled as separate migrations.
- **Pre-production reminder:** Rotate your MongoDB Atlas database user password before configuring `DB_URL` on Render, and restrict the Atlas user to `readWrite` on `asset_management` only.

## Contributors
Original upstream project (`https://github.com/sstawiarski/asset-management-dashboard`):
- [Charles Dawkins](https://github.com/cwdawki1)
- [Eric Fritts](https://github.com/efritts)
- [Maija Kingston](https://github.com/makingst)
- [Shawn Stawiarski](https://github.com/sstawiarski)
- [Gabriel Udoette](https://github.com/GUDOETTE)

## License
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Full license available in [LICENSE](LICENSE).
