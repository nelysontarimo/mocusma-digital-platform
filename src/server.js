const express = require('express');
const path = require('path');
const compression = require('compression');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
require('dotenv').config();

const pool = require('./config/db');
const apiRoutes = require('./routes/api');

const app = express();

// 1. Compress all HTTP responses (reduces payload size by ~75% on slow networks)
app.use(compression({ level: 6, threshold: 512 }));

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
});
app.use(express.json({ limit: '1mb' }));

// 2. Cache static assets (CSS, JS, Images) in browser for fast repeat loads
app.use(express.static(path.join(__dirname, '../public'), {
    maxAge: '1d',
    etag: true
}));

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 200 });
app.use('/api/', limiter);

app.get('/api/health', async (req, res) => {
    try {
        const dbRes = await pool.query('SELECT NOW() AS current_time');
        res.json({ status: 'OK', database: 'Connected', server_time: dbRes.rows[0].current_time });
    } catch (err) {
        res.status(500).json({ status: 'ERROR', database: err.message });
    }
});

app.use('/api', apiRoutes);

const PORT = parseInt(process.env.PORT, 10) || 5000;

app.use(express.static(path.join(__dirname, '../public')));
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found: ' + req.originalUrl });
});

app.listen(PORT, () => {
    console.log(`High-Speed MoCUSMA Server running at http://localhost:${PORT}`);
});




