const express = require('express');
const router = express.Router();
const path = require('path');
const multer = require('multer');
const mime = require('mime-types');
const crypto = require('crypto');
const Shipment = require('../models/shipment.model');
const { requireAuth, requireAttachmentAuth } = require('../middleware/auth.middleware');
const storageService = require('../services/storage.service');

const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MiB
const MAX_FILES_PER_UPLOAD = 10;

const ALLOWED_EXTENSIONS = new Set([
    '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp',
    '.csv', '.txt', '.doc', '.docx', '.xls', '.xlsx'
]);

const ALLOWED_MIME_TYPES = new Set([
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'text/csv',
    'text/plain',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);

function sanitizeFilename(name) {
    const base = path.basename(String(name || 'attachment'))
        .replace(/[\r\n\0]/g, '')
        .replace(/[^a-zA-Z0-9._\- ()[\]]/g, '_')
        .trim();
    return base || 'attachment';
}

function isValidIdentifier(identifier) {
    return typeof identifier === 'string' && /^[a-zA-Z0-9._-]+$/.test(identifier) && !identifier.includes('..');
}

/* Use memory storage so files are validated and persisted to external object storage (never Render disk) */
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_SIZE_BYTES,
        files: MAX_FILES_PER_UPLOAD
    },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        const mimeType = String(file.mimetype || '').toLowerCase();

        if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MIME_TYPES.has(mimeType)) {
            const err = new Error(`Unsupported file type (${ext || mimeType}). Allowed: PDF, images, CSV, TXT, Office documents.`);
            err.status = 400;
            err.internalCode = 'invalid_file_type';
            return cb(err, false);
        }

        return cb(null, true);
    }
}).array('attachment', MAX_FILES_PER_UPLOAD);

function handleUpload(req, res, next) {
    upload(req, res, (err) => {
        if (!err) return next();

        if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(413).json({
                    message: 'File exceeds the maximum allowed size of 15 MB',
                    internalCode: 'file_too_large'
                });
            }
            if (err.code === 'LIMIT_FILE_COUNT') {
                return res.status(400).json({
                    message: `Maximum of ${MAX_FILES_PER_UPLOAD} files allowed per upload`,
                    internalCode: 'too_many_files'
                });
            }
            return res.status(400).json({
                message: 'File upload error',
                internalCode: 'upload_error'
            });
        }

        return res.status(err.status || 400).json({
            message: err.message || 'Invalid file upload',
            internalCode: err.internalCode || 'invalid_upload'
        });
    });
}

/**
 * Get all attachments for a shipment based on the shipment key
 */
router.get('/shipment/:key', requireAuth, async (req, res) => {
    const { key } = req.params;
    try {
        const shipment = await Shipment.findOne({ key }, { _id: 0, attachments: 1 });
        if (!shipment) {
            return res.status(404).json({
                message: 'No shipment found for key',
                internalCode: 'no_shipment_found'
            });
        }
        return res.status(200).json(shipment);
    } catch (err) {
        console.error('Attachment listing error:', err.message);
        return res.status(500).json({
            message: 'Internal server error',
            internalCode: 'internal_server_error'
        });
    }
});

/**
 * Upload attachments to the shipment with the provided key
 */
router.post('/shipment/:key', requireAuth, handleUpload, async (req, res) => {
    const { key } = req.params;
    const uploaderName = typeof req.body.name === 'string' && req.body.name.trim()
        ? req.body.name.trim()
        : String(req.user.username || req.user.employeeId);

    if (!req.files || req.files.length === 0) {
        return res.status(400).json({
            message: 'No files provided for upload',
            internalCode: 'no_files_provided'
        });
    }

    const uploadedObjects = [];

    try {
        // Verify shipment exists before sending bytes to external object storage
        const existingShipment = await Shipment.findOne({ key }, { _id: 1 });
        if (!existingShipment) {
            return res.status(404).json({
                message: 'No shipment found for key',
                internalCode: 'no_shipment_found'
            });
        }

        const storageCheck = storageService.checkStorageConfiguration();
        if (!storageCheck.ok) {
            return res.status(503).json({
                message: storageCheck.reason || 'Persistent file storage is not configured',
                internalCode: 'storage_not_configured'
            });
        }

        const metadataDocs = [];
        for (const file of req.files) {
            const id = crypto.randomUUID();
            const safeOriginal = sanitizeFilename(file.originalname);
            const ext = path.extname(safeOriginal).toLowerCase();
            const link = `${id}${ext}`;
            const detectedType = (mime.extension(file.mimetype) || ext.replace('.', '') || 'bin').toLowerCase();

            const stored = await storageService.uploadFile({
                buffer: file.buffer,
                storageKey: link,
                originalName: safeOriginal,
                mimeType: file.mimetype
            });
            uploadedObjects.push(stored);

            metadataDocs.push({
                uuid: id,
                filename: safeOriginal,
                link,
                fileType: detectedType,
                user: uploaderName,
                dateAdded: Date.now(),
                storageProvider: stored.storageProvider,
                storageKey: stored.storageKey,
                storageUrl: stored.url || undefined,
                mimeType: file.mimetype,
                size: file.size
            });
        }

        const updateResult = await Shipment.updateOne(
            { key },
            { $push: { attachments: { $each: metadataDocs } } }
        );

        if (!updateResult.modifiedCount) {
            // Roll back uploaded objects to prevent orphaned files
            await Promise.allSettled(
                uploadedObjects.map((obj) => storageService.deleteFile(obj))
            );
            return res.status(404).json({
                message: 'No shipment found for key',
                internalCode: 'no_shipment_found'
            });
        }

        return res.status(200).json({ message: 'Success', attachments: metadataDocs });
    } catch (err) {
        // Best-effort cleanup of any files uploaded before the failure
        if (uploadedObjects.length > 0) {
            await Promise.allSettled(
                uploadedObjects.map((obj) => storageService.deleteFile(obj))
            );
        }
        console.error('Attachment upload error:', err.message);
        const status = err.status || 500;
        return res.status(status).json({
            message: status === 503 ? err.message : 'Internal server error',
            internalCode: err.internalCode || 'internal_server_error'
        });
    }
});

