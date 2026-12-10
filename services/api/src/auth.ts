import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import pg from 'pg';
import {config} from '../../../packages/domain/config';
import {AppError} from '../../../packages/domain/errors';
import type {Actor} from './db';
type Session=Actor & {mode:'local'|'live';expires:number;accessToken?:string;refreshToken?:string};
export function cookies(request:Request) {return Object.fromEntries((request.headers.get('cookie')??'').split(';').filter(x=>x.includes('=')).map(x=>{const [name,...value]=x.trim().split('=');return [name,value.join('=')];}));}
const cookieName='sf_session';
function seal(payload:unknown) {
  const key=createHash('sha256').update(config().cookieSecret).digest(); const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  const data=Buffer.concat([cipher.update(JSON.stringify(payload),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');
}
function unseal<T>(input:string):T {
  try {const data=Buffer.from(input,'base64url'); const key=createHash('sha256').update(config().cookieSecret).digest();
    const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12)); decipher.setAuthTag(data.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString());
  } catch {throw new AppError('AUTH_REQUIRED',401);}
}
export function signedToken(value:Record<string,unknown>,seconds:number) {return seal({...value,expires:Date.now()+seconds*1000});}
export function readToken<T extends Record<string,any>>(value:string,actor?:Actor):T {
  const token=unseal<T>(value);
  if(token.expires<Date.now() || actor&&(token.userId!==actor.userId||token.sessionId!==actor.sessionId)) throw new AppError('FORBIDDEN',403);
  return token;
}
function cookie(name:string,value:string,httpOnly=true,maxAge=2592000){return `${name}=${value}; Path=/; SameSite=Strict; Max-Age=${maxAge}${httpOnly?'; HttpOnly':''}${config().mode==='live'?'; Secure':''}`;}
export function sessionCookie(value:Session){return cookie(cookieName,seal(value));}
export function clearSessionCookie(){return cookie(cookieName,'',true,0);}
export function csrf(request:Request) {
  const existing=cookies(request).sf_csrf;
  const value=existing&&/^[a-f0-9]{64}$/.test(existing)?existing:randomBytes(32).toString('hex');
  return {value,cookie:cookie('sf_csrf',value,true,86400)};
}
export function checkCsrf(request:Request) {
  const env=config();
  // Next may normalize the internal Request.url hostname to localhost. Check
  // the externally supplied Host plus exact configured Origin and CSRF token.
  if(request.headers.get('origin')!==env.origin || request.headers.get('host')!==new URL(env.origin).host)throw new AppError('CSRF_FAILED',403);
  const expected=cookies(request).sf_csrf??''; const actual=request.headers.get('x-csrf-token')??'';
  if(!/^[a-f0-9]{64}$/.test(actual)||expected.length!==actual.length||!timingSafeEqual(Buffer.from(expected),Buffer.from(actual)))throw new AppError('CSRF_FAILED',403);
}
let authPool:pg.Pool;
function pool(){return authPool??=new pg.Pool({connectionString:config().authDatabaseUrl,max:3});}
function supabase(){const e=config();if(e.mode!=='live')throw new AppError('FORBIDDEN',403);return createClient(e.supabaseUrl!,e.supabaseAnonKey!,{auth:{persistSession:false,autoRefreshToken:false}});}
const jwks=new Map<string,ReturnType<typeof createRemoteJWKSet>>();
async function verifyLive(accessToken:string) {
  const url=config().supabaseUrl!; const issuer=url+'/auth/v1';
  if(!jwks.has(url))jwks.set(url,createRemoteJWKSet(new URL(issuer+'/.well-known/jwks.json')));
  const {payload}=await jwtVerify(accessToken,jwks.get(url)!,{issuer,audience:'authenticated',algorithms:['ES256','RS256']});
  const {data,error}=await supabase().auth.getUser(accessToken);
  if(error||!data.user?.email_confirmed_at||data.user.id!==payload.sub||typeof payload.session_id!=='string')throw new AppError('AUTH_REQUIRED',401);
  const amr=payload.amr as {method:string;timestamp:number}[]|undefined;
  const at=Math.max(0,...(amr??[]).filter(x=>['otp','password','mfa/totp','totp'].includes(x.method)).map(x=>x.timestamp));
  return {userId:payload.sub!,sessionId:payload.session_id,authenticatedAt:new Date(at*1000).toISOString()};
}
export async function authenticate(request:Request):Promise<Session> {
  const encoded=cookies(request)[cookieName];if(!encoded)throw new AppError('AUTH_REQUIRED',401);
  const session=unseal<Session>(encoded);
  if(session.mode!==config().mode||session.expires<Date.now())throw new AppError('AUTH_REQUIRED',401);
  if(session.mode==='live'){
    if(!session.accessToken)throw new AppError('AUTH_REQUIRED',401);
    const verified=await verifyLive(session.accessToken);
    if(verified.userId!==session.userId||verified.sessionId!==session.sessionId)throw new AppError('AUTH_REQUIRED',401);
    return {...session,...verified};
  }
  return session;
}
export async function throttle(request:Request,identity:string,verification=false) {
  // Reverse proxy must overwrite X-Forwarded-For; email bucket is independent.
  const ip=config().mode==='local'?'loopback':(request.headers.get('x-forwarded-for')?.split(',')[0].trim()??'unknown');
  for(const [kind,key,max] of [['ip',ip,30],['identity',identity.toLowerCase(),verification?5:3]] as const){
    const hash=createHmac('sha256',config().cookieSecret).update(`${kind}:${verification}:${key}`).digest('hex');
    if(!(await pool().query('SELECT sf_bff.throttle($1,$2) AS ok',[hash,max])).rows[0].ok)throw new AppError('RATE_LIMIT',429);
  }
}
export async function localLogin(identity:string):Promise<Session> {
  if(config().mode!=='local')throw new AppError('NOT_FOUND',404);
  const result=await pool().query('SELECT auth.local_fixture_session($1) AS session',[identity]);
  return {...result.rows[0].session,mode:'local',expires:Date.now()+30*86400000};
}
export async function requestOtp(email:string) {
  const {error}=await supabase().auth.signInWithOtp({email,options:{shouldCreateUser:false}});
  // Do not expose whether an address exists. Supabase also enforces OTP throttles.
  if(error && error.status && error.status>=500)throw new AppError('PROVIDER_UNAVAILABLE',503,true);
}
export async function verifyOtp(email:string,token:string):Promise<Session> {
  const {data,error}=await supabase().auth.verifyOtp({email,token,type:'email'});
  if(error||!data.session)throw new AppError('AUTH_REQUIRED',401);
  return {...await verifyLive(data.session.access_token),mode:'live',accessToken:data.session.access_token,refreshToken:data.session.refresh_token,expires:Date.now()+30*86400000};
}
export async function refreshSession(request:Request):Promise<Session> {
  const old=unseal<Session>(cookies(request)[cookieName]??'');
  if(old.mode!=='live'||!old.refreshToken||old.expires<Date.now())throw new AppError('AUTH_REQUIRED',401);
  const {data,error}=await supabase().auth.refreshSession({refresh_token:old.refreshToken});
  if(error||!data.session)throw new AppError('AUTH_REQUIRED',401);
  const actor=await verifyLive(data.session.access_token);
  if(actor.sessionId!==old.sessionId||actor.userId!==old.userId)throw new AppError('AUTH_REQUIRED',401);
  return {...old,...actor,accessToken:data.session.access_token,refreshToken:data.session.refresh_token};
}
export async function providerLogout(session:Session) {
  if(session.mode==='local')return;
  await fetch(config().supabaseUrl+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:config().supabaseAnonKey!,Authorization:`Bearer ${session.accessToken}`},signal:AbortSignal.timeout(10000)}).catch(()=>{});
}
