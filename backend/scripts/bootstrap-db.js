'use strict';

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const Employee = require('../models/employee.model');
const Counter = require('../models/counter.model');
const { hashPassword } = require('../auth.utils');
const { validatePasswordStrength } = require('../utils/validation.utils');

async function bootstrap() {
    const dbUrl = process.env.DB_URL;
    if (!dbUrl) {
        throw new Error('DB_URL is required in backend/.env.');
    }

    const employeeId = parseInt(process.env.BOOTSTRAP_EMPLOYEE_ID || '10000001', 10);
    const username = (process.env.BOOTSTRAP_USERNAME || '').trim();
    const firstName = (process.env.BOOTSTRAP_FIRST_NAME || 'Admin').trim();
    const lastName = (process.env.BOOTSTRAP_LAST_NAME || 'User').trim();
    const email = (process.env.BOOTSTRAP_EMAIL || '').trim();
    const jobTitle = (process.env.BOOTSTRAP_JOB_TITLE || 'Administrator').trim();
    const gender = (process.env.BOOTSTRAP_GENDER || 'unspecified').trim();
    const password = process.env.BOOTSTRAP_PASSWORD || '';

    if (!Number.isFinite(employeeId) || employeeId <= 0 || !username || !password) {
        throw new Error(
            'Set BOOTSTRAP_USERNAME and BOOTSTRAP_PASSWORD (and a positive integer BOOTSTRAP_EMPLOYEE_ID).'
        );
    }

    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
        throw new Error(`Invalid BOOTSTRAP_PASSWORD: ${passwordError}`);
    }

    await mongoose.connect(dbUrl, {
        useNewUrlParser: true,
        useUnifiedTopology: true,
        useCreateIndex: true,
        useFindAndModify: false,
        serverSelectionTimeoutMS: 10000
    });

    try {
        // 1. Idempotently initialize the events counter without resetting an existing value.
        const counterResult = await Counter.updateOne(
            { name: 'events' },
            { $setOnInsert: { name: 'events', next: 1 } },
            { upsert: true }
        );
        const counterCreated = Boolean(counterResult.upserted && counterResult.upserted.length > 0);
        console.log(
            counterCreated
                ? 'Events counter initialized (next=1).'
                : 'Events counter already exists; left unchanged.'
        );

        // 2. Idempotently check for an existing account matching employeeId, username, or email.
        // Exclusion-only projection avoids Mongoose 5.10's select:false + inclusion projection conflict.
        const matchCriteria = [{ employeeId }, { username }];
        if (email) {
            matchCriteria.push({ email });
        }

        const existing = await Employee.findOne(
            { $or: matchCriteria },
            { password: 0, email: 0, birthDate: 0, gender: 0, __v: 0 }
        ).lean();

        if (existing) {
            console.log('Initial employee account already exists; skipped creation.');
            return;
        }

        const passwordHash = await hashPassword(password);
        const doc = {
            employeeId,
            firstName,
            lastName,
            username,
            jobTitle,
            gender,
            password: passwordHash
        };
        if (email) {
            doc.email = email;
        }

        await Employee.create(doc);
        console.log('Initial employee account created with bcrypt-hashed password.');
    } finally {
        await mongoose.disconnect();
    }
}

bootstrap()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('Bootstrap failed:', err.message);
        process.exit(1);
    });
