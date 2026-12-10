import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
const root=process.cwd();
await fs.mkdir(path.join(root,'.local'),{recursive:true});
const target=path.join(root,'.env');
try { await fs.access(target); console.log('.env already exists; preserved.'); }
catch {
  const secrets=Array.from({length:5},()=>randomBytes(32).toString('hex'));
  const db=(user:string,password:string)=>`postgresql://${user}:${password}@127.0.0.1:55432/schoolflow`;
  await fs.writeFile(target,[
    'SF_MODE=local','SF_APP_ORIGIN=http://127.0.0.1:3000',`SF_COOKIE_SECRET=${secrets[0]}`,
    `SF_ADMIN_DATABASE_URL=${db('postgres',secrets[1])}`,`SF_API_DATABASE_URL=${db('sf_api_login',secrets[2])}`,
    `SF_WORKER_DATABASE_URL=${db('sf_worker_login',secrets[3])}`,`SF_AUTH_DATABASE_URL=${db('sf_auth_login',secrets[4])}`,
    `SF_WORKER_TOKEN=${randomBytes(32).toString('hex')}`,'SF_WORKER_URL=http://127.0.0.1:3101','SF_WORKER_PORT=3101',
    `SF_STORAGE_PATH=${path.join(root,'.local','storage').replaceAll('\\','/')}`,
    'SF_PROVIDER_CONFIG_VERSION=local-fixture-v1','SF_PRICE_VERSION=local-fixture-v1','SF_PROVIDER_REGION=local-only',
    `SF_EXTRACTION_SCHEMA=${path.join(root,'packages/contracts/design/contracts/extraction.schema.json').replaceAll('\\','/')}`,
    `SF_FIXTURE_MANIFEST=${path.join(root,'tests/fixtures/fixture-manifest.json').replaceAll('\\','/')}`,
    'SF_BUDGET_MICROS=100000000','SF_ESTIMATE_PER_PAGE_MICROS=10000',''
  ].join('\n'),{flag:'wx'});
  console.log('Created local-only .env with random credentials. Run npm.cmd run db:start, then npm.cmd run db:migrate.');
}
