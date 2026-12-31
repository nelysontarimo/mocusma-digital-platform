const crypto = require('crypto');
const RESOLVED_JWT_SECRET = (process.env['JWT_SECRET'] && process.env['JWT_SECRET'].trim()) ? process.env['JWT_SECRET'].trim() : crypto.createHash('sha256').update(String(process.env['DATABASE_URL'] || 'mocusma-mocu-2026-stable-secret')).digest('hex');

﻿const jwt = require('jsonwebtoken');

// 1. Verify that the user has a valid login token
function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    
    if (!token) {
        return res.status(401).json({ error: 'Access denied. Please log in first.' });
    }

    jwt.verify(token, RESOLVED_JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(403).json({ error: 'Session expired or invalid token.' });
        }
        req.user = user;
        next();
    });
}

// 2. Restrict access to specific roles (RBAC)
function authorizeRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({ error: 'Forbidden: You do not have permission for this action.' });
        }
        next();
    };
}

module.exports = { authenticateToken, authorizeRoles };


