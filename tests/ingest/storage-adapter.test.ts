import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {SupabasePrivateStorage} from '../../services/api/src/storage.js';

test('Supabase transport uses private bucket checks, canonical DELETE prefixes and authenticated info',async()=>{
  const original=globalThis.fetch;const calls:Array<{url:string;method?:string;body?:string}>=[];
  const key=`pages/${randomUUID()}/${randomUUID()}.png`;
  globalThis.fetch=async(input,init)=>{
    const url=String(input);calls.push({url,method:init?.method,body:init?.body as string});
    assert.equal((init?.headers as Record<string,string>).authorization,'Bearer fixture-server-secret');
    if(url.includes('/bucket/'))return Response.json({public:false,versioning_status:'DISABLED'});
    if(url.includes('/object/info/'))return Response.json({code:'NoSuchKey'},{status:404});
    return Response.json([]);
  };
  try{
    const storage=new SupabasePrivateStorage('https://example.supabase.co','fixture-server-secret','originals');
    await storage.remove(key);assert.equal(await storage.exists(key),false);
    const deletion=calls.find(call=>call.method==='DELETE')!;assert.equal(deletion.url,'https://example.supabase.co/storage/v1/object/originals');assert.deepEqual(JSON.parse(deletion.body!),{prefixes:[key]});
    assert(!calls.some(call=>call.url.includes('/sign/')||call.url.includes('/public/')));
  }finally{globalThis.fetch=original;}
});
test('public/versioned buckets and authority errors fail closed rather than report successful deletion',async()=>{
  const original=globalThis.fetch;const key=`raw/${randomUUID()}/${randomUUID()}`;
  try{
    const storage=new SupabasePrivateStorage('https://example.supabase.co','fixture-server-secret','originals');
    globalThis.fetch=async()=>Response.json({public:true});await assert.rejects(storage.remove(key),/PRIVATE_UNVERSIONED_BUCKET_REQUIRED/);
    globalThis.fetch=async()=>Response.json({public:false,versioning_status:'SUSPENDED'});await assert.rejects(storage.get(key),/PRIVATE_UNVERSIONED_BUCKET_REQUIRED/);
    globalThis.fetch=async(input)=>String(input).includes('/bucket/')?Response.json({public:false}):Response.json({code:'AccessDenied'},{status:403});
    await assert.rejects(storage.exists(key),/STORAGE_READ_FAILED/);
  }finally{globalThis.fetch=original;}
});
