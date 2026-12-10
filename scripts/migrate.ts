import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import {config} from '../packages/domain/config';
const env=config();
const client=new pg.Client({connectionString:process.env.SF_ADMIN_DATABASE_URL});
await client.connect();
try {
  if(env.mode==='local') await client.query(await fs.readFile(path.join(env.root,'scripts/local-auth.sql'),'utf8'));
  await client.query('CREATE TABLE IF NOT EXISTS public.schoolflow_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const directory=path.join(env.root,'supabase/migrations');
  for(const file of (await fs.readdir(directory)).filter(x=>x.endsWith('.sql')).sort()) {
    if((await client.query('SELECT 1 FROM public.schoolflow_migrations WHERE name=$1',[file])).rowCount) continue;
    const sql=(await fs.readFile(path.join(directory,file),'utf8')).replace(/^BEGIN;\r?$/m,'').replace(/^COMMIT;\s*$/m,'');
    await client.query('BEGIN');
    try {await client.query(sql);await client.query('INSERT INTO public.schoolflow_migrations(name) VALUES($1)',[file]);await client.query('COMMIT');}
    catch(error){await client.query('ROLLBACK');throw error;}
    console.log('Applied '+file);
  }
  await client.query(await fs.readFile(path.join(env.root,'scripts/bff-auth.sql'),'utf8'));
  if(env.mode==='local') {
    await client.query(await fs.readFile(path.join(env.root,'scripts/local-auth-worker.sql'),'utf8'));
    for(const [envKey,role] of [['SF_API_DATABASE_URL','sf_api'],['SF_WORKER_DATABASE_URL','sf_worker'],['SF_AUTH_DATABASE_URL','sf_auth']]) {
      const uri=new URL(process.env[envKey]!); const user=decodeURIComponent(uri.username);
      if(!/^sf_(api|worker|auth)_login$/.test(user)) throw new Error('Unexpected local login');
      if(!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[user])).rowCount) await client.query(`CREATE ROLE ${user} LOGIN NOBYPASSRLS`);
      await client.query(`ALTER ROLE ${user} PASSWORD '${decodeURIComponent(uri.password).replaceAll("'","''")}'`);
      await client.query(`GRANT ${role} TO ${user}`);
    }
    await client.query(await fs.readFile(path.join(env.root,'scripts/local-seed.sql'),'utf8'));
    await client.query('INSERT INTO sf_private.runtime_settings(singleton,provider_config_version,price_config_version,estimate_per_page_micros,daily_attempt_limit,budget_micros) VALUES(true,$1,$2,$3,20,$4) ON CONFLICT(singleton) DO NOTHING',[
      env.providerConfigVersion,process.env.SF_PRICE_VERSION??'local-fixture-v1',Number(process.env.SF_ESTIMATE_PER_PAGE_MICROS??10000),Number(process.env.SF_BUDGET_MICROS??100000000)
    ]);
  }
  console.log('Migrations complete. Runtime logins have limited role grants.');
} finally {await client.end();}
