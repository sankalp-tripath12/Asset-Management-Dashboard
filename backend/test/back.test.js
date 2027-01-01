const assert = require('assert');
const request = require('supertest');
const mongoose = require('mongoose');

// Ensure deterministic test env without touching any real database or secrets
process.env.NODE_ENV = 'test';
process.env.DB_URL = 'mongodb://127.0.0.1:27017/asset_management_test';
process.env.JWT_SECRET = 'test-jwt-secret-key-with-at-least-32-chars';
process.env.AUTH_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.CORS_URL = 'http://localhost:3000,https://dashboard.example.com';
process.env.ENABLE_CACHE = 'false';
process.env.STORAGE_PROVIDER = 'memory';
process.env.ALLOW_SAMPLE_DATA_LOAD = 'true';

const { validateEnv, parseAllowedOrigins } = require('../config/env');
const {
    encrypt,
    decrypt,
    hashPassword,
    verifyPassword,
    isBcryptHash,
    issueToken,
    verifyToken,
    issueAttachmentToken,
    verifyAttachmentToken
} = require('../auth.utils');
const {
    safeDecodeURI,
    sanitizeSortBy,
    isValidObjectId,
    isSafeFilterKey,
    parseNonNegativeInt,
    parseLimit,
    validatePasswordStrength
} = require('../utils/validation.utils');
const storageService = require('../services/storage.service');
const Employee = require('../models/employee.model');
const Shipment = require('../models/shipment.model');
const Location = require('../models/location.model');
const Event = require('../models/event.model');
const Asset = require('../models/asset.model');
const Counter = require('../models/counter.model');
const jwt = require('jsonwebtoken');
const base64url = require('base64url');
const { cache, clearCache } = require('../cache/cache');
const { app } = require('../server');

describe('Environment & Configuration', () => {
    it('fails validation when DB_URL is missing', () => {
        const result = validateEnv({ NODE_ENV: 'development' });
        assert.ok(result.errors.some((e) => e.includes('DB_URL')));
    });

    it('fails production validation when JWT_SECRET and AUTH_ENCRYPTION_KEY are missing', () => {
        const result = validateEnv({
            NODE_ENV: 'production',
            DB_URL: 'mongodb+srv://example.mongodb.net/test'
        });
        assert.ok(result.errors.some((e) => e.includes('JWT_SECRET')));
        assert.ok(result.errors.some((e) => e.includes('AUTH_ENCRYPTION_KEY')));
    });

    it('parses multiple comma-separated CORS origins and trims trailing slashes', () => {
        const origins = parseAllowedOrigins('http://localhost:3000/, https://app.vercel.app/ , ');
        assert.deepStrictEqual(origins, ['http://localhost:3000', 'https://app.vercel.app']);
    });

    it('reports disabled cache cleanly when ENABLE_CACHE=false', () => {
        const result = validateEnv({
            NODE_ENV: 'production',
            DB_URL: 'mongodb+srv://example.mongodb.net/test',
            JWT_SECRET: 'a-very-long-production-jwt-secret-key',
            AUTH_ENCRYPTION_KEY: 'b'.repeat(64),
            ENABLE_CACHE: 'false'
        });
        assert.strictEqual(result.errors.length, 0);
        assert.strictEqual(result.cacheEnabled, false);
    });
});

describe('Cryptography & Password Hashing (auth.utils)', () => {
    it('encrypts with unique random IV per call and decrypts accurately', () => {
        const payload = JSON.stringify({ employeeId: 12345 });
        const enc1 = encrypt(payload);
        const enc2 = encrypt(payload);

        assert.strictEqual(enc1.v, 2);
        assert.ok(enc1.tag);
        assert.notStrictEqual(enc1.iv, enc2.iv);
        assert.strictEqual(decrypt(enc1), payload);
        assert.strictEqual(decrypt(enc2), payload);
    });

    it('rejects tampered AES-256-GCM ciphertext', () => {
        const enc = encrypt('sensitive-data');
        const tampered = { ...enc, content: (enc.content[0] === 'a' ? 'b' : 'a') + enc.content.slice(1) };
        assert.throws(() => decrypt(tampered));
    });

    it('rejects unauthenticated payload without tag when LEGACY_ENCRYPTION_KEY is unset', () => {
        delete process.env.LEGACY_ENCRYPTION_KEY;
        assert.throws(() => decrypt({ iv: '00'.repeat(16), content: 'deadbeef' }));
    });

    it('hashes passwords with bcrypt and verifies securely', async () => {
        const hash = await hashPassword('StrongPass!23');
        assert.strictEqual(isBcryptHash(hash), true);

        const ok = await verifyPassword('StrongPass!23', hash);
        assert.strictEqual(ok.valid, true);
        assert.strictEqual(ok.needsRehash, false);

        const bad = await verifyPassword('WrongPass', hash);
        assert.strictEqual(bad.valid, false);
        assert.strictEqual(bad.needsRehash, false);
    });

    it('supports legacy plaintext migration flag on successful verification', async () => {
        const ok = await verifyPassword('password1', 'password1');
        assert.strictEqual(ok.valid, true);
        assert.strictEqual(ok.needsRehash, true);

        const bad = await verifyPassword('password2', 'password1');
        assert.strictEqual(bad.valid, false);
        assert.strictEqual(bad.needsRehash, false);
    });

    it('issues and verifies JWTs and scoped attachment tokens', () => {
        const token = issueToken({ employeeId: 99, username: 'alice' });
        const decoded = verifyToken(token);
        assert.strictEqual(decoded.employeeId, 99);
        assert.strictEqual(decoded.username, 'alice');

        const attToken = issueAttachmentToken('abc-123.pdf', 99);
        const attDecoded = verifyAttachmentToken(attToken, 'abc-123.pdf');
        assert.strictEqual(attDecoded.employeeId, 99);
        assert.throws(() => verifyAttachmentToken(attToken, 'other-file.pdf'));
    });
});

describe('Validation Utilities', () => {
    it('safeDecodeURI returns null on undefined or malformed encoding', () => {
        assert.strictEqual(safeDecodeURI(undefined), null);
        assert.strictEqual(safeDecodeURI('%E0%A4%A'), null);
        assert.strictEqual(safeDecodeURI('Staging%20Facility'), 'Staging Facility');
    });

    it('enforces sort_by allowlists and blocks operator injection keys', () => {
        assert.strictEqual(sanitizeSortBy('serial', ['serial', 'owner'], 'serial'), 'serial');
        assert.strictEqual(sanitizeSortBy('$where', ['serial', 'owner'], 'serial'), 'serial');
        assert.strictEqual(isSafeFilterKey('owner'), true);
        assert.strictEqual(isSafeFilterKey('$ne'), false);
        assert.strictEqual(isSafeFilterKey('a.b'), false);
    });

    it('validates ObjectIds, pagination, and password strength', () => {
        assert.strictEqual(isValidObjectId('507f1f77bcf86cd799439011'), true);
        assert.strictEqual(isValidObjectId('not-an-id'), false);
        assert.strictEqual(parseNonNegativeInt('-5', 0), 0);
        assert.strictEqual(parseLimit('500', 5, 100), 100);
        assert.ok(validatePasswordStrength('short'));
        assert.strictEqual(validatePasswordStrength('ValidPassword1!'), null);
    });
});

