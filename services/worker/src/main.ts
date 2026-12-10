import { createServer, type IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { storageFromEnv } from '../../api/src/storage.js';
import { createAnalysisAdapter } from './adapters.js';
import { PgWorkerRepository } from './repository.js';
import { runExtraction } from './runner.js';
import { CloudTasksQueue, LocalTaskQueue, dispatchOutbox } from './queue.js';
import { runMaintenance } from './maintenance.js';
import '../../../packages/domain/config.js';

const mode = process.env.SF_MODE;
if (mode !== 'local' && mode !== 'live') throw new Error('SF_MODE_REQUIRED');
if (!process.env.SF_WORKER_DATABASE_URL) throw new Error('SF_WORKER_DATABASE_URL_REQUIRED');
if (mode === 'local' && (!process.env.SF_WORKER_TOKEN || process.env.SF_WORKER_TOKEN.length < 32)) throw new Error('SF_WORKER_TOKEN_MINIMUM_32');
if (mode === 'live' && (!process.env.SF_WORKER_AUDIENCE || !process.env.SF_TASKS_SERVICE_ACCOUNT || !process.env.SF_DELETION_JOURNAL_PATH || !process.env.SF_PARSER_SANDBOX_IMAGE)) throw new Error('LIVE_WORKER_CONFIGURATION');
// Fail startup explicitly for incomplete provider settings, never silently switch adapters.
await createAnalysisAdapter();
const repository = new PgWorkerRepository(process.env.SF_WORKER_DATABASE_URL);
const storage = storageFromEnv();
let busy = false;
const run = async (id: string) => {
  if (busy) throw new Error('WORKER_BUSY');
  busy = true;
  try { return await runExtraction(id, { repository, storage }); } finally { busy = false; }
};
const queue = mode === 'local' ? new LocalTaskQueue(run) : new CloudTasksQueue();
const oidc = new OAuth2Client();
let pumping: Promise<boolean>|undefined;
const pump = () => {
  pumping ??= (async () => {
    await runMaintenance(repository, storage, process.env.SF_DELETION_JOURNAL_PATH ?? '.local/deletion-journal/journal.jsonl');
    await dispatchOutbox(repository, queue);
    return true;
  })().catch(() => { process.stderr.write(`${JSON.stringify({ operation: 'maintenance', error_code: 'WORKER_MAINTENANCE_FAILED' })}\n`); return false; }).finally(() => { pumping = undefined; });
  return pumping;
};
async function authenticated(request: IncomingMessage) {
  const bearer = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
  if (mode === 'local') {
    const expected = Buffer.from(process.env.SF_WORKER_TOKEN!); const supplied = Buffer.from(bearer);
    return expected.length === supplied.length && timingSafeEqual(expected, supplied);
  }
  try {
    const ticket = await oidc.verifyIdToken({ idToken: bearer, audience: process.env.SF_WORKER_AUDIENCE });
    const payload = ticket.getPayload();
    return payload?.email_verified === true && payload.email === process.env.SF_TASKS_SERVICE_ACCOUNT && ['accounts.google.com','https://accounts.google.com'].includes(payload.iss);
  } catch { return false; }
}
const server = createServer(async (request, response) => {
  response.setHeader('Content-Type','application/json'); response.setHeader('Cache-Control','no-store');
  if (request.url === '/health' && request.method === 'GET') { response.end(JSON.stringify({ service: 'schoolflow-worker', mode })); return; }
  if (request.method !== 'POST' || !await authenticated(request)) { response.statusCode = 401; response.end('{"error":"UNAUTHORIZED"}'); return; }
  if (request.url === '/dispatch' || request.url === '/tasks/maintenance') {
    if (mode === 'local' && request.url === '/dispatch') { void pump(); response.statusCode = 202; response.end('{"accepted":true}'); return; }
    // Keep the scheduler request alive until work completes. Request-scoped hosts
    // may suspend CPU as soon as the HTTP response ends; failures must be retried.
    const completed = await pump();
    response.statusCode = completed ? 200 : 503;
    response.end(completed ? '{"completed":true}' : '{"error":"MAINTENANCE_FAILED"}');
    return;
  }
  if (request.url !== '/tasks/extract') { response.statusCode = 404; response.end('{"error":"NOT_FOUND"}'); return; }
  try {
    let body = ''; for await (const chunk of request) { body += chunk.toString(); if (body.length > 1024) throw new Error('INVALID_TASK'); }
    const value = JSON.parse(body) as { job_id?: string; generation?: number };
    if (!value.job_id || !/^[a-f0-9-]{36}$/.test(value.job_id) || Object.keys(value).some(k => !['job_id','generation'].includes(k))) throw new Error('INVALID_TASK');
    const result = await run(value.job_id); response.end(JSON.stringify({ result }));
  } catch { response.statusCode = 503; response.end('{"error":"TASK_FAILED"}'); }
});
server.requestTimeout = 180_000; server.headersTimeout = 10_000;
const port = Number(process.env.SF_WORKER_PORT ?? '3101');
server.listen(port, mode === 'local' ? '127.0.0.1' : '0.0.0.0', () => { process.stdout.write(`${JSON.stringify({ service: 'schoolflow-worker', mode, port })}\n`); void pump(); });
const scheduler = setInterval(() => void pump(), 60_000);
const shutdown = () => { clearInterval(scheduler); server.close(() => { void repository.pool.end().then(() => process.exit(0)); }); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
