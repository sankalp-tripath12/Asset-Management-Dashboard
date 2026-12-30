# Asset Management Dashboard — Frontend

React 16 + Material-UI v4 single-page application bootstrapped with Create React App (`react-scripts` 4.0.1). Includes dashboard global search, asset/assembly/shipment management, Leaflet maps, and authenticated attachment preview/download (React-PDF + `file-viewer` + JSZip).

## Prerequisites
- Node.js 22 LTS recommended (`engines.node: "22.x"`)
- Running backend API server (default `http://localhost:4000`)

## Setup
```bash
cd frontend
npm install --legacy-peer-deps
cp sample.env .env
# Edit .env and set:
#   REACT_APP_API_URL=http://localhost:4000
```

> Do **not** put backend secrets (`DB_URL`, `JWT_SECRET`, storage keys) in `frontend/.env`. All `REACT_APP_*` variables are embedded in the public client bundle at build time.

## Available Scripts

### `npm start`
Starts the development server at [http://localhost:3000](http://localhost:3000) with `NODE_OPTIONS=--openssl-legacy-provider` enabled for OpenSSL 3 compatibility. Restart after changing `frontend/.env`.

### `npm test`
Runs the Jest + React Testing Library test suite in CI mode (`CI=true`, `--watchAll=false` for single run).

### `npm run build`
Creates an optimized production build in `frontend/build/` using `NODE_OPTIONS=--openssl-legacy-provider CI=false`.

## Deployment (Vercel)
Configured via [vercel.json](vercel.json) with SPA fallback rewrites to `/index.html`. Set `REACT_APP_API_URL` to your deployed Render backend URL (no trailing slash) in Vercel Project Settings **before** building.
