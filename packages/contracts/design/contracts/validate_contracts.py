"""Read-only static checks for the SchoolFlow design package.

Requires Python 3.10+, PyYAML and jsonschema. Does not access the network,
connect to PostgreSQL, execute schema.sql, or validate real application behavior.
Run: python contracts/validate_contracts.py
"""
from pathlib import Path
import csv
import json
import re
import sys

import yaml
from jsonschema import Draft202012Validator, FormatChecker

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent
api = yaml.safe_load((HERE / 'openapi.yaml').read_text(encoding='utf-8'))
extraction = json.loads((HERE / 'extraction.schema.json').read_text(encoding='utf-8'))
examples = json.loads((HERE / 'examples.json').read_text(encoding='utf-8'))
sql = (HERE / 'schema.sql').read_text(encoding='utf-8')
errors = []
notes = []

def check(ok, message):
    if not ok:
        errors.append(message)

def pointer(ref):
    value = api
    check(ref.startswith('#/'), 'Non-local OpenAPI reference: '+ref)
    if not ref.startswith('#/'):
        return None
    for part in ref[2:].split('/'):
        part = part.replace('~1', '/').replace('~0', '~')
        if not isinstance(value, dict) or part not in value:
            errors.append('Unresolved OpenAPI reference: '+ref)
            return None
        value = value[part]
    return value

visited = set()
def refs(value):
    if isinstance(value, (dict,list)):
        if id(value) in visited:
            return
        visited.add(id(value))
    if isinstance(value,dict):
        if '$ref' in value:
            pointer(value['$ref'])
        for v in value.values():
            refs(v)
    elif isinstance(value,list):
        for v in value:
            refs(v)

refs(api)
operations = []
fr_coverage = set()
for path, methods in api['paths'].items():
    for method, operation in methods.items():
        if method not in {'get','put','post','patch','delete','head','options','trace'}:
            continue
        operations.append(operation['operationId'])
        fr_coverage.update(r for r in operation.get('x-requirements',[]) if r.startswith('FR-'))
        params = []
        for p in methods.get('parameters',[]) + operation.get('parameters',[]):
            params.append(pointer(p['$ref']) if '$ref' in p else p)
        for name in re.findall(r'\{([^}]+)\}', path):
            check(any(p and p.get('in')=='path' and p.get('name')==name and p.get('required') for p in params),
                  f'Missing required path parameter: {method} {path} {name}')
        # Provider callbacks use verified provider event IDs, not a client header.
        if method in {'post','put','patch','delete'} and path.startswith('/v1/') and not path.startswith('/v1/webhooks/'):
            check(any(p and p.get('in')=='header' and p.get('name')=='Idempotency-Key' and p.get('required') for p in params),
                  f'Missing mutation idempotency header: {method} {path}')
check(len(operations)==len(set(operations)), 'Duplicate operationId')
check(fr_coverage=={f'FR-{i:02d}' for i in range(1,30)}, 'FR coverage differs from FR-01..29')

Draft202012Validator.check_schema(extraction)
for name,schema in api['components']['schemas'].items():
    try:
        Draft202012Validator.check_schema(schema)
    except Exception as exc:
        errors.append('Invalid component schema '+name+': '+str(exc))

# Resolution is explicitly local: all OpenAPI refs were checked above.
def validate(value,schema,valid,label):
    root_schema=dict(schema)
    root_schema['components']=api['components']
    validator=Draft202012Validator(root_schema,format_checker=FormatChecker())
    failures=list(validator.iter_errors(value))
    check((not failures)==valid, label+': '+('unexpected pass' if not failures else failures[0].message))

confirm_schema=api['paths']['/v1/documents/{document_id}/confirmations']['post']['requestBody']['content']['application/json']['schema']
manual_schema=api['paths']['/v1/items']['post']['requestBody']['content']['application/json']['schema']
validate(examples['valid_extraction'],extraction,True,'valid extraction')
validate(examples['valid_normalized_invalid_date'],extraction,True,'normalized invalid date')
validate(examples['valid_confirmation'],confirm_schema,True,'create confirmation')
validate(examples['valid_update_existing_confirmation'],confirm_schema,True,'update confirmation')
validate(examples['valid_manual_item'],manual_schema,True,'manual item')
for case in examples['schema_invalid_examples']:
    validate(case['value'],extraction,False,'invalid extraction: '+case['name'])
for case in examples['schema_invalid_confirmation_examples']:
    validate(case['value'],confirm_schema,False,'invalid confirmation: '+case['name'])

