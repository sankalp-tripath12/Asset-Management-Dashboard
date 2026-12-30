# Asset Management Dashboard — Backend

Node.js / Express REST API backed by MongoDB Atlas (Mongoose 5), optional Redis caching (`redis` v3), Cloudinary / S3-compatible persistent attachment storage, and OpenAPI 3.0.3 documentation served at `/api-docs`.

## Prerequisites
- Node.js `>=18.18.0` (Node 22 LTS recommended) and npm `>=9.0.0`
- MongoDB Atlas cluster or local replica set (**required** because Asset, Assembly, and Shipment writes use multi-document transactions)
- Cloudinary or S3-compatible account for persistent attachment storage in production

## Setup
```bash
cd backend
npm install
cp sample.env .env
# Edit .env with your MongoDB URI, secrets, and storage credentials
```

### Start Server
```bash
# Development (with auto-reload)
npm run dev

# Production (or local without DEP0170 warning on Node 24)
node --no-deprecation server.js
# or
npm start
```

### Health & Documentation Endpoints
- `GET /health` — liveness probe (`200 OK`)
- `GET /ready` — readiness probe (`200 READY` when MongoDB is connected, `503 NOT_READY` otherwise)
- `GET /api-docs` — Swagger UI (OpenAPI 3.0.3)

## Initial Database Bootstrap
Before signing in on a fresh database, run the idempotent bootstrap script to create the `events` counter (`next: 1`) and your first bcrypt-hashed administrator account (uses hidden prompt so passwords never touch files or chat):

```bash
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

## Key Environment Variables
See [sample.env](sample.env) for the complete annotated list:
- **Required:** `DB_URL`, plus `JWT_SECRET` and `AUTH_ENCRYPTION_KEY` in production.
- **Server / CORS:** `NODE_ENV`, `PORT` (default `4000`), `CORS_URL` (comma-separated origins, no trailing slash).
- **Storage:** `STORAGE_PROVIDER` (`cloudinary` | `s3` | `local` dev-only | `memory` tests), `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_FOLDER` (or S3 equivalents).
- **Security:** `JWT_EXPIRES_IN`, `AUTH_RATE_LIMIT_MAX`, `ALLOW_LEGACY_PLAINTEXT_PASSWORDS`, `ALLOW_SAMPLE_DATA_LOAD`.
- **Optional Redis:** `ENABLE_CACHE=false`, `CACHE_MINUTES=60`, `REDIS_CLIENT`.

## Testing
```bash
npm test -- --exit
```
Runs the Mocha + Supertest suite (48 unit, security, storage, route, and regression tests).

## Database Notes
The `POST` and `PATCH` endpoints for Assets, Shipments, and Assemblies use [MongoDB transactions](https://docs.mongodb.com/manual/core/transactions/). All MongoDB Atlas clusters run as replica sets by default. If using a local MongoDB instance, configure it as a replica set or sharded cluster.
