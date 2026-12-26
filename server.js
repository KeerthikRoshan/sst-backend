const dotenv = require('dotenv');

dotenv.config();

const app = require('./src/app');
const { testConnection, closePool } = require('./src/config/database');

const PORT = parseInt(process.env.PORT, 10) || 5000;
const HOST = (process.env.HOST || '0.0.0.0').trim();

let server;

const startServer = async () => {
  try {
    const isDbConnected = await testConnection();
    if (!isDbConnected) {
      console.warn('[Server] Database unreachable on startup; starting in degraded mode.');
    }

    server = app.listen(PORT, HOST, () => {
      console.log(`[Server] SST Backend listening on http://${HOST}:${PORT} (${process.env.NODE_ENV || 'development'})`);
    });
  } catch (error) {
    console.error('[Server] Startup failed:', error.code || error.message);
    process.exit(1);
  }
};

const gracefulShutdown = (signal) => {
  console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
  if (server) {
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
    setTimeout(() => {
      process.exit(1);
    }, 10000);
  } else {
    closePool().finally(() => process.exit(0));
  }
};

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Rejection:', reason?.message || reason);
});

process.on('uncaughtException', (error) => {
  console.error('[Process] Uncaught Exception:', error.code || error.message);
  process.exit(1);
});

startServer();
