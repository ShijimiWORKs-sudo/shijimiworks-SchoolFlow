import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createParentRepository} from '../../apps/mobile/src/parent';
import {shareSurveyWhenAllowed} from '../../apps/mobile/src/parent-ui/survey-share';
const setup=()=>{const store=new Map<string,string>();return createParentRepository({async getItem(k){return store.get(k)??null;},async setItem(k,v){store.set(k,v);},async removeItem(k){store.delete(k);}},{id:()=>crypto.randomUUID(),now:()=>new Date().toISOString()});};
test('outbound-stop mode and unreadable settings prevent any survey handoff',async()=>{
 let shared=0;const repo=setup();
 await assert.rejects(shareSurveyWhenAllowed(repo,async()=>true,async()=>{shared++;}));
 await assert.rejects(shareSurveyWhenAllowed({load:async()=>({status:'unavailable',message:'safe',rawPreserved:true})},async()=>true,async()=>{shared++;}));
 assert.equal(shared,0);
});
test('survey sharing requires explicit confirmation and rechecks mode after confirmation',async()=>{
 const repo=setup();await repo.setCalendarSettings(null,false,false);let shared=0;
 assert.equal(await shareSurveyWhenAllowed(repo,async()=>false,async()=>{shared++;}),false);
 await assert.rejects(shareSurveyWhenAllowed(repo,async()=>{await repo.setCalendarSettings(null,false,true);return true;},async()=>{shared++;}));assert.equal(shared,0);
 await repo.setCalendarSettings(null,false,false);
 assert.equal(await shareSurveyWhenAllowed(repo,async()=>true,async()=>{shared++;}),true);assert.equal(shared,1);
});
