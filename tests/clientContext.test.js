const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const app = require('../src/app');
const {
  extractClientContext,
  noCacheHeaders,
  requireSstWriteHeader
} = require('../src/middleware/clientContextMiddleware');
const { notFoundHandler, errorHandler } = require('../src/middleware/errorMiddleware');

describe('Shared Express client-context & auth-preparation middleware', () => {
  it('configures trust proxy and sets X-Content-Type-Options: nosniff on app responses', async () => {
    assert.equal(app.get('trust proxy'), 1);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address();
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/does-not-exist`, {
        headers: { 'X-Client': 'android' }
      });
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('extracts Android client headers, applies noCacheHeaders, and enforces X-SST: 1 on writes', async () => {
    const isolatedApp = express();
    isolatedApp.use(extractClientContext);
    isolatedApp.post('/probe-write', noCacheHeaders, requireSstWriteHeader, (req, res) => {
      res.status(200).json({ clientContext: req.clientContext });
    });
    isolatedApp.use(notFoundHandler);
    isolatedApp.use(errorHandler);

    const server = await new Promise((resolve) => {
      const s = isolatedApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address();

      // Missing X-SST: 1 on POST fails cleanly with 400
      const missingRes = await fetch(`http://127.0.0.1:${port}/probe-write`, {
        method: 'POST',
        headers: { 'X-Client': 'android' }
      });
      assert.equal(missingRes.status, 400);
      assert.match(missingRes.headers.get('cache-control') || '', /no-store/i);

      // Valid X-Client + X-SST passes
      const okRes = await fetch(`http://127.0.0.1:${port}/probe-write`, {
        method: 'POST',
        headers: {
          'X-Client': 'android',
          'X-SST': '1',
          'Idempotency-Key': '11111111-1111-4111-8111-111111111111'
        }
      });
      assert.equal(okRes.status, 200);
      const body = await okRes.json();
      assert.equal(body.clientContext.isAndroidClient, true);
      assert.equal(body.clientContext.hasSstWriteHeader, true);
      assert.equal(body.clientContext.idempotencyKey, '11111111-1111-4111-8111-111111111111');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
