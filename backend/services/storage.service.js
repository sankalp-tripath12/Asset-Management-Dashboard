const fs = require('fs/promises');
const path = require('path');
const https = require('https');
const http = require('http');
const { isProduction } = require('../config/env');

const LOCAL_UPLOAD_DIR = path.resolve(__dirname, '..', 'public', 'uploads');

// In-memory store strictly for automated tests (STORAGE_PROVIDER=memory)
const memoryStore = new Map();

function getProviderName() {
    const raw = (process.env.STORAGE_PROVIDER || (isProduction() ? 'cloudinary' : 'local')).trim().toLowerCase();
    return raw;
}

function assertSafeLocalKey(storageKey) {
    const base = path.basename(String(storageKey || ''));
    if (!base || base === '.' || base === '..' || base !== String(storageKey)) {
        throw new Error('Invalid storage key');
    }
    const resolved = path.resolve(LOCAL_UPLOAD_DIR, base);
    if (!resolved.startsWith(LOCAL_UPLOAD_DIR + path.sep)) {
        throw new Error('Invalid storage path');
    }
    return resolved;
}

function getCloudinaryClient() {
    const cloudinary = require('cloudinary').v2;
    if (process.env.CLOUDINARY_URL) {
        cloudinary.config({ secure: true });
    } else if (
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
    ) {
        cloudinary.config({
            cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
            api_key: process.env.CLOUDINARY_API_KEY,
            api_secret: process.env.CLOUDINARY_API_SECRET,
            secure: true
        });
    } else {
        const err = new Error('Cloudinary storage credentials are not configured');
        err.status = 503;
        err.internalCode = 'storage_not_configured';
        throw err;
    }
    return cloudinary;
}

function getS3Client() {
    if (!process.env.S3_BUCKET || !process.env.S3_REGION) {
        const err = new Error('S3 storage configuration (S3_BUCKET, S3_REGION) is missing');
        err.status = 503;
        err.internalCode = 'storage_not_configured';
        throw err;
    }

    const { S3Client } = require('@aws-sdk/client-s3');
    const config = {
        region: process.env.S3_REGION
    };

    if (process.env.S3_ENDPOINT) {
        config.endpoint = process.env.S3_ENDPOINT;
        config.forcePathStyle = process.env.S3_FORCE_PATH_STYLE === 'true';
    }

    if (process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY) {
        config.credentials = {
            accessKeyId: process.env.S3_ACCESS_KEY_ID,
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY
        };
    }

    return new S3Client(config);
}

function downloadUrlToBuffer(url) {
    return new Promise((resolve, reject) => {
        const client = url.startsWith('https:') ? https : http;
        const req = client.get(url, (res) => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
                res.resume();
                return reject(new Error(`Storage download failed with status ${res.statusCode}`));
            }
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve({
                buffer: Buffer.concat(chunks),
                contentType: res.headers['content-type'] || 'application/octet-stream'
            }));
        });
        req.setTimeout(30000, () => {
            req.destroy(new Error('Storage download timed out'));
        });
        req.on('error', reject);
    });
}

function checkStorageConfiguration(provider = getProviderName()) {
    if (provider === 'memory') {
        return { ok: true, provider };
    }
    if (provider === 'local') {
        if (isProduction() && process.env.ALLOW_LOCAL_STORAGE !== 'true') {
            return {
                ok: false,
                provider,
                reason: 'Local ephemeral disk storage is disabled in production. Configure cloudinary or s3.'
            };
        }
        return { ok: true, provider };
    }
    if (provider === 'cloudinary') {
        const ok = Boolean(
            process.env.CLOUDINARY_URL ||
            (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET)
        );
        return { ok, provider, reason: ok ? null : 'Missing Cloudinary credentials' };
    }
    if (provider === 's3') {
        const ok = Boolean(process.env.S3_BUCKET && process.env.S3_REGION);
        return { ok, provider, reason: ok ? null : 'Missing S3_BUCKET or S3_REGION' };
    }
    return { ok: false, provider, reason: `Unsupported storage provider: ${provider}` };
}

