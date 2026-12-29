const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJwtSecret, getEncryptionKey } = require('./config/env');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // Recommended 96-bit nonce for GCM
const BCRYPT_ROUNDS = 10;
const BCRYPT_REGEX = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/**
 * Encrypts a string or Buffer using AES-256-GCM with a unique random IV per call.
 * @param {string|Buffer} text
 * @returns {{ iv: string, content: string, tag: string, v: number }}
 */
const encrypt = (text) => {
    const key = getEncryptionKey();
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

    const input = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
    const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
        iv: iv.toString('hex'),
        content: encrypted.toString('hex'),
        tag: tag.toString('hex'),
        v: 2
    };
};

/**
 * Decrypts an AES-256-GCM payload produced by encrypt().
 * Supports legacy AES-256-CTR payloads ONLY if LEGACY_ENCRYPTION_KEY is explicitly configured.
 * @param {{ iv: string, content: string, tag?: string }} hash
 * @returns {string}
 */
const decrypt = (hash) => {
    if (!hash || typeof hash !== 'object' || typeof hash.iv !== 'string' || typeof hash.content !== 'string') {
        throw new Error('Invalid encrypted payload');
    }

    if (hash.tag && typeof hash.tag === 'string') {
        const key = getEncryptionKey();
        const iv = Buffer.from(hash.iv, 'hex');
        const tag = Buffer.from(hash.tag, 'hex');
        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([
            decipher.update(Buffer.from(hash.content, 'hex')),
            decipher.final()
        ]);
        return decrypted.toString('utf8');
    }

    // Optional legacy compatibility migration path (never uses a hardcoded key).
    const legacyKey = process.env.LEGACY_ENCRYPTION_KEY;
    if (legacyKey && legacyKey.length === 32) {
        const decipher = crypto.createDecipheriv(
            'aes-256-ctr',
            legacyKey,
            Buffer.from(hash.iv, 'hex')
        );
        const decrypted = Buffer.concat([
            decipher.update(Buffer.from(hash.content, 'hex')),
            decipher.final()
        ]);
        return decrypted.toString('utf8');
    }

    throw new Error('Unsupported or unauthenticated encrypted payload');
};

/**
 * Returns true if the stored string is already a bcrypt hash.
 * @param {string} value
 * @returns {boolean}
 */
const isBcryptHash = (value) => typeof value === 'string' && BCRYPT_REGEX.test(value);

/**
 * Hashes a plaintext password using bcrypt.
 * @param {string} password
 * @returns {Promise<string>}
 */
const hashPassword = async (password) => {
    return bcrypt.hash(String(password), BCRYPT_ROUNDS);
};

/**
 * Timing-safe comparison for legacy plaintext passwords during gradual migration.
 * @param {string} provided
 * @param {string} stored
 * @returns {boolean}
 */
const timingSafeStringEqual = (provided, stored) => {
    const a = Buffer.from(String(provided), 'utf8');
    const b = Buffer.from(String(stored), 'utf8');
    if (a.length !== b.length) {
        return false;
    }
    return crypto.timingSafeEqual(a, b);
};

/**
 * Verifies a plaintext password against a stored bcrypt hash or legacy plaintext password.
 * Returns { valid, needsRehash } so callers can transparently upgrade legacy accounts on login.
 * @param {string} providedPassword
 * @param {string} storedPassword
 * @returns {Promise<{ valid: boolean, needsRehash: boolean }>}
 */
const verifyPassword = async (providedPassword, storedPassword) => {
    if (typeof providedPassword !== 'string' || typeof storedPassword !== 'string' || !storedPassword) {
        return { valid: false, needsRehash: false };
    }

    if (isBcryptHash(storedPassword)) {
        const valid = await bcrypt.compare(providedPassword, storedPassword);
        return { valid, needsRehash: false };
    }

    // Legacy plaintext migration support: only enabled when ALLOW_LEGACY_PLAINTEXT_PASSWORDS !== 'false'
    if (process.env.ALLOW_LEGACY_PLAINTEXT_PASSWORDS === 'false') {
        return { valid: false, needsRehash: false };
    }

    const valid = timingSafeStringEqual(providedPassword, storedPassword);
    return { valid, needsRehash: valid };
};

/**
 * Issues a signed JWT for an authenticated employee.
 * @param {{ employeeId: number, username: string }} user
 * @returns {string}
 */
const issueToken = (user) => {
    const expiresIn = process.env.JWT_EXPIRES_IN || '24h';
    return jwt.sign(
        {
            sub: String(user.employeeId),
            employeeId: user.employeeId,
            username: user.username
        },
        getJwtSecret(),
        { expiresIn, algorithm: 'HS256' }
    );
};

/**
 * Verifies a signed JWT and returns its payload.
 * @param {string} token
 * @returns {object}
 */
const verifyToken = (token) => {
    return jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
};

/**
 * Issues a short-lived signed token scoped strictly to reading one attachment.
 * Useful if direct browser URLs are ever needed without exposing the session JWT.
 * @param {string} identifier
 * @param {string|number} employeeId
 * @returns {string}
 */
const issueAttachmentToken = (identifier, employeeId) => {
    return jwt.sign(
        { purpose: 'attachment', id: String(identifier), employeeId },
        getJwtSecret(),
        { expiresIn: '5m', algorithm: 'HS256' }
    );
};

const verifyAttachmentToken = (token, expectedIdentifier) => {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
    if (decoded.purpose !== 'attachment') {
        throw new Error('Invalid token purpose');
    }
    if (expectedIdentifier && decoded.id !== String(expectedIdentifier)) {
        throw new Error('Token does not match requested attachment');
    }
    return decoded;
};

module.exports = {
    encrypt,
    decrypt,
    isBcryptHash,
    hashPassword,
    verifyPassword,
    issueToken,
    verifyToken,
    issueAttachmentToken,
    verifyAttachmentToken
};