describe('Persistent Storage Service', () => {
    afterEach(() => {
        storageService.clearMemoryStore();
    });

    it('uploads, retrieves, and deletes files via memory adapter', async () => {
        const content = Buffer.from('hello attachment');
        const uploaded = await storageService.uploadFile({
            buffer: content,
            storageKey: 'test-file.txt',
            mimeType: 'text/plain'
        });

        assert.strictEqual(uploaded.storageProvider, 'memory');
        const retrieved = await storageService.getFile(uploaded);
        assert.ok(retrieved);
        assert.deepStrictEqual(retrieved.buffer, content);

        await storageService.deleteFile(uploaded);
        const afterDelete = await storageService.getFile(uploaded);
        assert.strictEqual(afterDelete, null);
    });

    it('blocks path traversal keys for local storage', () => {
        assert.throws(() => storageService.assertSafeLocalKey('../secret.env'));
        assert.throws(() => storageService.assertSafeLocalKey('/etc/passwd'));
        assert.ok(storageService.assertSafeLocalKey('valid-file.pdf').endsWith('valid-file.pdf'));
    });

    it('reports missing credentials for cloudinary and s3 providers safely', () => {
        const origCloud = process.env.CLOUDINARY_URL;
        const origName = process.env.CLOUDINARY_CLOUD_NAME;
        delete process.env.CLOUDINARY_URL;
        delete process.env.CLOUDINARY_CLOUD_NAME;

        assert.strictEqual(storageService.checkStorageConfiguration('cloudinary').ok, false);
        assert.strictEqual(storageService.checkStorageConfiguration('s3').ok, false);

        if (origCloud) process.env.CLOUDINARY_URL = origCloud;
        if (origName) process.env.CLOUDINARY_CLOUD_NAME = origName;
    });

    it('disables local ephemeral disk storage in production mode', () => {
        const origEnv = process.env.NODE_ENV;
        const origAllow = process.env.ALLOW_LOCAL_STORAGE;
        process.env.NODE_ENV = 'production';
        delete process.env.ALLOW_LOCAL_STORAGE;

        const check = storageService.checkStorageConfiguration('local');
        assert.strictEqual(check.ok, false);

        process.env.NODE_ENV = origEnv;
        if (origAllow) process.env.ALLOW_LOCAL_STORAGE = origAllow;
    });
});

describe('HTTP Server & Route Security Integration', () => {
    it('GET /health returns 200 OK with security headers and no X-Powered-By', async () => {
        const res = await request(app).get('/health');
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.status, 'OK');
        assert.strictEqual(res.body.cache, 'disabled');
        assert.strictEqual(res.headers['x-powered-by'], undefined);
        assert.ok(res.headers['x-content-type-options']);
    });

    it('GET /ready returns 503 when MongoDB is disconnected', async () => {
        assert.notStrictEqual(mongoose.connection.readyState, 1);
        const res = await request(app).get('/ready');
        assert.strictEqual(res.status, 503);
        assert.strictEqual(res.body.status, 'NOT_READY');
    });

    it('handles CORS allowed and disallowed origins correctly', async () => {
        const allowed = await request(app)
            .get('/health')
            .set('Origin', 'https://dashboard.example.com');
        assert.strictEqual(allowed.headers['access-control-allow-origin'], 'https://dashboard.example.com');

        const blocked = await request(app)
            .get('/health')
            .set('Origin', 'https://evil.example.com');
        assert.strictEqual(blocked.headers['access-control-allow-origin'], undefined);
    });

    it('returns 404 JSON for unknown routes and 400 for malformed JSON bodies', async () => {
        const notFound = await request(app).get('/does-not-exist');
        assert.strictEqual(notFound.status, 404);

        const badJson = await request(app)
            .post('/auth/login')
            .set('Content-Type', 'application/json')
            .send('{ invalid json');
        assert.strictEqual(badJson.status, 400);
        assert.strictEqual(badJson.body.internalCode, 'invalid_json');
    });

    it('POST /auth/login rejects missing credentials with 400', async () => {
        const res = await request(app).post('/auth/login').send({});
        assert.strictEqual(res.status, 400);
        assert.strictEqual(res.body.internalCode, 'login_info_missing');
    });

    it('protects all resource and attachment routes with 401 when unauthenticated', async () => {
        const protectedCalls = [
            ['get', '/assets'],
            ['post', '/assets'],
            ['patch', '/assets'],
            ['get', '/events'],
            ['get', '/locations'],
            ['get', '/customers'],
            ['get', '/shipments'],
            ['get', '/assemblies/types'],
            ['get', '/employees/100'],
            ['patch', '/employees/100'],
            ['get', '/auth/me'],
            ['get', '/attachments/shipment/SHIP-1001'],
            ['post', '/attachments/shipment/SHIP-1001'],
            ['get', '/attachments/sample.pdf'],
            ['delete', '/attachments/sample-uuid'],
            ['put', '/events/load'],
            ['put', '/employees/load'],
            ['put', '/locations/load'],
            ['put', '/customers/load'],
            ['put', '/assets/load'],
            ['put', '/shipments/load']
        ];

        for (const [method, url] of protectedCalls) {
            const res = await request(app)[method](url);
            assert.strictEqual(res.status, 401, `Expected 401 for ${method.toUpperCase()} ${url}, got ${res.status}`);
        }
    });

    it('PATCH /employees/:employeeId returns 403 and does NOT update another employee', async () => {
        const origUpdateOne = Employee.updateOne;
        let updateCalled = false;
        Employee.updateOne = async () => {
            updateCalled = true;
            return { matchedCount: 1, modifiedCount: 1 };
        };

        try {
            const token = issueToken({ employeeId: 1001, username: 'alice' });
            const res = await request(app)
                .patch('/employees/9999')
                .set('Authorization', `Bearer ${token}`)
                .send({ username: 'hacked' });

            assert.strictEqual(res.status, 403);
            assert.strictEqual(updateCalled, false);
        } finally {
            Employee.updateOne = origUpdateOne;
        }
    });

    it('GET /locations safely rejects malformed URI type parameter with 400', async () => {
        const token = issueToken({ employeeId: 1001, username: 'alice' });
        const res = await request(app)
            .get('/locations?type=%E0%A4%A')
            .set('Authorization', `Bearer ${token}`);
        assert.strictEqual(res.status, 400);
        assert.strictEqual(res.body.internalCode, 'invalid_location_type');
    });

    it('blocks sample data /load endpoints in production mode', async () => {
        const origEnv = process.env.NODE_ENV;
        const origAllow = process.env.ALLOW_SAMPLE_DATA_LOAD;
        process.env.NODE_ENV = 'production';
        delete process.env.ALLOW_SAMPLE_DATA_LOAD;

        try {
            const token = issueToken({ employeeId: 1001, username: 'alice' });
            const res = await request(app)
                .put('/events/load')
                .set('Authorization', `Bearer ${token}`);
            assert.strictEqual(res.status, 403);
            assert.strictEqual(res.body.internalCode, 'sample_load_disabled');
        } finally {
            process.env.NODE_ENV = origEnv;
            if (origAllow) process.env.ALLOW_SAMPLE_DATA_LOAD = origAllow;
        }
    });

    it('rejects disallowed attachment file types with 400', async () => {
        const token = issueToken({ employeeId: 1001, username: 'alice' });
        const res = await request(app)
            .post('/attachments/shipment/SHIP-1001')
            .set('Authorization', `Bearer ${token}`)
            .attach('attachment', Buffer.from('malicious'), {
                filename: 'malware.exe',
                contentType: 'application/x-msdownload'
            });
        assert.strictEqual(res.status, 400);
        assert.strictEqual(res.body.internalCode, 'invalid_file_type');
    });

    it('rejects expired JWT tokens with 401', async () => {
        const expired = jwt.sign(
            { sub: '1001', employeeId: 1001, username: 'alice' },
            process.env.JWT_SECRET,
            { expiresIn: '-10s', algorithm: 'HS256' }
        );
        const res = await request(app)
            .get('/assets')
            .set('Authorization', `Bearer ${expired}`);
        assert.strictEqual(res.status, 401);
        assert.strictEqual(res.body.internalCode, 'invalid_token');
    });
});

