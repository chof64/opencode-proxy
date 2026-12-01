import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { healthRoutes } from './routes/health.js';
import { createProxyRoutes } from './routes/proxy.js';

const clean = (v) => (v || '').replace(/[\r\n\t]/g, '').trim();

const envFlag = (v) => ['1', 'true'].includes(String(v || '').toLowerCase());

// Node accepts header values in this set only; anything else throws
// ERR_INVALID_CHAR at request time, so reject it at boot instead.
const HEADER_VALUE_RE = /^[\t\x20-\x7e\x80-\xff]*$/;

// Unset/empty falls back to the default; a present-but-invalid value fails
// fast, since silently ignoring it would run with different limits than the
// operator asked for (e.g. MAX_BODY_BYTES=abc used to disable the size guard).
function intEnv(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`[config] ${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  const n = parseInt(trimmed, 10);
  if (n < min || n > max) {
    throw new Error(`[config] ${name} must be between ${min} and ${max}, got ${n}`);
  }
  return n;
}

function headerEnv(env, name, fallback) {
  const v = clean(env[name]) || fallback;
  if (!HEADER_VALUE_RE.test(v)) {
    throw new Error(`[config] ${name} contains characters that are invalid in an HTTP header value`);
  }
  return v;
}

export function loadConfig(env = process.env, opts = {}) {
  const PORT = intEnv(env, 'PORT', 8080, { min: 1, max: 65535 });
  const HOST = clean(env.HOST) || '127.0.0.1';
  // Upstream origin is fixed: paths are mirrored, so clients swap only the domain.
  // opts.upstreamOrigin exists only so tests can point at a local stub (no env knob).
  const UPSTREAM = new URL(opts.upstreamOrigin || 'https://opencode.ai');
  const TARGET_HOST = UPSTREAM.hostname;
  const TARGET_PORT = UPSTREAM.port ? parseInt(UPSTREAM.port, 10) : (UPSTREAM.protocol === 'http:' ? 80 : 443);
  const upstreamRequest = UPSTREAM.protocol === 'http:' ? http.request : https.request;
  const MAX_BODY_BYTES = intEnv(env, 'MAX_BODY_BYTES', 10 * 1024 * 1024);
  const REQUEST_TIMEOUT_MS = intEnv(env, 'REQUEST_TIMEOUT_MS', 60_000);
  // Separate from the client timeout: a non-streaming generation can sit silent
  // for minutes before the first byte, so upstream needs a much larger budget.
  const UPSTREAM_TIMEOUT_MS = intEnv(env, 'UPSTREAM_TIMEOUT_MS', 300_000);

  const OVERRIDE_KEY = clean(env.OPENCODE_API_KEY) || null;
  const SESSION_ID = headerEnv(env, 'SESSION_ID', randomUUID());
  const USER_AGENT = headerEnv(env, 'USER_AGENT', 'chof64/opencode-proxy/1.0');
  const LOG_HEADERS = envFlag(env.LOG_HEADERS);
  const COPILOT_COMPACTION_TOOLS_AUTO = envFlag(env.COPILOT_COMPACTION_TOOLS_AUTO);

  // Reuse upstream TCP/TLS connections across requests instead of paying a
  // handshake per call.
  const upstreamAgent = new (UPSTREAM.protocol === 'http:' ? http.Agent : https.Agent)({ keepAlive: true });

  return {
    PORT,
    HOST,
    UPSTREAM,
    TARGET_HOST,
    TARGET_PORT,
    upstreamRequest,
    upstreamAgent,
    MAX_BODY_BYTES,
    REQUEST_TIMEOUT_MS,
    UPSTREAM_TIMEOUT_MS,
    OVERRIDE_KEY,
    SESSION_ID,
    USER_AGENT,
    LOG_HEADERS,
    COPILOT_COMPACTION_TOOLS_AUTO,
  };
}

export function createApp(config) {
  const app = new Hono();

  // Health first so local endpoints never reach the proxy.
  app.route('/', healthRoutes);
  // Router does the scoping: only the Go trees proxy through, path unchanged.
  app.route('/zen/go', createProxyRoutes(config));
  app.route('/inference/go', createProxyRoutes(config));
  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  return app;
}