async function uploadFile({ buffer, storageKey, mimeType }) {
    const provider = getProviderName();
    const check = checkStorageConfiguration(provider);
    if (!check.ok) {
        const err = new Error(check.reason || 'Storage provider is not configured');
        err.status = 503;
        err.internalCode = 'storage_not_configured';
        throw err;
    }

    if (provider === 'memory') {
        memoryStore.set(storageKey, { buffer: Buffer.from(buffer), contentType: mimeType || 'application/octet-stream' });
        return { storageProvider: 'memory', storageKey };
    }

    if (provider === 'local') {
        await fs.mkdir(LOCAL_UPLOAD_DIR, { recursive: true });
        const filePath = assertSafeLocalKey(storageKey);
        await fs.writeFile(filePath, buffer);
        return { storageProvider: 'local', storageKey };
    }

    if (provider === 'cloudinary') {
        const cloudinary = getCloudinaryClient();
        const folder = (process.env.CLOUDINARY_FOLDER || 'asset-management-attachments').replace(/^\/+|\/+$/g, '');
        const publicId = `${folder}/${storageKey}`;

        const uploadResult = await new Promise((resolve, reject) => {
            const stream = cloudinary.uploader.upload_stream(
                {
                    public_id: publicId,
                    resource_type: 'raw',
                    type: 'authenticated',
                    overwrite: false
                },
                (error, result) => {
                    if (error) return reject(error);
                    return resolve(result);
                }
            );
            stream.end(buffer);
        });

        return {
            storageProvider: 'cloudinary',
            storageKey: (uploadResult && uploadResult.public_id) || publicId,
            url: (uploadResult && uploadResult.secure_url) || null
        };
    }

    if (provider === 's3') {
        const s3 = getS3Client();
        const { PutObjectCommand } = require('@aws-sdk/client-s3');
        const prefix = (process.env.S3_PREFIX || 'attachments').replace(/^\/+|\/+$/g, '');
        const key = prefix ? `${prefix}/${storageKey}` : storageKey;

        await s3.send(new PutObjectCommand({
            Bucket: process.env.S3_BUCKET,
            Key: key,
            Body: buffer,
            ContentType: mimeType || 'application/octet-stream'
        }));

        return { storageProvider: 's3', storageKey: key };
    }

    const err = new Error(`Unsupported storage provider: ${provider}`);
    err.status = 500;
    throw err;
}

async function getFile({ storageKey, storageProvider }) {
    const provider = (storageProvider || getProviderName()).toLowerCase();

    if (provider === 'memory') {
        const entry = memoryStore.get(storageKey);
        if (!entry) return null;
        return entry;
    }

    if (provider === 'local') {
        const filePath = assertSafeLocalKey(storageKey);
        try {
            const buffer = await fs.readFile(filePath);
            return { buffer, contentType: null };
        } catch (err) {
            if (err && err.code === 'ENOENT') return null;
            throw err;
        }
    }

    if (provider === 'cloudinary') {
        const cloudinary = getCloudinaryClient();
        const signedUrl = cloudinary.utils.private_download_url(storageKey, '', {
            resource_type: 'raw',
            type: 'authenticated',
            expires_at: Math.floor(Date.now() / 1000) + 120
        });
        return downloadUrlToBuffer(signedUrl);
    }

    if (provider === 's3') {
        const s3 = getS3Client();
        const { GetObjectCommand } = require('@aws-sdk/client-s3');
        try {
            const response = await s3.send(new GetObjectCommand({
                Bucket: process.env.S3_BUCKET,
                Key: storageKey
            }));
            const chunks = [];
            for await (const chunk of response.Body) {
                chunks.push(chunk);
            }
            return {
                buffer: Buffer.concat(chunks),
                contentType: response.ContentType || 'application/octet-stream'
            };
        } catch (err) {
            if (err && (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404)) {
                return null;
            }
            throw err;
        }
    }

    throw new Error(`Unsupported storage provider: ${provider}`);
}

async function deleteFile({ storageKey, storageProvider }) {
    const provider = (storageProvider || getProviderName()).toLowerCase();

    if (provider === 'memory') {
        memoryStore.delete(storageKey);
        return;
    }

    if (provider === 'local') {
        const filePath = assertSafeLocalKey(storageKey);
        try {
            await fs.unlink(filePath);
        } catch (err) {
            if (err && err.code !== 'ENOENT') throw err;
        }
        return;
    }

    if (provider === 'cloudinary') {
        const cloudinary = getCloudinaryClient();
        await cloudinary.uploader.destroy(storageKey, {
            resource_type: 'raw',
            type: 'authenticated'
        });
        return;
    }

    if (provider === 's3') {
        const s3 = getS3Client();
        const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
        await s3.send(new DeleteObjectCommand({
            Bucket: process.env.S3_BUCKET,
            Key: storageKey
        }));
        return;
    }

    throw new Error(`Unsupported storage provider: ${provider}`);
}

function clearMemoryStore() {
    memoryStore.clear();
}

module.exports = {
    getProviderName,
    checkStorageConfiguration,
    uploadFile,
    getFile,
    deleteFile,
    assertSafeLocalKey,
    clearMemoryStore
};