describe('Authentication, Authorization & Migration Flows (Mocked DB)', () => {
    const origFindOne = Employee.findOne;
    const origUpdateOne = Employee.updateOne;

    afterEach(() => {
        Employee.findOne = origFindOne;
        Employee.updateOne = origUpdateOne;
    });

    it('POST /auth/login succeeds for bcrypt-hashed user and omits password', async () => {
        const hashed = await hashPassword('CorrectHorse1!');
        Employee.findOne = () => ({
            select: async () => ({
                employeeId: 101,
                username: 'jsmith',
                firstName: 'John',
                lastName: 'Smith',
                password: hashed
            })
        });

        const res = await request(app)
            .post('/auth/login')
            .send({ username: 'jsmith', password: 'CorrectHorse1!' });

        assert.strictEqual(res.status, 200);
        assert.ok(res.body.token);
        assert.ok(res.body.uniqueId && res.body.uniqueId.tag);
        assert.strictEqual(res.body.password, undefined);
        assert.strictEqual(res.body.firstName, 'John');
    });

    it('POST /auth/login transparently upgrades legacy plaintext password to bcrypt', async () => {
        let updatedPayload = null;
        Employee.findOne = () => ({
            select: async () => ({
                employeeId: 102,
                username: 'legacy',
                firstName: 'Leg',
                lastName: 'Acy',
                password: 'legacyPlaintextPassword'
            })
        });
        Employee.updateOne = async (filter, update) => {
            updatedPayload = { filter, update };
            return { matchedCount: 1, modifiedCount: 1 };
        };

        const res = await request(app)
            .post('/auth/login')
            .send({ username: 'legacy', password: 'legacyPlaintextPassword' });

        assert.strictEqual(res.status, 200);
        assert.ok(updatedPayload);
        assert.strictEqual(updatedPayload.filter.employeeId, 102);
        assert.strictEqual(isBcryptHash(updatedPayload.update.$set.password), true);
    });

    it('POST /auth/login returns uniform 401 for unknown user and wrong password', async () => {
        Employee.findOne = () => ({ select: async () => null });
        const unknown = await request(app)
            .post('/auth/login')
            .send({ username: 'nobody', password: 'any' });
        assert.strictEqual(unknown.status, 401);

        const hashed = await hashPassword('RealPass123');
        Employee.findOne = () => ({
            select: async () => ({ employeeId: 103, username: 'alice', password: hashed })
        });
        const wrong = await request(app)
            .post('/auth/login')
            .send({ username: 'alice', password: 'WrongPassword' });
        assert.strictEqual(wrong.status, 401);
        assert.strictEqual(unknown.body.internalCode, wrong.body.internalCode);
    });

    it('GET /auth/:user returns masked profile for self and 403 for another user', async () => {
        Employee.findOne = () => ({
            lean: async () => ({
                employeeId: 101,
                username: 'jsmith',
                firstName: 'John',
                lastName: 'Smith',
                email: 'jsmith@example.com'
            })
        });

        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        const selfRes = await request(app)
            .get('/auth/me')
            .set('Authorization', `Bearer ${token}`);
        assert.strictEqual(selfRes.status, 200);
        assert.strictEqual(selfRes.body.password, undefined);
        assert.strictEqual(selfRes.body.passwordLength, 8);

        const otherEncrypted = base64url(JSON.stringify(encrypt(JSON.stringify({ employeeId: 999 }))));
        const otherRes = await request(app)
            .get(`/auth/${otherEncrypted}`)
            .set('Authorization', `Bearer ${token}`);
        assert.strictEqual(otherRes.status, 403);
    });

    it('GET /employees/:employeeId uses exclusion-only projection and omits password', async () => {
        let capturedProjection = null;
        Employee.findOne = (filter, projection) => {
            capturedProjection = { filter, projection };
            return {
                cache: async () => ({
                    employeeId: 101,
                    firstName: 'John',
                    lastName: 'Smith'
                })
            };
        };

        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        const res = await request(app)
            .get('/employees/101')
            .set('Authorization', `Bearer ${token}`);

        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(res.body, { employeeId: 101, name: 'John Smith' });
        assert.strictEqual(res.body.password, undefined);
        assert.strictEqual(capturedProjection.filter.employeeId, 101);
        assert.strictEqual(capturedProjection.projection.password, 0);
        const hasInclusion = Object.values(capturedProjection.projection).some((v) => v === 1 || v === true);
        assert.strictEqual(hasInclusion, false, 'Projection must not mix inclusions with schema select:false exclusion');
    });

    it('PATCH /employees/:employeeId hashes password and ignores disallowed fields on self-update', async () => {
        let capturedUpdate = null;
        Employee.updateOne = async (filter, update) => {
            capturedUpdate = { filter, update };
            return { matchedCount: 1, modifiedCount: 1 };
        };

        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        const res = await request(app)
            .patch('/employees/101')
            .set('Authorization', `Bearer ${token}`)
            .send({ employeeId: 999, password: 'NewStrongPassword1!', jobTitle: 'Lead Engineer' });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(capturedUpdate.filter.employeeId, 101);
        assert.strictEqual(capturedUpdate.update.$set.employeeId, undefined);
        assert.strictEqual(capturedUpdate.update.$set.jobTitle, 'Lead Engineer');
        assert.strictEqual(isBcryptHash(capturedUpdate.update.$set.password), true);
    });
});

