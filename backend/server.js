const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const mongoose = require('mongoose');
const swaggerUi = require('swagger-ui-express');
const redis = require('redis');
require('dotenv').config();

const { cache } = require('./cache');
const { validateEnv, parseAllowedOrigins, isProduction } = require('./config/env');

const app = express();
const PORT = process.env.PORT || 4000;

// --------------------------------------------------
// Environment validation
// --------------------------------------------------

const envCheck = validateEnv(process.env);

for (const warning of envCheck.warnings) {
    console.warn(`WARNING: ${warning}`);
}

if (require.main === module && envCheck.errors.length > 0) {
    for (const err of envCheck.errors) {
        console.error(`ERROR: ${err}`);
    }
    process.exit(1);
}

const allowedOrigins = parseAllowedOrigins(process.env.CORS_URL);

// Trust single reverse proxy (e.g. Render) so rate limiting uses client IP properly
if (isProduction()) {
    app.set('trust proxy', 1);
}

// --------------------------------------------------
// Security headers, CORS, and body parsing
// --------------------------------------------------

app.disable('x-powered-by');
app.use(helmet({
    // API serves JSON and cross-origin attachment previews/downloads
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false
}));

app.use(cors({
    origin: (origin, callback) => {
        // Allow requests without an Origin header (health checks, server-to-server, CLI tools).
        if (!origin) {
            return callback(null, true);
        }

        const normalizedOrigin = origin.replace(/\/+$/, '');
        if (allowedOrigins.includes(normalizedOrigin)) {
            return callback(null, true);
        }

        return callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    exposedHeaders: ['Content-Disposition'],
    credentials: false
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// --------------------------------------------------
// Redis caching (optional)
// --------------------------------------------------

let redisClient = null;
const cacheEnabled = envCheck.cacheEnabled;

function initRedis() {
    if (!cacheEnabled) {
        return null;
    }

    if (!process.env.REDIS_CLIENT) {
        console.warn('Redis caching requested, but REDIS_CLIENT is missing. Caching disabled.');
        return null;
    }

    try {
        // redis@3.x client API
        const client = redis.createClient({
            url: process.env.REDIS_CLIENT,
            retry_strategy: (options) => {
                if (options.total_retry_time > 1000 * 60 * 5) {
                    return new Error('Redis retry time exhausted');
                }
                return Math.min(options.attempt * 200, 3000);
            }
        });

        client.on('error', (error) => {
            console.error('Redis connection error:', error.message);
        });

        client.on('connect', () => {
            console.log('Redis connected.');
        });

        return client;
    } catch (error) {
        console.error('Redis initialization failed. Continuing without cache:', error.message);
        return null;
    }
}

if (require.main === module) {
    redisClient = initRedis();
}

cache(mongoose, redisClient, Boolean(redisClient && cacheEnabled));

// --------------------------------------------------
// Health and readiness endpoints
// --------------------------------------------------

app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'OK',
        service: 'Asset Management Dashboard API',
        cache: Boolean(redisClient && cacheEnabled) ? 'enabled' : 'disabled'
    });
});

app.get('/ready', (req, res) => {
    const databaseReady = mongoose.connection.readyState === 1;

    if (!databaseReady) {
        return res.status(503).json({
            status: 'NOT_READY',
            database: 'disconnected'
        });
    }

    return res.status(200).json({
        status: 'READY',
        database: 'connected'
    });
});

// --------------------------------------------------
// API routes
// --------------------------------------------------

const assetRoutes = require('./routes/assets.routes');
const eventRoutes = require('./routes/events.routes');
const employeeRoutes = require('./routes/employees.routes');
const customerRoutes = require('./routes/customers.routes');
const locationRoutes = require('./routes/locations.routes');
const assemblyRoutes = require('./routes/assemblies.routes');
const authRoutes = require('./routes/auth.routes');
const shipmentRoutes = require('./routes/shipments.routes');
const attachmentRoutes = require('./routes/attachments.routes');

// --------------------------------------------------
// Swagger documentation
// --------------------------------------------------

const swaggerConfig = require('./documentation/swagger.config');

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerConfig));

// --------------------------------------------------
// Register API endpoints
// --------------------------------------------------

app.use('/auth', authRoutes);
app.use('/assets', assetRoutes);
app.use('/events', eventRoutes);
app.use('/employees', employeeRoutes);
app.use('/customers', customerRoutes);
app.use('/locations', locationRoutes);
app.use('/assemblies', assemblyRoutes);
app.use('/shipments', shipmentRoutes);
app.use('/attachments', attachmentRoutes);

// --------------------------------------------------
// 404 handler
// --------------------------------------------------

app.use((req, res) => {
    res.status(404).json({
        error: 'Route not found',
        path: req.originalUrl
    });
});

// --------------------------------------------------
// Global error handler
// --------------------------------------------------

app.use((err, req, res, next) => {
    // Handle malformed JSON bodies safely
    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({
            error: 'Invalid JSON payload',
            internalCode: 'invalid_json'
        });
    }

    // Handle payload-too-large errors safely
    if (err && err.type === 'entity.too.large') {
        return res.status(413).json({
            error: 'Request payload too large',
            internalCode: 'payload_too_large'
        });
    }

    console.error('Application error:', err && err.message ? err.message : err);

    if (res.headersSent) {
        return next(err);
    }

    const status = Number.isInteger(err && err.status) && err.status >= 400 && err.status < 600
        ? err.status
        : 500;

    return res.status(status).json({
        error: status >= 500 ? 'Internal server error' : (err.expose ? err.message : 'Request error'),
        internalCode: status >= 500 ? 'internal_server_error' : 'request_error'
    });
});

// --------------------------------------------------
// Start server after MongoDB connection
// --------------------------------------------------

let server = null;
let isShuttingDown = false;

async function startServer() {
    try {
        await mongoose.connect(process.env.DB_URL, {
            useNewUrlParser: true,
            useUnifiedTopology: true,
            useCreateIndex: true,
            useFindAndModify: false,
            serverSelectionTimeoutMS: 10000,
            socketTimeoutMS: 45000
        });

        console.log('MongoDB connected successfully.');

        server = app.listen(PORT, () => {
            console.log(`Server is running on port ${PORT}.`);
        });

        server.on('error', (error) => {
            console.error('HTTP server error:', error.message);
            process.exit(1);
        });

        return server;
    } catch (error) {
        console.error('Failed to connect to MongoDB:', error.message);
        process.exit(1);
    }
}

// --------------------------------------------------
// Graceful shutdown
// --------------------------------------------------

async function shutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;

    console.log(`${signal} received. Shutting down gracefully...`);

    const forceExitTimer = setTimeout(() => {
        console.error('Forced shutdown after timeout.');
        process.exit(1);
    }, 10000);
    forceExitTimer.unref();

    try {
        if (server) {
            await new Promise((resolve) => {
                server.close(() => resolve());
            });
        }

        if (redisClient) {
            await new Promise((resolve) => {
                redisClient.quit(() => resolve());
            });
        }

        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }

        console.log('Application shutdown completed.');
        process.exit(0);
    } catch (error) {
        console.error('Error during shutdown:', error.message);
        process.exit(1);
    }
}

if (require.main === module) {
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    process.on('unhandledRejection', (reason) => {
        console.error('Unhandled promise rejection:', reason instanceof Error ? reason.message : reason);
    });

    process.on('uncaughtException', (error) => {
        console.error('Uncaught exception:', error.message);
        shutdown('UNCAUGHT_EXCEPTION');
    });

    startServer();
}

module.exports = { app, startServer, shutdown };
