const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { testConnection } = require('./config/database');
const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const foundationRoutes = require('./routes/foundationRoutes');
const catalogueRoutes = require('./routes/catalogueRoutes');
const accountingFoundationRoutes = require('./routes/accountingFoundationRoutes');
const authController = require('./controllers/authController');
const { authenticate } = require('./middleware/authMiddleware');
const { extractClientContext, noCacheHeaders, requireSstWriteHeader } = require('./middleware/clientContextMiddleware');
const { notFoundHandler, errorHandler } = require('./middleware/errorMiddleware');
const { sendSuccess } = require('./utils/response');

const parseTrustProxy = () => {
  const raw = process.env.TRUST_PROXY_HOPS;
  if (raw === undefined || raw === '') return false;
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 0) return num;
  return false;
};

const app = express();
app.set('trust proxy', parseTrustProxy());

app.use(helmet());

const parseAllowedOrigins = () => {
  const raw = process.env.CORS_ORIGIN || '*';
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
};

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow native mobile / curl / server-to-server requests with no browser Origin
      if (!origin) return callback(null, true);
      const allowed = parseAllowedOrigins();
      if (allowed.includes('*') || allowed.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'X-Client',
      'X-SST',
      'Idempotency-Key',
      'X-Requested-With'
    ]
  })
);

app.use(extractClientContext);

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

const healthHandler = async (_req, res) => {
  const isDbConnected = await testConnection();
  const payload = {
    service: 'sst-backend',
    status: isDbConnected ? 'UP' : 'DEGRADED',
    database: isDbConnected ? 'CONNECTED_UTC' : 'DISCONNECTED',
    uptimeSeconds: Math.floor(process.uptime()),
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString()
  };
  return sendSuccess(res, 'Health status check', payload, isDbConnected ? 200 : 503);
};

app.get('/health', healthHandler);
app.get('/api/v1/health', healthHandler);
app.use('/api/v1', requireSstWriteHeader);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1', foundationRoutes);
app.use('/api/v1', catalogueRoutes);
app.use('/api/v1/accounting', accountingFoundationRoutes);
app.get('/api/v1/me', noCacheHeaders, authenticate, authController.getMe);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
