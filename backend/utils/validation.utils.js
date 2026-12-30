const mongoose = require('mongoose');

/**
 * Safely decodes a URI component without throwing on malformed sequences
 * or converting undefined into the string "undefined".
 */
function safeDecodeURI(value) {
    if (typeof value !== 'string') return null;
    try {
        return decodeURI(value);
    } catch {
        return null;
    }
}

/**
 * Checks whether a value is a non-null plain object (not an array).
 */
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates that a sort field is in the route's explicit allowlist.
 */
function sanitizeSortBy(value, allowedFields, defaultField) {
    if (typeof value !== 'string') return defaultField;
    return allowedFields.includes(value) ? value : defaultField;
}

/**
 * Validates a MongoDB ObjectId string.
 */
function isValidObjectId(value) {
    if (typeof value !== 'string') return false;
    return mongoose.Types.ObjectId.isValid(value) && String(new mongoose.Types.ObjectId(value)) === value;
}

/**
 * Parses a positive non-negative integer query param safely.
 */
function parseNonNegativeInt(value, fallback) {
    const parsed = parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return parsed;
}

/**
 * Sanitizes pagination limit to a safe upper bound.
 */
function parseLimit(value, defaultLimit, maxLimit = 100) {
    const parsed = parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return defaultLimit;
    return Math.min(parsed, maxLimit);
}

/**
 * Rejects string keys starting with '$' or containing '.' to prevent operator injection.
 */
function isSafeFilterKey(key) {
    return typeof key === 'string' && !key.startsWith('$') && !key.includes('.');
}

/**
 * Validates basic password complexity for new/updated passwords.
 */
function validatePasswordStrength(password) {
    if (typeof password !== 'string' || password.length < 8) {
        return 'Password must be at least 8 characters long';
    }
    if (password.length > 128) {
        return 'Password must be 128 characters or fewer';
    }
    return null;
}

module.exports = {
    safeDecodeURI,
    isPlainObject,
    sanitizeSortBy,
    isValidObjectId,
    parseNonNegativeInt,
    parseLimit,
    isSafeFilterKey,
    validatePasswordStrength
};
