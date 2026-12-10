import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import {projectRoot} from './config';
import {AppError} from './errors';

const contract = YAML.parse(fs.readFileSync(path.join(projectRoot(),'packages/contracts/design/contracts/openapi.yaml'),'utf8'));
const ajv = new Ajv2020({strict:false,allErrors:true});
addFormats(ajv);
ajv.addSchema({$id:'schoolflow-contract',components:contract.components});
function references(value:any):any {
  if(Array.isArray(value)) return value.map(references);
  if(value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='$ref'&&typeof v==='string'&&v.startsWith('#/')?'schoolflow-contract'+v:references(v)]));
  return value;
}
const operations = new Map<string,any>();
for(const routes of Object.values(contract.paths) as any[]) for(const op of Object.values(routes) as any[]) if(op.operationId) operations.set(op.operationId,op);
export function validateRequest(operation:string,value:unknown) {
  const op=operations.get(operation);
  if(!op || op['x-phase']!=='P0') throw new AppError('NOT_FOUND',404);
  const schema=op.requestBody?.content?.['application/json']?.schema;
  if(schema) {
    const validate=ajv.compile(references(schema));
    if(!validate(value)) throw new AppError('INVALID_INPUT');
  }
}
export function validateSchema(name:string,value:unknown) {
  const validate=ajv.compile({$ref:`schoolflow-contract#/components/schemas/${name}`});
  if(!validate(value)) throw new AppError('INVALID_INPUT');
}
