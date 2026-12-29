const { verifyToken, verifyAttachmentToken, decrypt } = require('../auth.utils');
const { isSampleDataLoadAllowed } = require('../config/env');

/**
 * Extracts and validates the authenticated user from Authorization Bearer JWT
 * or authenticated encrypted req.body.user payload (backward compatibility).
 * Returns null if no credentials were supplied, or throws if invalid/expired.
 */
function parseCredentials(req) {
    const authHeader = req.headers.authorization;
    if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        if (!token) {
            throw new Error('Empty bearer token');
        }
        const decoded = verifyToken(token);
        if (typeof decoded.employeeId !== 'number') {
            throw new Error('Invalid token claims');
        }
        return {
            employeeId: decoded.employeeId,
            username: decoded.username || null,
            authType: 'jwt'
        };
    }

    // Backward-compatible support for encrypted req.body.user (must be authenticated GCM or configured legacy key).
    if (req.body && req.body.user && typeof req.body.user === 'object') {
        const decrypted = JSON.parse(decrypt(req.body.user));
        if (decrypted && typeof decrypted.employeeId === 'number') {
            if (decrypted.exp && Date.now() > decrypted.exp) {
                throw new Error('Encrypted session expired');
            }
            return {
                employeeId: decrypted.employeeId,
                username: decrypted.username || null,
                authType: 'encrypted'
            };
        }
        throw new Error('Invalid encrypted user payload');
    }

    return null;
}

/**
 * Express middleware requiring a valid authenticated user.
 */
function requireAuth(req, res, next) {
    try {
        const user = parseCredentials(req);
        if (!user) {
            return res.status(401).json({
                message: 'Authentication required',
                internalCode: 'auth_required'
            });
        }
        req.user = user;
        return next();
    } catch (err) {
        return res.status(401).json({
            message: 'Invalid or expired authentication token',
            internalCode: 'invalid_token'
        });
    }
}

/**
 * Express middleware for attachment downloads supporting Bearer JWT
 * or short-lived scoped attachment query tokens (?token=...).
 */
function requireAttachmentAuth(req, res, next) {
    try {
        const user = parseCredentials(req);
        if (user) {
            req.user = user;
            return next();
        }

        if (req.query && typeof req.query.token === 'string' && req.query.token.trim()) {
            const decoded = verifyAttachmentToken(req.query.token.trim(), req.params.uuid);
            req.user = { employeeId: decoded.employeeId, authType: 'attachment_token' };
            return next();
        }

        return res.status(401).json({
            message: 'Authentication required to access attachment',
            internalCode: 'auth_required'
        });
    } catch (err) {
        return res.status(401).json({
            message: 'Invalid or expired authentication token',
            internalCode: 'invalid_token'
        });
    }
}

/**
 * Blocks sample data loading endpoints in production unless ALLOW_SAMPLE_DATA_LOAD=true.
 */
function requireSampleLoadAllowed(req, res, next) {
    if (!isSampleDataLoadAllowed()) {
        return res.status(403).json({
            message: 'Sample data loading is disabled in production',
            internalCode: 'sample_load_disabled'
        });
    }
    return next();
}

module.exports = {
    parseCredentials,
    requireAuth,
    requireAttachmentAuth,
    requireSampleLoadAllowed
};
