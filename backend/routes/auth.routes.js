const express = require('express');
const router = express.Router();
const { rateLimit } = require('express-rate-limit');
const base64url = require('base64url');
const Employee = require('../models/employee.model');
const {
    encrypt,
    decrypt,
    verifyPassword,
    hashPassword,
    issueToken
} = require('../auth.utils');
const { requireAuth } = require('../middleware/auth.middleware');

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: parseInt(process.env.AUTH_RATE_LIMIT_MAX, 10) || 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        internalCode: 'too_many_login_attempts',
        message: 'Too many login attempts. Please try again later.'
    }
});

/*
 * POST /auth/login
 * Authenticates an employee using username or email and password.
 * Returns a signed JWT plus the AES-256-GCM encrypted uniqueId for backward compatibility.
 * Legacy plaintext passwords are transparently upgraded to bcrypt hashes on successful login.
 */
router.post('/login', loginLimiter, async (req, res) => {
    try {
        const body = req.body || {};
        const password = typeof body.password === 'string' ? body.password : '';
        const username = typeof body.username === 'string' ? body.username.trim() : '';
        const email = typeof body.email === 'string' ? body.email.trim() : '';

        if ((!username && !email) || !password) {
            return res.status(400).json({
                internalCode: 'login_info_missing',
                message: 'Login information missing'
            });
        }

        let user = null;
        if (username) {
            user = await Employee.findOne({ username }).select('+password');
        } else {
            user = await Employee.findOne({ email }).select('+password');
        }

        if (!user) {
            return res.status(401).json({
                internalCode: 'invalid_credentials',
                message: 'Invalid username/email or password'
            });
        }

        const { valid, needsRehash } = await verifyPassword(password, user.password);

        if (!valid) {
            return res.status(401).json({
                internalCode: 'invalid_credentials',
                message: 'Invalid username/email or password'
            });
        }

        // Transparently upgrade legacy plaintext password to bcrypt upon successful login
        if (needsRehash) {
            const hashed = await hashPassword(password);
            await Employee.updateOne(
                { employeeId: user.employeeId },
                { $set: { password: hashed } }
            );
        }

        const token = issueToken({ employeeId: user.employeeId, username: user.username });
        const info = {
            employeeId: user.employeeId,
            exp: Date.now() + 24 * 60 * 60 * 1000
        };
        const encryptedInfo = encrypt(Buffer.from(JSON.stringify(info), 'utf-8'));

        return res.status(200).json({
            token,
            uniqueId: encryptedInfo,
            employeeId: user.employeeId,
            firstName: user.firstName,
            lastName: user.lastName
        });
    } catch (err) {
        console.error('Login error:', err.message);
        return res.status(500).json({
            internalCode: 'login_error',
            message: 'Error processing login request'
        });
    }
});

/*
 * GET /auth/:user
 * Returns profile details for the authenticated user without exposing password hashes or lengths.
 */
router.get('/:user', requireAuth, async (req, res) => {
    try {
        let requestedEmployeeId = req.user.employeeId;

        if (req.params.user && req.params.user !== 'me') {
            let parsedId = null;
            try {
                const decoded = base64url.decode(req.params.user);
                const employeePayload = decrypt(JSON.parse(decoded));
                parsedId = JSON.parse(employeePayload).employeeId;
            } catch {
                return res.status(400).json({
                    message: 'Invalid user identifier',
                    internalCode: 'invalid_user_identifier'
                });
            }

            if (parsedId !== req.user.employeeId) {
                return res.status(403).json({
                    message: 'Forbidden: cannot view another employee account',
                    internalCode: 'forbidden_account_access'
                });
            }
            requestedEmployeeId = parsedId;
        }

        const found = await Employee.findOne(
            { employeeId: requestedEmployeeId },
            { __v: 0, _id: 0, password: 0 }
        ).lean();

        if (!found) {
            return res.status(404).json({
                message: 'Unable to find user',
                internalCode: 'user_not_found'
            });
        }

        // Fixed display mask so actual password length is never exposed
        found.passwordLength = 8;
        return res.status(200).json(found);
    } catch (err) {
        console.error('Auth profile error:', err.message);
        return res.status(500).json({
            message: 'Error retrieving user profile',
            internalCode: 'user_retrieval_error'
        });
    }
});

module.exports = router;
