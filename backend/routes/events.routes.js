const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { nGrams } = require('mongoose-fuzzy-searching/helpers');
const Event = require('../models/event.model');
const Shipment = require('../models/shipment.model');
const sampleEvents = require('../sample_data/sampleEvents.data');
const dateFunctions = require('date-fns');
const { cacheTime } = require('../cache');
const { requireAuth, requireSampleLoadAllowed } = require('../middleware/auth.middleware');
const {
    safeDecodeURI,
    sanitizeSortBy,
    parseNonNegativeInt,
    parseLimit,
    isSafeFilterKey
} = require('../utils/validation.utils');

const ALLOWED_FILTER_FIELDS = ['key', 'eventType', 'eventTime', 'initiatingUser'];
const ALLOWED_SORT_FIELDS = ['key', 'eventType', 'eventTime', 'initiatingUser'];

router.get('/', requireAuth, async (req, res) => {
    try {
        const aggregateArray = [];
        const query = req.query || {};

        const filters = Object.keys(query).reduce((p, c) => {
            if (!isSafeFilterKey(c) || !ALLOWED_FILTER_FIELDS.includes(c)) {
                return p;
            }

            if (c === 'eventTime') {
                const ts = parseInt(query[c], 10);
                if (!Number.isFinite(ts)) return p;
                const beforeDate = dateFunctions.startOfDay(new Date(ts));
                const afterDate = dateFunctions.endOfDay(new Date(ts));
                p.$and = [
                    { [c]: { $gte: beforeDate } },
                    { [c]: { $lte: afterDate } }
                ];
            } else if (c === 'eventType') {
                const decoded = safeDecodeURI(query[c]);
                if (decoded !== null) {
                    p[c] = decoded;
                }
            } else if (c === 'initiatingUser') {
                const id = parseInt(query[c], 10);
                if (Number.isFinite(id)) {
                    p[c] = id;
                }
            } else if (typeof query[c] === 'string') {
                if (query[c] === 'true') p[c] = true;
                else if (query[c] === 'false') p[c] = false;
                else p[c] = query[c];
            }
            return p;
        }, {});

        const searchQuery = typeof query.search === 'string' && query.search.trim()
            ? query.search.trim()
            : null;

        if (searchQuery) {
            const searchTerm = searchQuery.replace('-', '');
            aggregateArray.push({
                $match: {
                    $text: {
                        $search: nGrams(searchTerm, null, false).join(' ')
                    },
                    ...filters
                }
            });
            aggregateArray.push({
                $addFields: {
                    confidenceScore: { $meta: 'textScore' }
                }
            });
        } else {
            aggregateArray.push({
                $match: {
                    ...filters
                }
            });
        }

        const sortOrder = query.order === 'desc' ? -1 : 1;
        if (query.sort_by) {
            const sortField = sanitizeSortBy(query.sort_by, ALLOWED_SORT_FIELDS, 'key');
            aggregateArray.push({
                $sort: searchQuery
                    ? { confidenceScore: -1, [sortField]: sortOrder }
                    : { [sortField]: sortOrder }
            });
        } else {
            aggregateArray.push({
                $sort: searchQuery ? { confidenceScore: -1 } : { key: 1 }
            });
        }

        const limitValue = parseLimit(query.limit, 5, 100);
        const pageValue = parseNonNegativeInt(query.page, 0);

        aggregateArray.push({
            $facet: {
                count: [{ $count: 'count' }],
                data: [
                    { $skip: query.page ? pageValue * limitValue : 0 },
                    { $limit: limitValue }
                ]
            }
        });

        aggregateArray.push({
            $project: {
                _id: false,
                'data._id': false,
                'data.__v': false,
                'data.key_fuzzy': false
            }
        });

        const result = await Event.aggregate(aggregateArray).cache({ ttl: cacheTime });
        const data = result && result[0] && Array.isArray(result[0].data) ? result[0].data : [];

        if (searchQuery) {
            if (!data.length) {
                return res.status(404).json({
                    message: 'No events found in database',
                    internalCode: 'no_events_found',
                    interalCode: 'no_assets_found'
                });
            }

            if (data[0].key.toUpperCase() === searchQuery.toUpperCase()) {
                return res.status(200).json({
                    count: [{ count: 1 }],
                    data: [data[0]]
                });
            }

            if (data[0].confidenceScore > 10) {
                const closeMatches = data.filter((event) => event.confidenceScore > 10);
                return res.status(200).json({
                    count: [{ count: closeMatches.length }],
                    data: closeMatches
                });
            }

            return res.status(200).json(result[0]);
        }

        if (!data.length) {
            return res.status(404).json({
                message: 'No events found in database',
                internalCode: 'no_events_found',
                interalCode: 'no_events_found'
            });
        }

        return res.status(200).json(result[0]);
    } catch (err) {
        console.error('Event search error:', err.message);
        return res.status(500).json({
            message: 'Error searching for events in database',
            internal_code: 'event_search_error'
        });
    }
});

router.put('/load', requireAuth, requireSampleLoadAllowed, async (req, res) => {
    try {
        await Promise.all(
            sampleEvents.map(async (item) => {
                let data = item.eventData;
                if (item.eventType.includes('Shipment')) {
                    data = new Shipment({ ...item.eventData });
                }
                const event = new Event({
                    ...item,
                    eventTime: Date.now(),
                    eventData: data
                });
                return event.save();
            })
        );

        await mongoose.clearCache({ collection: 'events' }, true);

        return res.status(200).json({ message: 'success' });
    } catch (err) {
        console.error('Event sample load error:', err.message);
        return res.status(500).json({
            message: 'Error loading sample data into database',
            internal_code: 'database_load_error'
        });
    }
});

router.get('/:serial', requireAuth, async (req, res) => {
    try {
        const serial = String(req.params.serial || '').toUpperCase();
        const limit = parseInt(req.query.limit, 10);
        const skip = parseInt(req.query.skip, 10);

        let events = await Event.find({
            $or: [
                { productIds: { $in: [serial] } },
                { 'productIds.serial': serial }
            ]
        }).sort({ eventTime: -1 }).cache({ ttl: cacheTime });

        if (Number.isFinite(limit) && limit > 0 && Number.isFinite(skip) && skip >= 0) {
            events = events.slice(skip * limit, skip * limit + limit);
        }

        return res.status(200).json(events);
    } catch (err) {
        console.error('Event serial lookup error:', err.message);
        return res.status(500).json({
            message: 'Error retrieving events for serial',
            internalCode: 'event_retrieval_error'
        });
    }
});

module.exports = router;
