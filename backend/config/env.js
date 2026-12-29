const crypto = require('crypto');

/**
 * Normalizes a comma-separated list of CORS origins.
 * @param {string} [raw]
 * @returns {string[]}
 */
function parseAllowedOrigins(raw) {
    const source = raw || 'http://localhost:3000';
    return source
        .split(',')
        .map((origin) => origin.trim().replace(/\/+$/, ''))
        .filter(Boolean);
}

/**
 * Returns true if running in production mode.
 */
function isProduction() {
    return process.env.NODE_ENV === 'production';
}

/**
 * Validates required backend environment variables before server startup.
 * Fails fast in production when required database or security secrets are missing.
 */
function validateEnv(env = process.env) {
    const errors = [];
    const warnings = [];

    if (!env.DB_URL || !String(env.DB_URL).trim()) {
        errors.push('DB_URL is missing from environment variables.');
    }

    const prod = env.NODE_ENV === 'production';

    if (!env.JWT_SECRET || String(env.JWT_SECRET).trim().length < 16) {
        if (prod) {
            errors.push('JWT_SECRET must be set (at least 16 characters) in production.');
        } else {
            warnings.push('JWT_SECRET is not set or too short. Using an ephemeral development secret (sessions reset on restart).');
        }
    }

    if (!env.AUTH_ENCRYPTION_KEY || String(env.AUTH_ENCRYPTION_KEY).trim().length < 32) {
        if (prod) {
            errors.push('AUTH_ENCRYPTION_KEY must be set (at least 32 characters) in production.');
        } else {
            warnings.push('AUTH_ENCRYPTION_KEY is not set or shorter than 32 characters. Using an ephemeral development key.');
        }
    }

    const cacheEnabled = env.ENABLE_CACHE === 'true';
    if (cacheEnabled && !env.REDIS_CLIENT) {
        warnings.push('ENABLE_CACHE=true but REDIS_CLIENT is missing. Caching will be disabled.');
    }

    const storageProvider = (env.STORAGE_PROVIDER || (prod ? 'cloudinary' : 'local')).toLowerCase();
    if (storageProvider === 'cloudinary') {
        const hasCloudinaryUrl = Boolean(env.CLOUDINARY_URL);
        const hasCloudinaryTriplet = Boolean(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET);
        if (!hasCloudinaryUrl && !hasCloudinaryTriplet) {
            const msg = 'STORAGE_PROVIDER=cloudinary requires CLOUDINARY_URL or CLOUDINARY_CLOUD_NAME/CLOUDINARY_API_KEY/CLOUDINARY_API_SECRET.';
            if (prod) warnings.push(`${msg} Attachment uploads/downloads will return 503 until configured.`);
            else warnings.push(msg);
        }
    } else if (storageProvider === 's3') {
        if (!env.S3_BUCKET || !env.S3_REGION) {
            const msg = 'STORAGE_PROVIDER=s3 requires S3_BUCKET and S3_REGION (plus AWS/S3 credentials via env or IAM role).';
            if (prod) warnings.push(`${msg} Attachment uploads/downloads will return 503 until configured.`);
            else warnings.push(msg);
        }
    }

    if (prod && !env.CORS_URL) {
        warnings.push('CORS_URL is not set in production; defaulting to http://localhost:3000.');
    }

    return { errors, warnings, cacheEnabled, storageProvider };
}

// Ephemeral dev-only fallbacks so local dev/tests don't hardcode any static secret.
let devJwtSecret = null;
let devEncryptionKey = null;

function getJwtSecret() {
    if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16) {
        return process.env.JWT_SECRET.trim();
    }
    if (isProduction()) {
        throw new Error('JWT_SECRET must be configured in production.');
    }
    if (!devJwtSecret) {
        devJwtSecret = crypto.randomBytes(32).toString('hex');
    }
    return devJwtSecret;
}

function getEncryptionKey() {
    const raw = process.env.AUTH_ENCRYPTION_KEY;
    if (raw && raw.trim().length > 0) {
        // Derive a fixed 32-byte key from the configured secret (or decode 64-char hex directly).
        const trimmed = raw.trim();
        if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
            return Buffer.from(trimmed, 'hex');
        }
        if (trimmed.length >= 32) {
            return crypto.createHash('sha256').update(trimmed).digest();
        }
    }
    if (isProduction()) {
        throw new Error('AUTH_ENCRYPTION_KEY must be configured (at least 32 characters) in production.');
    }
    if (!devEncryptionKey) {
        devEncryptionKey = crypto.randomBytes(32);
    }
    return devEncryptionKey;
}

function isSampleDataLoadAllowed() {
    if (process.env.ALLOW_SAMPLE_DATA_LOAD === 'true') return true;
    if (process.env.ALLOW_SAMPLE_DATA_LOAD === 'false') return false;
    return !isProduction();
}

module.exports = {
    parseAllowedOrigins,
    isProduction,
    validateEnv,
    getJwtSecret,
    getEncryptionKey,
    isSampleDataLoadAllowed
};
