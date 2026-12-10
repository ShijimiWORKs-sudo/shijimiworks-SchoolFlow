import pg from 'pg';
import {config} from '../../../packages/domain/config';
import {AppError} from '../../../packages/domain/errors';

pg.types.setTypeParser(1082,(value:string)=>value);
export interface Actor { userId:string; sessionId:string; authenticatedAt:string; }
let pool:pg.Pool;
export function apiPool() { return pool ??= new pg.Pool({connectionString:config().apiDatabaseUrl,max:8,connectionTimeoutMillis:5000}); }
export async function transaction<T>(actor:Actor,fn:(client:pg.PoolClient)=>Promise<T>,requireProfile=true) {
  const client=await apiPool().connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.actor_id',$1,true), set_config('app.session_id',$2,true), set_config('app.authenticated_at',$3,true)",[actor.userId,actor.sessionId,actor.authenticatedAt]);
    if(requireProfile && !(await client.query('SELECT sf_private.actor_is_active() AS ok')).rows[0].ok) throw new AppError('AUTH_REQUIRED',401);
    const result=await fn(client); await client.query('COMMIT'); return result;
  } catch(error) {await client.query('ROLLBACK'); throw error;} finally {client.release();}
}
const commands = new Set(['bootstrap_profile','create_household','update_profile','update_consent','register_document','claim_upload','finalize_upload','set_page_selections','update_document_metadata','request_extraction','cancel_extraction','confirm_candidates','create_manual_item','update_candidate','create_manual_candidate','discard_candidate','recent_proof','request_deletion','get_deletion_status','usage_snapshot','logout_session','record_analytics','prepare_calendar_export','record_calendar_result']);
export async function command(actor:Actor,name:string,body:unknown) {
  if(!commands.has(name)) throw new Error('Unregistered command');
  return transaction(actor,async c=>(await c.query(`SELECT sf_private.${name}($1::jsonb) AS data`,[JSON.stringify(body)])).rows[0].data,name!=='bootstrap_profile');
}
