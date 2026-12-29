const express = require('express');
const router = express.Router();
const Assembly = require('../models/assembly.model');
const { requireAuth } = require('../middleware/auth.middleware');
const { cacheTime } = require('../cache');

//TODO: deal with the duplication of this functionality in assets.routes.js
router.get('/types', requireAuth, async (req, res) => {
    try {
        const types = await Assembly.find({}).select({ name: 1, _id: 0 }).cache({ ttl: cacheTime });
        const newTypes = types.map((item) => item.name);
        return res.status(200).json(newTypes);
    } catch (err) {
        console.error('Assembly type retrieval error:', err.message);
        return res.status(500).json({
            message: 'Error retrieving assembly types',
            internal_code: 'assembly_retrieval_error'
        });
    }
});

module.exports = router;
