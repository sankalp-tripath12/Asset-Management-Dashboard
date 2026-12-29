const express = require('express');
const router = express.Router();
const Location = require('../models/location.model');
const sampleLocations = require('../sample_data/sampleLocations.data');
const mongoose = require('mongoose');
const { cacheTime } = require('../cache');
const { requireAuth, requireSampleLoadAllowed } = require('../middleware/auth.middleware');
const { safeDecodeURI } = require('../utils/validation.utils');

const VALID_LOCATION_TYPES = ['Rig', 'Staging Facility', 'Repair Facility'];

router.get('/', requireAuth, async (req, res) => {
    try {
        const rawType = req.query ? req.query.type : undefined;

        /* No specific type selected, send all as one array with appropriate type and name identifiers */
        if (rawType === undefined || rawType === '') {
            const result = await Location
                .find({})
                .select({ contactName: 0, contactNumber: 0, __v: 0 })
                .sort({ locationType: 1, locationName: 1 })
                .cache({ ttl: cacheTime });

            return res.status(200).json(result);
        }

        const decodedType = safeDecodeURI(rawType);
        if (!decodedType || !VALID_LOCATION_TYPES.includes(decodedType)) {
            return res.status(400).json({
                message: 'Invalid type specifier',
                internalCode: 'invalid_location_type'
            });
        }

        const result = await Location
            .find({ locationType: decodedType })
            .select({ contactName: 0, contactNumber: 0, __v: 0 })
            .sort({ locationName: 1 });

        if (result.length) {
            return res.status(200).json(result);
        }

        return res.status(404).json({
            message: 'No results found for type',
            internalCode: 'no_locations_found'
        });
    } catch (err) {
        console.error('Location retrieval error:', err.message);
        return res.status(500).json({
            message: 'Error retrieving location information',
            internal_code: 'location_retrieval_error'
        });
    }
});

router.put('/load', requireAuth, requireSampleLoadAllowed, async (req, res) => {
    try {
        await Location.create(sampleLocations);
        await mongoose.clearCache({ collection: 'locations' }, true);
        return res.status(200).json({ message: 'loaded locations' });
    } catch (err) {
        console.error('Location load error:', err.message);
        return res.status(500).json({
            message: 'error loading locations',
            internalCode: 'location_load_error'
        });
    }
});

router.get('/:location', requireAuth, async (req, res) => {
    try {
        const getLocation = req.params.location;
        if (typeof getLocation !== 'string' || !getLocation.trim()) {
            return res.status(400).json({
                message: 'Invalid location key',
                internalCode: 'invalid_location_key'
            });
        }

        const location = await Location
            .findOne({ key: getLocation })
            .cache({ ttl: cacheTime });

        if (location) return res.status(200).json(location);
        return res.status(404).json({
            message: 'No location found for key',
            internalCode: 'location_not_found'
        });
    } catch (err) {
        console.error('Location detail error:', err.message);
        return res.status(500).json({
            message: 'error retrieving location data',
            internalCode: 'location_retrieval_error'
        });
    }
});

module.exports = router;
