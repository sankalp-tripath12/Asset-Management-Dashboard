const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Customer = require('../models/customer.model');
const sampleCustomers = require('../sample_data/sampleCustomer.data');
const { cacheTime } = require('../cache');
const { requireAuth, requireSampleLoadAllowed } = require('../middleware/auth.middleware');
const { safeDecodeURI } = require('../utils/validation.utils');

router.get('/', requireAuth, async (req, res) => {
    try {
        const customers = await Customer.find({}).select({ companyName: 1 }).cache({ ttl: cacheTime });
        return res.status(200).json(customers);
    } catch (err) {
        console.error('Customer retrieval error:', err.message);
        return res.status(500).json({
            message: 'Error retrieving customer list',
            internal_code: 'customer_retrieval_error'
        });
    }
});

router.get('/search', requireAuth, async (req, res) => {
    try {
        let customers = null;
        if (req.query.search) {
            const decoded = safeDecodeURI(req.query.search);
            if (!decoded) {
                return res.status(400).json({
                    message: 'Invalid search query',
                    internal_code: 'invalid_search_query'
                });
            }
            const searchTerm = decoded.trim();
            const escapedTerm = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const searchRegex = new RegExp(escapedTerm, 'i');
            customers = await Customer.find({
                $or: [
                    { companyName: searchRegex },
                    { firstName: searchRegex },
                    { lastName: searchRegex }
                ]
            }).select({
                _id: 0,
                __v: 0
            }).cache({ ttl: cacheTime });

            if (customers.length > 0) {
                return res.status(200).json(customers);
            } else {
                return res.status(404).json({
                    message: 'No customers found in database',
                    internal_code: 'no_customers_found'
                });
            }
        } else {
            customers = await Customer.find({}).select({
                _id: 0,
                __v: 0
            }).cache({ ttl: cacheTime });
        }

        if (customers.length > 0) {
            return res.status(200).json(customers);
        }

        return res.status(404).json({
            message: 'No customers found in database',
            internal_code: 'no_customers_found'
        });
    } catch (err) {
        console.error('Customer search error:', err.message);
        return res.status(500).json({
            message: 'Error retrieving customer list',
            internal_code: 'customer_retrieval_error'
        });
    }
});

router.put('/load', requireAuth, requireSampleLoadAllowed, async (req, res) => {
    try {
        await Promise.all(
            sampleCustomers.map(async (item) => {
                const customer = new Customer({ ...item });
                return customer.save();
            })
        );

        await mongoose.clearCache({ collection: 'customers' }, true);
        return res.status(200).json({ message: 'success' });
    } catch (err) {
        console.error('Customer sample load error:', err.message);
        return res.status(500).json({
            message: 'Error loading sample data into database',
            internal_code: 'database_load_error'
        });
    }
});

module.exports = router;