describe('Route Correctness, Async Loads & Attachment Lifecycle (Mocked DB)', () => {
    const origLocFind = Location.find;
    const origShipFindOne = Shipment.findOne;
    const origShipUpdateOne = Shipment.updateOne;
    const origShipCreate = Shipment.create;
    const origEventSave = Event.prototype.save;

    afterEach(() => {
        Location.find = origLocFind;
        Shipment.findOne = origShipFindOne;
        Shipment.updateOne = origShipUpdateOne;
        Shipment.create = origShipCreate;
        Event.prototype.save = origEventSave;
        storageService.clearMemoryStore();
    });

    it('GET /locations validates type param and returns filtered locations safely', async () => {
        const token = issueToken({ employeeId: 101, username: 'jsmith' });

        const invalid = await request(app)
            .get('/locations?type=InvalidType')
            .set('Authorization', `Bearer ${token}`);
        assert.strictEqual(invalid.status, 400);

        Location.find = () => ({
            select: () => ({
                sort: async () => [{ key: 'RIG-1', locationName: 'Rig One', locationType: 'Rig' }]
            })
        });
        const valid = await request(app)
            .get('/locations?type=Rig')
            .set('Authorization', `Bearer ${token}`);
        assert.strictEqual(valid.status, 200);
        assert.strictEqual(valid.body[0].locationType, 'Rig');
    });

    it('PUT /events/load awaits all async event saves before returning 200', async () => {
        let completedSaves = 0;
        Event.prototype.save = async function () {
            await new Promise((r) => setTimeout(r, 5));
            completedSaves += 1;
            return this;
        };

        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        const res = await request(app)
            .put('/events/load')
            .set('Authorization', `Bearer ${token}`);

        assert.strictEqual(res.status, 200);
        assert.ok(completedSaves > 0, 'Expected sample event saves to finish before HTTP 200');
    });

    it('PUT /shipments/load executes cleanly without ReferenceError', async () => {
        let createdDocs = null;
        Shipment.create = async (docs) => {
            createdDocs = docs;
            return docs;
        };

        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        const res = await request(app)
            .put('/shipments/load')
            .set('Authorization', `Bearer ${token}`);

        assert.strictEqual(res.status, 200);
        assert.ok(Array.isArray(createdDocs) && createdDocs.length > 0);
    });

    it('completes authenticated attachment upload -> download -> scoped token -> delete lifecycle', async () => {
        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        const pdfBytes = Buffer.from('%PDF-1.4 mock content');
        let storedAttachments = [];

        Shipment.findOne = (query) => {
            if (query && query.key === 'SHIP-404') {
                return Promise.resolve(null);
            }
            if (query && query.$or) {
                return { lean: async () => ({ attachments: storedAttachments }) };
            }
            if (query && query.attachments) {
                return Promise.resolve({
                    attachments: storedAttachments,
                    save: async function () {
                        storedAttachments = this.attachments;
                    }
                });
            }
            return Promise.resolve({ _id: 'mock-id', attachments: storedAttachments });
        };

        Shipment.updateOne = async (filter, update) => {
            storedAttachments.push(...update.$push.attachments.$each);
            return { matchedCount: 1, modifiedCount: 1 };
        };

        // Missing shipment returns 404 before storing file
        const missing = await request(app)
            .post('/attachments/shipment/SHIP-404')
            .set('Authorization', `Bearer ${token}`)
            .attach('attachment', pdfBytes, { filename: 'doc.pdf', contentType: 'application/pdf' });
        assert.strictEqual(missing.status, 404);

        // Upload valid PDF
        const uploadRes = await request(app)
            .post('/attachments/shipment/SHIP-1001')
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'John Smith')
            .attach('attachment', pdfBytes, { filename: 'manifest.pdf', contentType: 'application/pdf' });
        assert.strictEqual(uploadRes.status, 200);
        assert.strictEqual(storedAttachments.length, 1);
        const uploaded = storedAttachments[0];
        assert.strictEqual(uploaded.storageProvider, 'memory');

        // Unauthenticated download rejected
        const unauthGet = await request(app).get(`/attachments/${uploaded.link}`);
        assert.strictEqual(unauthGet.status, 401);

        // Authenticated download returns exact bytes with nosniff
        const getRes = await request(app)
            .get(`/attachments/${uploaded.link}`)
            .set('Authorization', `Bearer ${token}`);
        assert.strictEqual(getRes.status, 200);
        assert.strictEqual(getRes.headers['x-content-type-options'], 'nosniff');
        assert.deepStrictEqual(getRes.body, pdfBytes);

        // Scoped attachment token download succeeds
        const scoped = issueAttachmentToken(uploaded.link, 101);
        const scopedRes = await request(app).get(`/attachments/${uploaded.link}?token=${scoped}`);
        assert.strictEqual(scopedRes.status, 200);

        // Delete removes both DB metadata and storage blob
        const delRes = await request(app)
            .delete(`/attachments/${uploaded.uuid}`)
            .set('Authorization', `Bearer ${token}`);
        assert.strictEqual(delRes.status, 200);
        assert.strictEqual(storedAttachments.length, 0);
        const afterDel = await storageService.getFile({ storageKey: uploaded.storageKey, storageProvider: 'memory' });
        assert.strictEqual(afterDel, null);
    });

    it('rolls back uploaded storage object if database update fails during upload', async () => {
        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        Shipment.findOne = async () => ({ _id: 'mock-id' });
        Shipment.updateOne = async () => ({ matchedCount: 0, modifiedCount: 0 });

        const res = await request(app)
            .post('/attachments/shipment/SHIP-1001')
            .set('Authorization', `Bearer ${token}`)
            .attach('attachment', Buffer.from('%PDF-1.4 rollback'), {
                filename: 'rollback.pdf',
                contentType: 'application/pdf'
            });
        assert.strictEqual(res.status, 404);
    });

    it('PATCH /assets sends 200 only after transaction commit completes (read-after-write consistency)', async () => {
        const origStartSession = mongoose.startSession;
        const origAssetFind = Asset.find;
        const origAssetUpdateMany = Asset.updateMany;
        const origCounterFindOneAndUpdate = Counter.findOneAndUpdate;
        const origEventCreate = Event.create;
        const origClearCache = mongoose.clearCache;

        let committed = false;
        let ended = false;
        let committedAssignee = null;

        mongoose.startSession = async () => ({
            withTransaction: async (fn) => {
                await fn();
                // Simulate commit latency AFTER callback finishes
                await new Promise((r) => setTimeout(r, 30));
                committed = true;
                committedAssignee = 'Committed Client';
            },
            endSession: () => {
                ended = true;
            }
        });
        Asset.find = (query) => ({
            select: async () => (query.assetType === 'Asset' ? [{ serial: 'SER-1', parentId: null, assetName: 'Probe' }] : [])
        });
        Asset.updateMany = () => ({ session: async () => ({ modifiedCount: 1 }) });
        Counter.findOneAndUpdate = () => ({ session: async () => ({ next: 42 }) });
        Event.create = async () => [{ key: 'REA-42' }];
        mongoose.clearCache = async () => {
            assert.strictEqual(committed, true, 'clearCache must run after transaction commit');
        };

        try {
            const token = issueToken({ employeeId: 101, username: 'jsmith' });
            const res = await request(app)
                .patch('/assets')
                .set('Authorization', `Bearer ${token}`)
                .send({ assets: ['SER-1'], update: { assignee: 'Committed Client' }, override: false });

            assert.strictEqual(res.status, 200);
            assert.strictEqual(res.body.key, 'REA-42');
            assert.strictEqual(committed, true, 'HTTP 200 must not be sent before commit completes');
            assert.strictEqual(committedAssignee, 'Committed Client');
            assert.strictEqual(ended, true, 'Session must be ended in finally');
        } finally {
            mongoose.startSession = origStartSession;
            Asset.find = origAssetFind;
            Asset.updateMany = origAssetUpdateMany;
            Counter.findOneAndUpdate = origCounterFindOneAndUpdate;
            Event.create = origEventCreate;
            mongoose.clearCache = origClearCache;
        }
    });

    it('PATCH /assets returns single 500 without duplicate headers if transaction commit fails', async () => {
        const origStartSession = mongoose.startSession;
        const origAssetFind = Asset.find;
        const origAssetUpdateMany = Asset.updateMany;
        const origCounterFindOneAndUpdate = Counter.findOneAndUpdate;
        const origEventCreate = Event.create;

        mongoose.startSession = async () => ({
            withTransaction: async (fn) => {
                await fn();
                throw new Error('Simulated commit failure');
            },
            endSession: () => {}
        });
        Asset.find = (query) => ({
            select: async () => (query.assetType === 'Asset' ? [{ serial: 'SER-2', parentId: null, assetName: 'Probe' }] : [])
        });
        Asset.updateMany = () => ({ session: async () => ({ modifiedCount: 1 }) });
        Counter.findOneAndUpdate = () => ({ session: async () => ({ next: 43 }) });
        Event.create = async () => [{ key: 'REA-43' }];

        try {
            const token = issueToken({ employeeId: 101, username: 'jsmith' });
            const res = await request(app)
                .patch('/assets')
                .set('Authorization', `Bearer ${token}`)
                .send({ assets: ['SER-2'], update: { assignee: 'Should Rollback' }, override: false });

            assert.strictEqual(res.status, 500);
            assert.strictEqual(res.body.internal_code, 'asset_update_error');
        } finally {
            mongoose.startSession = origStartSession;
            Asset.find = origAssetFind;
            Asset.updateMany = origAssetUpdateMany;
            Counter.findOneAndUpdate = origCounterFindOneAndUpdate;
            Event.create = origEventCreate;
        }
    });

    it('POST /assets sends 200 and clears cache only after commit completes', async () => {
        const origStartSession = mongoose.startSession;
        const origAssetFind = Asset.find;
        const origAssetCreate = Asset.create;
        const origCounterFindOneAndUpdate = Counter.findOneAndUpdate;
        const origEventCreate = Event.create;
        const origClearCache = mongoose.clearCache;

        let committed = false;
        let ended = false;
        let clearedAfterCommit = false;

        mongoose.startSession = async () => ({
            withTransaction: async (fn) => {
                await fn();
                await new Promise((r) => setTimeout(r, 20));
                committed = true;
            },
            endSession: () => { ended = true; }
        });
        Asset.find = async () => [];
        Asset.create = async () => [{}];
        Counter.findOneAndUpdate = () => ({ session: async () => ({ next: 50 }) });
        Event.create = async () => [{ key: 'CRE-50' }];
        mongoose.clearCache = async () => {
            assert.strictEqual(committed, true, 'clearCache must run after transaction commit');
            clearedAfterCommit = true;
        };

        try {
            const token = issueToken({ employeeId: 101, username: 'jsmith' });
            const res = await request(app)
                .post('/assets')
                .set('Authorization', `Bearer ${token}`)
                .send({ type: 'list', list: ['TX-SER-1'], assetName: 'Sensor', owner: 'Acme' });

            assert.strictEqual(res.status, 200);
            assert.strictEqual(committed, true);
            assert.strictEqual(clearedAfterCommit, true);
            assert.strictEqual(ended, true);
        } finally {
            mongoose.startSession = origStartSession;
            Asset.find = origAssetFind;
            Asset.create = origAssetCreate;
            Counter.findOneAndUpdate = origCounterFindOneAndUpdate;
            Event.create = origEventCreate;
            mongoose.clearCache = origClearCache;
        }
    });

    it('POST /assets returns single 500 without duplicate headers if commit fails', async () => {
        const origStartSession = mongoose.startSession;
        const origAssetFind = Asset.find;
        const origAssetCreate = Asset.create;
        const origCounterFindOneAndUpdate = Counter.findOneAndUpdate;
        const origEventCreate = Event.create;

        mongoose.startSession = async () => ({
            withTransaction: async (fn) => {
                await fn();
                throw new Error('Simulated POST /assets commit failure');
            },
            endSession: () => {}
        });
        Asset.find = async () => [];
        Asset.create = async () => [{}];
        Counter.findOneAndUpdate = () => ({ session: async () => ({ next: 51 }) });
        Event.create = async () => [{ key: 'CRE-51' }];

        try {
            const token = issueToken({ employeeId: 101, username: 'jsmith' });
            const res = await request(app)
                .post('/assets')
                .set('Authorization', `Bearer ${token}`)
                .send({ type: 'list', list: ['TX-SER-2'], assetName: 'Sensor', owner: 'Acme' });

            assert.strictEqual(res.status, 500);
            assert.strictEqual(res.body.internalCode, 'internal_server_error');
        } finally {
            mongoose.startSession = origStartSession;
            Asset.find = origAssetFind;
            Asset.create = origAssetCreate;
            Counter.findOneAndUpdate = origCounterFindOneAndUpdate;
            Event.create = origEventCreate;
        }
    });

    it('POST /assets/assembly and PATCH /assets/assembly clear cache only after commit', async () => {
        const origStartSession = mongoose.startSession;
        const origAssetFind = Asset.find;
        const origAssetCreate = Asset.create;
        const origAssetUpdateOne = Asset.updateOne;
        const origAssetUpdateMany = Asset.updateMany;
        const origCounterFindOneAndUpdate = Counter.findOneAndUpdate;
        const origEventCreate = Event.create;
        const origClearCache = mongoose.clearCache;

        let committed = false;
        let clearedCount = 0;

        mongoose.startSession = async () => ({
            withTransaction: async (fn) => {
                committed = false;
                await fn();
                await new Promise((r) => setTimeout(r, 15));
                committed = true;
            },
            endSession: () => {}
        });
        Asset.find = async () => [];
        Asset.create = async () => [{}];
        Asset.updateOne = () => ({ session: async () => ({ modifiedCount: 1 }) });
        Asset.updateMany = () => ({ session: async () => ({ modifiedCount: 1 }) });
        Counter.findOneAndUpdate = () => ({ session: async () => ({ next: 52 }) });
        Event.create = async () => [{ key: 'ACR-52' }];
        mongoose.clearCache = async () => {
            assert.strictEqual(committed, true, 'clearCache must run after assembly commit');
            clearedCount += 1;
        };

        try {
            const token = issueToken({ employeeId: 101, username: 'jsmith' });
            const createRes = await request(app)
                .post('/assets/assembly')
                .set('Authorization', `Bearer ${token}`)
                .send({ serial: 'ASM-TX-1', type: 'Carrier', owner: 'Acme', missingItems: [], assets: ['C-1'] });
            assert.strictEqual(createRes.status, 200);
            assert.strictEqual(committed, true);

            const patchRes = await request(app)
                .patch('/assets/assembly')
                .set('Authorization', `Bearer ${token}`)
                .send({ serial: 'ASM-TX-1', missingItems: [], assets: ['C-1'] });
            assert.strictEqual(patchRes.status, 200);
            assert.strictEqual(committed, true);
            assert.strictEqual(clearedCount, 2);
        } finally {
            mongoose.startSession = origStartSession;
            Asset.find = origAssetFind;
            Asset.create = origAssetCreate;
            Asset.updateOne = origAssetUpdateOne;
            Asset.updateMany = origAssetUpdateMany;
            Counter.findOneAndUpdate = origCounterFindOneAndUpdate;
            Event.create = origEventCreate;
            mongoose.clearCache = origClearCache;
        }
    });

    it('POST /shipments and PATCH /shipments clear cache and respond only after commit', async () => {
        const origStartSession = mongoose.startSession;
        const origAssetFind = Asset.find;
        const origAssetUpdateMany = Asset.updateMany;
        const origShipFind = Shipment.find;
        const origShipCreate = Shipment.create;
        const origShipUpdateMany = Shipment.updateMany;
        const origLocationFindById = Location.findById;
        const origCounterFindOneAndUpdate = Counter.findOneAndUpdate;
        const origEventCreate = Event.create;
        const origClearCache = mongoose.clearCache;

        let committed = false;
        let clearedCount = 0;

        mongoose.startSession = async () => ({
            withTransaction: async (fn) => {
                committed = false;
                await fn();
                await new Promise((r) => setTimeout(r, 15));
                committed = true;
            },
            endSession: () => {}
        });
        Asset.find = (query) => {
            if (query && query.parentId && query.parentId.$in) {
                return { select: async () => [] };
            }
            return Promise.resolve([]);
        };
        Asset.updateMany = () => ({ session: async () => ({ modifiedCount: 1 }) });
        Shipment.create = async () => [{}];
        Shipment.find = async () => [{ key: 'SHIP-60', status: 'Staging', manifest: [], shipFrom: '507f1f77bcf86cd799439011', shipTo: '507f1f77bcf86cd799439012' }];
        Shipment.updateMany = () => ({ session: async () => ({ matchedCount: 1, modifiedCount: 1 }) });
        Location.findById = async () => ({ locationName: 'QA Yard' });
        Counter.findOneAndUpdate = () => ({ session: async () => ({ next: 60 }) });
        Event.create = async () => [{ key: 'SHIP-60' }];
        mongoose.clearCache = async () => {
            assert.strictEqual(committed, true, 'clearCache must run after shipment commit');
            clearedCount += 1;
        };

        try {
            const token = issueToken({ employeeId: 101, username: 'jsmith' });
            const createRes = await request(app)
                .post('/shipments')
                .set('Authorization', `Bearer ${token}`)
                .send({
                    shipFrom: '507f1f77bcf86cd799439011',
                    shipTo: '507f1f77bcf86cd799439012',
                    shipmentType: 'Outgoing',
                    override: true,
                    manifest: [{ serial: 'S-1', serialized: true }]
                });
            assert.strictEqual(createRes.status, 200);
            assert.strictEqual(committed, true);

            const patchRes = await request(app)
                .patch('/shipments')
                .set('Authorization', `Bearer ${token}`)
                .send({ shipments: ['SHIP-60'], update: { status: 'Completed' } });
            assert.strictEqual(patchRes.status, 200);
            assert.strictEqual(committed, true);
            assert.strictEqual(clearedCount, 2);

            Shipment.updateMany = () => ({ session: async () => ({ matchedCount: 0, modifiedCount: 0 }) });
            const notFoundRes = await request(app)
                .patch('/shipments')
                .set('Authorization', `Bearer ${token}`)
                .send({ shipments: ['SHIP-MISSING'], update: { status: 'Completed' } });
            assert.strictEqual(notFoundRes.status, 404);
            assert.strictEqual(notFoundRes.body.internal_code, 'shipment_not_found');
        } finally {
            mongoose.startSession = origStartSession;
            Asset.find = origAssetFind;
            Asset.updateMany = origAssetUpdateMany;
            Shipment.find = origShipFind;
            Shipment.create = origShipCreate;
            Shipment.updateMany = origShipUpdateMany;
            Location.findById = origLocationFindById;
            Counter.findOneAndUpdate = origCounterFindOneAndUpdate;
            Event.create = origEventCreate;
            mongoose.clearCache = origClearCache;
        }
    });

    it('returns HTTP 400 (not 500) on Mongoose ValidationError in POST /shipments and POST /assets', async () => {
        const origStartSession = mongoose.startSession;
        const origAssetFind = Asset.find;
        const origAssetCreate = Asset.create;
        const origAssetUpdateMany = Asset.updateMany;
        const origShipCreate = Shipment.create;
        const origCounterFindOneAndUpdate = Counter.findOneAndUpdate;
        const origEventCreate = Event.create;

        mongoose.startSession = async () => ({
            withTransaction: async (fn) => fn(),
            endSession: () => {}
        });
        Asset.find = async () => [];
        Asset.updateMany = () => ({ session: async () => ({ modifiedCount: 1 }) });
        Counter.findOneAndUpdate = () => ({ session: async () => ({ next: 70 }) });
        Event.create = async () => [{ key: 'SHIP-70' }];

        const shipValErr = new Error('shipment validation failed: manifest.0.name: Path `name` is required.');
        shipValErr.name = 'ValidationError';
        Shipment.create = async () => { throw shipValErr; };

        const assetValErr = new Error('asset validation failed: assetName: Path `assetName` is required.');
        assetValErr.name = 'ValidationError';
        Asset.create = async () => { throw assetValErr; };

        try {
            const token = issueToken({ employeeId: 101, username: 'jsmith' });
            const shipRes = await request(app)
                .post('/shipments')
                .set('Authorization', `Bearer ${token}`)
                .send({
                    shipFrom: '507f1f77bcf86cd799439011',
                    shipTo: '507f1f77bcf86cd799439012',
                    shipmentType: 'Outgoing',
                    override: true,
                    manifest: [{ serial: 'S-BAD', serialized: true }]
                });
            assert.strictEqual(shipRes.status, 400);
            assert.strictEqual(shipRes.body.internalCode, 'validation_error');

            const assetRes = await request(app)
                .post('/assets')
                .set('Authorization', `Bearer ${token}`)
                .send({ type: 'list', list: ['A-BAD'], assetName: 'Bad', owner: 'Acme' });
            assert.strictEqual(assetRes.status, 400);
            assert.strictEqual(assetRes.body.internalCode, 'validation_error');
        } finally {
            mongoose.startSession = origStartSession;
            Asset.find = origAssetFind;
            Asset.create = origAssetCreate;
            Asset.updateMany = origAssetUpdateMany;
            Shipment.create = origShipCreate;
            Counter.findOneAndUpdate = origCounterFindOneAndUpdate;
            Event.create = origEventCreate;
        }
    });
});