# Narrow structural SQL inspection, deliberately not described as SQL execution.
tables = {}
for name,body in re.findall(r'CREATE TABLE sf\.(\w+) \((.*?)\n\);',sql,re.S):
    columns={}
    for line in body.splitlines():
        m=re.match(r'^  ([a-z][a-z0-9_]*)\s+([^,]+)',line)
        if m and m.group(1).upper() not in {'CHECK','UNIQUE','PRIMARY','FOREIGN','CONSTRAINT'}:
            columns[m.group(1)]=m.group(2)
    unique=set()
    for key in re.findall(r'(?:PRIMARY KEY|UNIQUE)\s*\(([^)]+)\)',body):
        unique.add(tuple(x.strip() for x in key.split(',')))
    for col,definition in columns.items():
        if 'PRIMARY KEY' in definition or re.search(r'\bUNIQUE\b',definition):
            unique.add((col,))
    tables[name]={'body':body,'columns':columns,'unique':unique}
check(len(tables)==len(re.findall(r'^CREATE TABLE sf\.',sql,re.M)), 'SQL table parser coverage mismatch')
fk_count=0
for name,table in tables.items():
    for local,target,remote in re.findall(r'FOREIGN KEY \(([^)]+)\) REFERENCES sf\.(\w+)\(([^)]+)\)',table['body']):
        fk_count+=1
        local_cols=tuple(x.strip() for x in local.split(','))
        remote_cols=tuple(x.strip() for x in remote.split(','))
        check(all(c in table['columns'] for c in local_cols), f'Unknown FK local columns: {name} {local_cols}')
        check(target in tables, f'Unknown FK table: {name} -> {target}')
        if target in tables:
            check(all(c in tables[target]['columns'] for c in remote_cols), f'Unknown FK referenced columns: {target} {remote_cols}')
            check(remote_cols in tables[target]['unique'],f'FK target not declared unique: {target} {remote_cols}')
        check(len(local_cols)==len(remote_cols),f'FK arity mismatch: {name}')
check('ENABLE ROW LEVEL SECURITY' in sql and 'FORCE ROW LEVEL SECURITY' in sql,'RLS declarations missing')
check('NOBYPASSRLS' in sql,'Restricted role declaration missing')
check('REFERENCES sf.documents' in tables['action_items']['body'],'Missing optional document reference')
check(not re.search(r'REFERENCES sf\.documents\([^)]*\)\s+ON DELETE CASCADE',tables['action_items']['body']),
      'Document deletion must not cascade to action_items')

expected={f'{kind}-{i:02d}' for kind,n in [('FR',29),('BR',36),('NFR',25),('SC',12),('AT',29)] for i in range(1,n+1)}
with (PACKAGE/'traceability.csv').open(encoding='utf-8-sig',newline='') as f:
    rows=list(csv.DictReader(f))
check(len(rows)==131 and {r['requirement_id'] for r in rows}==expected,'Traceability coverage mismatch')
basic=(PACKAGE/'SchoolFlow_Basic_Design_v1.0.md').read_text(encoding='utf-8')
detail=(PACKAGE/'SchoolFlow_Detailed_Design_v1.0.md').read_text(encoding='utf-8')
check('<!--' not in basic+detail,'Unresolved document placeholder')
for row in rows:
    for prefix,doc,column in [('BD',basic,'basic_design_sections'),('DD',detail,'detailed_design_sections')]:
        for ref in re.findall(prefix+r'-\d{2}',row[column]):
            check(bool(re.search(r'^## '+re.escape(ref)+r'\.',doc,re.M)),f'Broken design section: {row["requirement_id"]} -> {ref}')
    for operation in row['api_operations'].split('; '):
        if operation and operation!='業務API以外の基盤・実機・運用制御':
            check(operation in operations,'Unknown traceability API: '+operation)
for doc in [basic,detail]:
    for path in re.findall(r'!\[[^\]]*\]\(([^)]+)\)',doc):
        check((PACKAGE/path).exists(),'Missing diagram: '+path)

result={
    'status':'PASS' if not errors else 'FAIL',
    'openapi_paths':len(api['paths']), 'openapi_operations':len(operations),
    'openapi_component_schemas':len(api['components']['schemas']),
    'fr_coverage':len(fr_coverage), 'normal_fixtures':5,
    'invalid_fixtures':len(examples['schema_invalid_examples'])+len(examples['schema_invalid_confirmation_examples']),
    'sql_tables':len(tables), 'table_level_foreign_keys_checked':fk_count,
    'traceability_rows':len(rows), 'errors':errors,
    'not_executed':['Full OpenAPI specification validation','PostgreSQL parser/runtime/migration','RLS real roles/concurrency','HTTP/server integration','Provider integration','iOS/Android device tests','Performance/quality/business validation'],
}
print(json.dumps(result,ensure_ascii=False,indent=2))
sys.exit(1 if errors else 0)
