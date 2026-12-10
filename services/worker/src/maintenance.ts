import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { PrivateStorage } from '../../api/src/storage.js';
import type { WorkerRepository } from './repository.js';

/** Minimal deletion journal; keep this path on storage independent of the normal DB/object backup in live deployments. */
export async function runMaintenance(repo: WorkerRepository, storage: PrivateStorage, journalPath: string) {
  await repo.maintenance();
  const tasks = await repo.deletions(); let completed = 0; let pending = 0;
  for (const task of tasks) {
    try {
      const journal = resolve(journalPath); await mkdir(dirname(journal), { recursive: true });
      await appendFile(journal, `${JSON.stringify({ deletion_id: task.id, target_id: task.target_id, target_epoch: task.target_epoch, scope: task.scope, document_ids:task.targets.document_ids??[], item_ids:task.targets.item_ids??[], observed_at: new Date().toISOString() })}\n`, { mode: 0o600 });
      for (const key of task.targets.object_keys) {
        await storage.remove(key);
        if (await storage.exists(key)) throw new Error('PHYSICAL_DELETE_NOT_CONFIRMED');
      }
      // Includes orphan objects written before a decoder process crashed ahead of its DB registration.
      for (const documentId of task.targets.document_ids ?? []) await storage.removeDocument(documentId);
      if (task.targets.auth_user_id) {
        if (process.env.SF_MODE === 'local') await repo.deleteLocalAuthUser(task.targets.auth_user_id);
        else if (process.env.SF_MODE === 'live' && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
          const response = await fetch(`${new URL(process.env.SUPABASE_URL).origin}/auth/v1/admin/users/${task.targets.auth_user_id}`, { method: 'DELETE', headers: { authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, apikey: process.env.SUPABASE_SERVICE_ROLE_KEY }, signal: AbortSignal.timeout(15_000) });
          if (!response.ok && response.status !== 404) throw new Error('AUTH_DELETE_FAILED');
        } else throw new Error('AUTH_DELETE_CONFIGURATION');
      }
      await repo.purge(task); completed++;
    } catch { pending++; } // Keep task pending; no false deletion-success record.
  }
  return { completed, pending };
}