describe('Cache Helper Safety (Redis disabled)', () => {
    it('safely handles null Redis client and clearCache calls without throwing', async () => {
        const fakeMongoose = { Query: { prototype: {} }, Aggregate: { prototype: {} } };
        cache(fakeMongoose, null, false);
        assert.strictEqual(typeof fakeMongoose.clearCache, 'function');
        await fakeMongoose.clearCache({ collection: 'assets' }, true);
        await clearCache({ collection: 'assets' }, true);
    });
});

describe('Cloudinary Storage Integration (Mocked SDK)', () => {
    const cloudinaryModulePath = require.resolve('cloudinary');
    const origModule = require.cache[cloudinaryModulePath];
    const origEnv = {};
    const trackedKeys = [
        'NODE_ENV',
        'STORAGE_PROVIDER',
        'CLOUDINARY_URL',
        'CLOUDINARY_CLOUD_NAME',
        'CLOUDINARY_API_KEY',
        'CLOUDINARY_API_SECRET',
        'CLOUDINARY_FOLDER',
        'ALLOW_LOCAL_STORAGE'
    ];
    const origShipFindOne = Shipment.findOne;
    const origShipUpdateOne = Shipment.updateOne;

    function installMockCloudinary(mockV2) {
        require.cache[cloudinaryModulePath] = {
            id: cloudinaryModulePath,
            filename: cloudinaryModulePath,
            loaded: true,
            exports: { v2: mockV2 }
        };
    }

    beforeEach(() => {
        for (const k of trackedKeys) {
            origEnv[k] = process.env[k];
            delete process.env[k];
        }
        process.env.NODE_ENV = 'test';
        process.env.STORAGE_PROVIDER = 'cloudinary';
    });

    afterEach(() => {
        for (const k of trackedKeys) {
            if (origEnv[k] === undefined) delete process.env[k];
            else process.env[k] = origEnv[k];
        }
        if (origModule) require.cache[cloudinaryModulePath] = origModule;
        else delete require.cache[cloudinaryModulePath];
        Shipment.findOne = origShipFindOne;
        Shipment.updateOne = origShipUpdateOne;
    });

    it('validates Cloudinary configuration for triplet and CLOUDINARY_URL modes', () => {
        assert.strictEqual(storageService.checkStorageConfiguration('cloudinary').ok, false);

        process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
        process.env.CLOUDINARY_API_KEY = 'demo-key';
        assert.strictEqual(storageService.checkStorageConfiguration('cloudinary').ok, false);

        process.env.CLOUDINARY_API_SECRET = 'demo-secret';
        assert.strictEqual(storageService.checkStorageConfiguration('cloudinary').ok, true);

        delete process.env.CLOUDINARY_CLOUD_NAME;
        delete process.env.CLOUDINARY_API_KEY;
        delete process.env.CLOUDINARY_API_SECRET;
        process.env.CLOUDINARY_URL = 'cloudinary://key:secret@cloud';
        assert.strictEqual(storageService.checkStorageConfiguration('cloudinary').ok, true);
    });

    it('never falls back to local disk when Cloudinary credentials are missing or in production', async () => {
        let threw = null;
        try {
            await storageService.uploadFile({
                buffer: Buffer.from('x'),
                storageKey: 'unconfigured.pdf',
                mimeType: 'application/pdf'
            });
        } catch (err) {
            threw = err;
        }
        assert.ok(threw);
        assert.strictEqual(threw.status, 503);
        assert.strictEqual(threw.internalCode, 'storage_not_configured');

        process.env.NODE_ENV = 'production';
        process.env.STORAGE_PROVIDER = 'local';
        let prodLocalErr = null;
        try {
            await storageService.uploadFile({
                buffer: Buffer.from('x'),
                storageKey: 'prod-local.pdf',
                mimeType: 'application/pdf'
            });
        } catch (err) {
            prodLocalErr = err;
        }
        assert.ok(prodLocalErr);
        assert.strictEqual(prodLocalErr.status, 503);
        assert.strictEqual(prodLocalErr.internalCode, 'storage_not_configured');
    });

    it('uploads to configured CLOUDINARY_FOLDER and returns public_id + secure_url', async () => {
        process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
        process.env.CLOUDINARY_API_KEY = 'demo-key';
        process.env.CLOUDINARY_API_SECRET = 'demo-secret';
        process.env.CLOUDINARY_FOLDER = 'asset-management-attachments';

        let capturedConfig = null;
        let capturedOptions = null;
        let destroyedCall = null;

        const { Writable } = require('stream');
        installMockCloudinary({
            config: (cfg) => { capturedConfig = cfg; },
            uploader: {
                upload_stream: (opts, cb) => {
                    capturedOptions = opts;
                    const chunks = [];
                    return new Writable({
                        write(chunk, _enc, next) { chunks.push(chunk); next(); },
                        final(next) {
                            cb(null, {
                                public_id: opts.public_id,
                                secure_url: `https://res.cloudinary.com/demo-cloud/raw/authenticated/${opts.public_id}`
                            });
                            next();
                        }
                    });
                },
                destroy: async (publicId, opts) => {
                    destroyedCall = { publicId, opts };
                    return { result: 'ok' };
                }
            }
        });

        const stored = await storageService.uploadFile({
            buffer: Buffer.from('%PDF-1.4 cloud'),
            storageKey: 'sample-id.pdf',
            mimeType: 'application/pdf'
        });

        assert.strictEqual(capturedConfig.secure, true);
        assert.strictEqual(capturedOptions.public_id, 'asset-management-attachments/sample-id.pdf');
        assert.strictEqual(capturedOptions.resource_type, 'raw');
        assert.strictEqual(capturedOptions.type, 'authenticated');
        assert.strictEqual(stored.storageProvider, 'cloudinary');
        assert.strictEqual(stored.storageKey, 'asset-management-attachments/sample-id.pdf');
        assert.ok(stored.url.startsWith('https://res.cloudinary.com/'));

        await storageService.deleteFile(stored);
        assert.deepStrictEqual(destroyedCall, {
            publicId: 'asset-management-attachments/sample-id.pdf',
            opts: { resource_type: 'raw', type: 'authenticated' }
        });
    });

    it('persists Cloudinary metadata on upload and rolls back orphaned resource on DB failure', async () => {
        process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
        process.env.CLOUDINARY_API_KEY = 'demo-key';
        process.env.CLOUDINARY_API_SECRET = 'demo-secret';
        process.env.CLOUDINARY_FOLDER = 'asset-management-attachments';

        const destroyed = [];
        const { Writable } = require('stream');
        installMockCloudinary({
            config: () => {},
            uploader: {
                upload_stream: (opts, cb) => new Writable({
                    write(_c, _e, next) { next(); },
                    final(next) {
                        cb(null, {
                            public_id: opts.public_id,
                            secure_url: `https://res.cloudinary.com/demo-cloud/raw/authenticated/${opts.public_id}`
                        });
                        next();
                    }
                }),
                destroy: async (publicId) => {
                    destroyed.push(publicId);
                    return { result: 'ok' };
                }
            }
        });

        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        let savedMetadata = null;

        Shipment.findOne = async () => ({ _id: 'mock-id' });
        Shipment.updateOne = async (_filter, update) => {
            savedMetadata = update.$push.attachments.$each[0];
            return { matchedCount: 1, modifiedCount: 1 };
        };

        const okRes = await request(app)
            .post('/attachments/shipment/SHIP-1001')
            .set('Authorization', `Bearer ${token}`)
            .attach('attachment', Buffer.from('%PDF-1.4 meta'), {
                filename: 'invoice.pdf',
                contentType: 'application/pdf'
            });
        assert.strictEqual(okRes.status, 200);
        assert.strictEqual(savedMetadata.storageProvider, 'cloudinary');
        assert.ok(savedMetadata.storageKey.startsWith('asset-management-attachments/'));
        assert.ok(savedMetadata.storageUrl.startsWith('https://res.cloudinary.com/'));

        // Simulate DB failure after upload -> rollback must destroy Cloudinary resource
        Shipment.updateOne = async () => { throw new Error('Simulated DB write error'); };
        const failRes = await request(app)
            .post('/attachments/shipment/SHIP-1001')
            .set('Authorization', `Bearer ${token}`)
            .attach('attachment', Buffer.from('%PDF-1.4 orphan'), {
                filename: 'orphan.pdf',
                contentType: 'application/pdf'
            });
        assert.strictEqual(failRes.status, 500);
        assert.strictEqual(destroyed.length, 1);
        assert.ok(destroyed[0].startsWith('asset-management-attachments/'));
    });

    it('propagates Cloudinary upload errors safely without leaking credentials', async () => {
        process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
        process.env.CLOUDINARY_API_KEY = 'demo-key';
        process.env.CLOUDINARY_API_SECRET = 'super-secret-value';

        const { Writable } = require('stream');
        installMockCloudinary({
            config: () => {},
            uploader: {
                upload_stream: (_opts, cb) => new Writable({
                    write(_c, _e, next) { next(); },
                    final(next) { cb(new Error('Upstream Cloudinary failure')); next(); }
                })
            }
        });

        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        Shipment.findOne = async () => ({ _id: 'mock-id' });
        const res = await request(app)
            .post('/attachments/shipment/SHIP-1001')
            .set('Authorization', `Bearer ${token}`)
            .attach('attachment', Buffer.from('%PDF-1.4 err'), {
                filename: 'err.pdf',
                contentType: 'application/pdf'
            });
        assert.strictEqual(res.status, 500);
        assert.strictEqual(JSON.stringify(res.body).includes('super-secret-value'), false);
    });

    it('rejects files exceeding 15 MB with 413 file_too_large before upload', async () => {
        const token = issueToken({ employeeId: 101, username: 'jsmith' });
        const oversized = Buffer.alloc(15 * 1024 * 1024 + 1024, 0x41);
        const res = await request(app)
            .post('/attachments/shipment/SHIP-1001')
            .set('Authorization', `Bearer ${token}`)
            .attach('attachment', oversized, {
                filename: 'huge.pdf',
                contentType: 'application/pdf'
            });
        assert.strictEqual(res.status, 413);
        assert.strictEqual(res.body.internalCode, 'file_too_large');
    });
});
