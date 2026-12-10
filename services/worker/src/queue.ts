import { GoogleAuth } from 'google-auth-library';
import type { OutboxEvent, WorkerRepository } from './repository.js';

export interface TaskQueue { enqueue(event: OutboxEvent): Promise<void> }
export class CloudTasksQueue implements TaskQueue {
  private readonly auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  private readonly parent: string;
  private readonly url: string;
  private readonly audience: string;
  private readonly serviceAccount: string;
  constructor(env: NodeJS.ProcessEnv = process.env) {
    const required = (name: string) => { if (!env[name]) throw new Error(`MISSING_${name}`); return env[name]!; };
    const project = required('SF_TASKS_PROJECT'), location = required('SF_TASKS_LOCATION'), queue = required('SF_TASKS_QUEUE');
    if (![project,location,queue].every(x => /^[A-Za-z0-9_-]+$/.test(x))) throw new Error('INVALID_TASKS_CONFIGURATION');
    this.parent = `projects/${project}/locations/${location}/queues/${queue}`;
    this.url = required('SF_WORKER_URL'); this.audience = required('SF_WORKER_AUDIENCE'); this.serviceAccount = required('SF_TASKS_SERVICE_ACCOUNT');
    if (new URL(this.url).protocol !== 'https:') throw new Error('HTTPS_WORKER_REQUIRED');
  }
  async enqueue(event: OutboxEvent) {
    if (event.topic !== 'extraction' || !event.payload.job_id) return;
    const client = await this.auth.getClient(); const token = await client.getAccessToken();
    const response = await fetch(`https://cloudtasks.googleapis.com/v2/${this.parent}/tasks`, {
      method: 'POST', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ task: { name: `${this.parent}/tasks/sf-${event.id}`, dispatchDeadline: '180s', scheduleTime: event.next_attempt_at,
        httpRequest: { httpMethod: 'POST', url: `${this.url.replace(/\/$/,'')}/tasks/extract`, headers: { 'Content-Type': 'application/json' },
          oidcToken: { serviceAccountEmail: this.serviceAccount, audience: this.audience },
          body: Buffer.from(JSON.stringify({ job_id: event.payload.job_id, generation: event.payload.generation })).toString('base64') } } }),
    });
    // ALREADY_EXISTS means the same durable event was already accepted; delivery remains idempotent in DB.
    if (!response.ok && response.status !== 409) throw new Error('TASK_DELIVERY_FAILED');
  }
}

/** The local queue keeps the DB outbox unacknowledged until the receiver has completed. */
export class LocalTaskQueue implements TaskQueue {
  constructor(private readonly run: (id: string) => Promise<unknown>) {}
  async enqueue(event: OutboxEvent) { if (event.topic === 'extraction' && event.payload.job_id) await this.run(event.payload.job_id); }
}
export async function dispatchOutbox(repo: WorkerRepository, queue: TaskQueue) {
  const events = await repo.claimOutbox();
  for (const event of events) {
    try {
      if (event.topic === 'budget_warning') process.stderr.write(`${JSON.stringify({ operation:'budget_warning', budget_id:/^[a-f0-9-]{36}$/.test(event.payload.budget_id??'')?event.payload.budget_id:undefined, level:'80_percent' })}\n`);
      else await queue.enqueue(event);
      await repo.ackOutbox(event, true);
    }
    catch { await repo.ackOutbox(event, false); }
  }
  return events.length;
}

/** Called by the BFF after request_extraction commits. Failure leaves the durable outbox intact. */
export async function requestImmediateDispatch(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (env.SF_MODE === 'live') return false; // The live BFF can enqueue using CloudTasksQueue and its outbox event.
  if (env.SF_MODE !== 'local' || !env.SF_WORKER_TOKEN) throw new Error('LOCAL_WORKER_CONFIGURATION');
  try {
    const response = await fetch(`${env.SF_WORKER_URL ?? 'http://127.0.0.1:3101'}/dispatch`, { method: 'POST', headers: { authorization: `Bearer ${env.SF_WORKER_TOKEN}` }, signal: AbortSignal.timeout(3000) });
    return response.ok;
  } catch { return false; }
}

export async function enqueueExtraction(jobId: string, generation?: number, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!/^[a-f0-9-]{36}$/.test(jobId)) throw new Error('INVALID_JOB_ID');
  if (env.SF_MODE === 'local') return requestImmediateDispatch(env);
  if (env.SF_MODE !== 'live') throw new Error('MODE_REQUIRED');
  try {
    await new CloudTasksQueue(env).enqueue({ id: jobId, topic: 'extraction', aggregate_id: jobId, lease_token: jobId, payload: { job_id: jobId, generation }, next_attempt_at: new Date().toISOString() });
    return true;
  } catch { return false; }
}