/**
 * Retrieve an attachment file by its link or UUID (authenticated)
 */
router.get('/:uuid', requireAttachmentAuth, async (req, res) => {
    const identifier = req.params.uuid;

    if (!isValidIdentifier(identifier)) {
        return res.status(400).json({
            message: 'Invalid attachment identifier',
            internalCode: 'invalid_attachment_id'
        });
    }

    try {
        const shipment = await Shipment.findOne(
            {
                $or: [
                    { 'attachments.uuid': identifier },
                    { 'attachments.link': identifier }
                ]
            },
            { _id: 0, attachments: 1 }
        ).lean();

        const attachment = shipment && Array.isArray(shipment.attachments)
            ? shipment.attachments.find((item) => item.uuid === identifier || item.link === identifier)
            : null;

        if (!attachment) {
            return res.status(404).json({
                message: 'Attachment not found',
                internalCode: 'attachment_not_found'
            });
        }

        const storageKey = attachment.storageKey || attachment.link;
        const storageProvider = attachment.storageProvider || (storageService.getProviderName() === 'memory' ? 'memory' : 'local');

        const result = await storageService.getFile({ storageKey, storageProvider });
        if (!result || !result.buffer) {
            return res.status(404).json({
                message: 'Attachment file not found in storage',
                internalCode: 'attachment_not_found'
            });
        }

        const contentType = attachment.mimeType || result.contentType || mime.lookup(attachment.filename) || 'application/octet-stream';
        const safeDownloadName = sanitizeFilename(attachment.filename);

        res.setHeader('Content-Type', contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
        return res.status(200).send(result.buffer);
    } catch (err) {
        console.error('Attachment retrieval error:', err.message);
        const status = err.status || 500;
        return res.status(status).json({
            message: status === 503 ? err.message : 'Error retrieving attachment',
            internalCode: err.internalCode || 'attachment_retrieval_error'
        });
    }
});

/**
 * Delete an attachment based on its UUID (authenticated)
 */
router.delete('/:uuid', requireAuth, async (req, res) => {
    const { uuid } = req.params;

    if (!isValidIdentifier(uuid)) {
        return res.status(400).json({
            message: 'Invalid attachment identifier',
            internalCode: 'invalid_attachment_id'
        });
    }

    try {
        const shipment = await Shipment.findOne({ attachments: { $elemMatch: { uuid } } });

        if (!shipment) {
            return res.status(404).json({
                message: 'Shipment not found',
                internalCode: 'shipment_not_found'
            });
        }

        const obj = shipment.attachments.find((item) => item.uuid === uuid);
        const storageKey = obj.storageKey || obj.link;
        const storageProvider = obj.storageProvider || (storageService.getProviderName() === 'memory' ? 'memory' : 'local');

        // Delete from storage first so a transient storage failure does not silently orphan remote blobs
        await storageService.deleteFile({ storageKey, storageProvider });

        shipment.attachments = shipment.attachments.filter((attachment) => attachment.uuid !== uuid);
        await shipment.save();

        return res.status(200).json({ message: 'Successfully deleted attachment' });
    } catch (err) {
        console.error('Attachment deletion error:', err.message);
        const status = err.status || 500;
        return res.status(status).json({
            message: status === 503 ? err.message : 'Could not delete attachment',
            internalCode: err.internalCode || 'attachment_deletion_error'
        });
    }
});

module.exports = router;
