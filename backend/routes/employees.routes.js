const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Employee = require('../models/employee.model');
const sampleEmployees = require('../sample_data/sampleEmployee.data');
const { cacheTime } = require('../cache');
const { hashPassword } = require('../auth.utils');
const { requireAuth, requireSampleLoadAllowed } = require('../middleware/auth.middleware');
const { validatePasswordStrength } = require('../utils/validation.utils');

router.put('/load', requireAuth, requireSampleLoadAllowed, async (req, res) => {
    try {
        await Promise.all(
            sampleEmployees.map(async (item, idx) => {
                const hashedPassword = await hashPassword(item.password);
                const employee = new Employee({
                    ...item,
                    password: hashedPassword,
                    birthDate: new Date(`07/${idx + 1}/${1975 + idx}`)
                });
                return employee.save();
            })
        );

        await mongoose.clearCache({ collection: 'employees' }, true);

        return res.status(200).json({ message: 'success' });
    } catch (err) {
        console.error('Employee sample load error:', err.message);
        return res.status(500).json({
            message: 'Error loading sample data into database',
            internal_code: 'database_load_error'
        });
    }
});

router.get('/:employeeId', requireAuth, async (req, res) => {
    try {
        const id = parseInt(req.params.employeeId, 10);
        if (!Number.isFinite(id)) {
            return res.status(400).json({
                message: 'Invalid employee ID',
                internalCode: 'invalid_employee_id'
            });
        }

        // Use an exclusion-only projection because Employee.password has select: false;
        // Mongoose 5.10 merges -password into queries, which conflicts with inclusion projections in MongoDB.
        const employee = await Employee.findOne(
            { employeeId: id },
            { password: 0, email: 0, birthDate: 0, gender: 0, username: 0, __v: 0, _id: 0 }
        ).cache({ ttl: cacheTime });

        if (!employee) {
            return res.status(404).json({
                message: 'Employee not found for ID',
                internalCode: 'employee_not_found'
            });
        }

        return res.status(200).json({
            employeeId: id,
            name: `${employee.firstName} ${employee.lastName}`
        });
    } catch (err) {
        console.error('Employee retrieval error:', err.message);
        return res.status(500).json({
            message: 'Error retrieving employee',
            internalCode: 'employee_retrieval_error'
        });
    }
});

router.patch('/:employeeId', requireAuth, async (req, res) => {
    const employeeId = parseInt(req.params.employeeId, 10);
    if (!Number.isFinite(employeeId)) {
        return res.status(400).json({
            message: 'Invalid employee ID',
            internalCode: 'invalid_employee_id'
        });
    }

    /* Make sure user editing and user to be edited are the same — stop execution immediately */
    if (req.user.employeeId !== employeeId) {
        return res.status(403).json({
            message: 'Unauthorized to edit another employee',
            internalCode: 'unauthorized_employee_edit'
        });
    }

    try {
        const allowedFields = ['username', 'email', 'password', 'firstName', 'lastName', 'jobTitle'];
        const updates = {};

        for (const field of allowedFields) {
            if (req.body && req.body[field] !== undefined && req.body[field] !== '') {
                if (typeof req.body[field] !== 'string') {
                    return res.status(400).json({
                        message: `Invalid value for ${field}`,
                        internalCode: 'invalid_employee_field'
                    });
                }
                updates[field] = req.body[field].trim();
            }
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({
                message: 'No valid fields provided for update',
                internalCode: 'no_valid_updates'
            });
        }

        if (updates.password) {
            const passwordError = validatePasswordStrength(updates.password);
            if (passwordError) {
                return res.status(400).json({
                    message: passwordError,
                    internalCode: 'weak_password'
                });
            }
            updates.password = await hashPassword(updates.password);
        }

        const employee = await Employee.updateOne(
            { employeeId },
            { $set: updates }
        );

        if (!employee.matchedCount) {
            return res.status(404).json({
                message: 'Employee not found',
                internalCode: 'employee_not_found'
            });
        }

        if (!employee.modifiedCount) {
            return res.status(200).json({
                message: 'No changes were applied to employee information'
            });
        }

        await mongoose.clearCache({ collection: 'employees' }, true);
        return res.status(200).json({ message: 'Successfully updated employee information' });
    } catch (err) {
        if (err && err.code === 11000) {
            return res.status(409).json({
                message: 'Username or email is already in use',
                internalCode: 'duplicate_employee_field'
            });
        }
        console.error('Employee update error:', err.message);
        return res.status(500).json({
            message: 'Error updating employee information',
            internalCode: 'employee_update_error'
        });
    }
});

module.exports = router;
