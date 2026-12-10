import path from 'node:path';
import fs from 'node:fs';
import {config as loadEnv} from 'dotenv';

export function projectRoot() {
  let current = process.cwd();
  while (!fs.existsSync(path.join(current, 'packages', 'contracts', 'design'))) {
    const parent = path.dirname(current);
    if (parent === current) throw new Error('SchoolFlow project root not found');
    current = parent;
  }
  return current;
}
loadEnv({path: path.join(projectRoot(), '.env'), quiet: true});
export function config() {
  const mode = process.env.SF_MODE;
  if (mode !== 'local' && mode !== 'live') throw new Error('SF_MODE must explicitly be local or live');
  const required = ['SF_APP_ORIGIN','SF_COOKIE_SECRET','SF_API_DATABASE_URL'];
  if (mode === 'live') required.push('SUPABASE_URL','SUPABASE_ANON_KEY','SF_PROVIDER_REGION','SF_PROVIDER_CONFIG_VERSION','SF_PROVIDER_TERMS_REVIEWED_AT');
  for (const key of required) if (!process.env[key]) throw new Error(`Missing configuration: ${key}`);
  if (process.env.SF_COOKIE_SECRET!.length < 32) throw new Error('SF_COOKIE_SECRET must have at least 32 characters');
  const origin = new URL(process.env.SF_APP_ORIGIN!);
  if (mode === 'live' && origin.protocol !== 'https:') throw new Error('Live mode requires HTTPS');
  if (mode === 'local' && !['127.0.0.1','localhost','[::1]'].includes(origin.hostname)) throw new Error('Fixture mode requires loopback origin');
  return { mode, origin:origin.origin, cookieSecret: process.env.SF_COOKIE_SECRET!,
    apiDatabaseUrl:process.env.SF_API_DATABASE_URL!, authDatabaseUrl:process.env.SF_AUTH_DATABASE_URL,
    supabaseUrl:process.env.SUPABASE_URL, supabaseAnonKey:process.env.SUPABASE_ANON_KEY,
    providerConfigVersion:process.env.SF_PROVIDER_CONFIG_VERSION ?? 'local-fixture-v1',
    providerRegion:process.env.SF_PROVIDER_REGION ?? 'local-only',
    workerUrl:process.env.SF_WORKER_URL ?? 'http://127.0.0.1:3101', workerToken:process.env.SF_WORKER_TOKEN,
    root:projectRoot()
  } as const;
}
