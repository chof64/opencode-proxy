import { serve } from '@hono/node-server';
import { loadConfig, createApp } from './app/index.js';

const config = loadConfig();
const app = createApp(config);
const { PORT, HOST, UPSTREAM, OVERRIDE_KEY, SESSION_ID, USER_AGENT, MAX_BODY_BYTES, REQUEST_TIMEOUT_MS, UPSTREAM_TIMEOUT_MS } = config;

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, () => {
  const mode = OVERRIDE_KEY ? 'override (env OPENCODE_API_KEY)' : 'pass-through (from client)';
  console.log(`[boot] listening on http://${HOST}:${PORT}`);
  console.log(`[boot] upstream: ${UPSTREAM.origin} (mirrors /zen/go/*, /inference/go/*)`);
  console.log(`[boot] session: ${SESSION_ID}`);
  console.log(`[boot] user-agent: ${USER_AGENT}`);
  console.log(`[boot] auth: ${mode}`);
  console.log(`[boot] limits: body=${MAX_BODY_BYTES}B client-timeout=${REQUEST_TIMEOUT_MS}ms upstream-timeout=${UPSTREAM_TIMEOUT_MS}ms`);
});

// Let harnesses reuse client connections between calls. Must stay below
// headersTimeout (Node default 60s) or Node clamps it back down.
server.keepAliveTimeout = 30_000;

const shutdown = (signal) => {
  console.log(`[shutdown] ${signal} received`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
