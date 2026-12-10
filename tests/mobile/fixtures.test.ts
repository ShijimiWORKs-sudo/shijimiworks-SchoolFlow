import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import sharp from 'sharp';
import {validDate} from '../../packages/domain/actions';

const root=fileURLToPath(new URL('../../',import.meta.url));
const assets=join(root,'apps/mobile/assets');
const catalogue=JSON.parse(await readFile(join(assets,'samples/catalogue.json'),'utf8'));
const manifest=JSON.parse(await readFile(join(root,'tests/fixtures/fixture-manifest.json'),'utf8'));
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

test('mobile originals are the unchanged, allowlisted PNG/JPEG/three-page PDF fixtures',async()=>{
  assert.equal(catalogue.schemaVersion,1);
  assert.match(catalogue.notice,/合成サンプル専用/);
  assert.match(catalogue.notice,/クラウド未接続/);
  assert.match(catalogue.notice,/実OCR\/AIの結果ではありません/);
  const sourceManifest=await readFile(join(root,'tests/fixtures/fixture-manifest.json'));
  assert.equal(catalogue.sourceManifestSha256,hash(sourceManifest));
  assert.deepEqual(await readFile(join(assets,'samples/fixture-manifest.json')),sourceManifest);
  assert.deepEqual(catalogue.samples.map((sample:any)=>sample.format),['PNG','JPEG','PDF']);
  assert.deepEqual(catalogue.samples.map((sample:any)=>sample.pages.length),[1,1,3]);
  for(const sample of catalogue.samples){
    const fixture=manifest.files.find((file:any)=>file.name===sample.sourceFilename);
    assert.ok(fixture);
    const original=await readFile(join(root,'tests/fixtures',sample.sourceFilename));
    const bundled=await readFile(join(assets,'samples',sample.sourceFilename));
    assert.deepEqual(bundled,original);
    assert.equal(hash(bundled),fixture.sha256);
    assert.equal(sample.sourceSha256,fixture.sha256);
    for(const page of sample.pages){
      const imageBytes=await readFile(join(assets,'samples',page.imageFile));
      const image=await sharp(imageBytes).metadata();
      assert.equal(hash(imageBytes),page.imageSha256);
      assert.equal(page.width,image.width);
      assert.equal(page.height,image.height);
      assert.equal(page.width,900);
      assert.equal(page.height,1200);
    }
  }
});

test('each bundled PDF page is reproducible from its actual source page, in order',{
  skip:process.platform!=='win32'?'Reference PNGs were generated with the Windows safe decoder/font renderer; cross-platform fixture hash, page and evidence checks remain active.':false,
},async()=>{
  const pdf=catalogue.samples.find((sample:any)=>sample.format==='PDF');
  assert.deepEqual(pdf.pages.map((page:any)=>page.pageNumber),[1,2,3]);
  assert.equal(new Set(pdf.pages.map((page:any)=>page.imageSha256)).size,3);
  // This re-renders all three actual PDF pages through the existing decoder,
  // checks byte identity of every generated output, and never changes a file.
  const result=await promisify(execFile)(process.execPath,['--import','tsx','scripts/generate-mobile-assets.ts','--check'],{cwd:root,timeout:60_000,windowsHide:true});
  assert.match(result.stdout,/Verified 14 mobile asset files/);
});

test('fixture candidates retain the source dates, amount, exact excerpts and page references',()=>{
  const ids=new Set<string>();
  let candidateCount=0;
  for(const sample of catalogue.samples){
    const source=manifest.files.find((file:any)=>file.name===sample.sourceFilename);
    for(const page of sample.pages){
      const fixturePage=source.pages.find((entry:any)=>entry.source_page_number===page.pageNumber);
      assert.equal(page.evidenceText,fixturePage.text);
      assert.equal(page.candidates.length,fixturePage.candidate?1:0);
      for(const candidate of page.candidates){
        candidateCount++;
        assert.ok(!ids.has(candidate.id));ids.add(candidate.id);
        for(const [key,value] of Object.entries(fixturePage.candidate))if(key!=='evidence')assert.deepEqual(candidate[key],value);
        assert.ok(validDate(candidate.due_date));
        assert.equal(candidate.evidence_verified,true);
        assert.ok(candidate.evidence.length>0);
        for(const evidence of candidate.evidence){
          assert.equal(evidence.page_number,page.pageNumber);
          assert.ok(page.evidenceText.includes(evidence.excerpt));
          assert.ok(evidence.excerpt.length>0);
        }
        if(candidate.inference_flags.includes('year_inferred')){
          assert.deepEqual(candidate.issues.map((issue:any)=>issue.code),['YEAR_INFERRED']);
          assert.ok(candidate.evidence.some((evidence:any)=>evidence.excerpt==='2027年4月5日'));
          assert.equal(candidate.due_date,'2027-04-13');
        }else{
          assert.equal(candidate.type,'payment');
          assert.equal(candidate.due_date,'2027-04-15');
          assert.equal(candidate.amount_jpy,500);
        }
      }
    }
  }
  assert.equal(candidateCount,4);
  const pdf=catalogue.samples.find((sample:any)=>sample.format==='PDF');
  assert.deepEqual(pdf.pages[2].candidates,[]);
});

test('mobile sample imports contain only bundled literal asset paths and type-only model imports',async()=>{
  const filename=join(root,'apps/mobile/src/samples.ts');
  const content=await readFile(filename,'utf8');
  const source=ts.createSourceFile(filename,content,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const required:string[]=[];
  function visit(node:ts.Node){
    if(ts.isImportDeclaration(node)){
      assert.ok(ts.isStringLiteral(node.moduleSpecifier));
      if(!node.importClause?.isTypeOnly)assert.equal(node.moduleSpecifier.text,'../assets/samples/catalogue.json');
    }
    if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='require'){
      assert.equal(node.arguments.length,1);
      assert.ok(ts.isStringLiteral(node.arguments[0]));
      const relative=(node.arguments[0] as ts.StringLiteral).text;
      assert.match(relative,/^\.\.\/assets\/samples\/synthetic-notice(?:-page-[123])?\.(?:png|jpg|pdf)$/);
      required.push(relative);
    }
    if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword)assert.fail('No dynamic imports in mobile sample registry');
    ts.forEachChild(node,visit);
  }
  visit(source);
  assert.equal(required.length,8);
  assert.ok(required.includes('../assets/samples/synthetic-notice.pdf'));
  for(const relative of required)assert.ok((await readFile(resolve(dirname(filename),relative))).length>0);
  assert.doesNotMatch(content,/https?:\/\/|fetch\s*\(|process\.env|node:|services\//);
});

test('application artwork has native icon sizes and an opaque iOS icon',async()=>{
  for(const name of ['icon.png','adaptive-icon.png','splash-icon.png']){
    const image=await sharp(join(assets,name)).metadata();
    assert.equal(image.width,1024);assert.equal(image.height,1024);
    assert.equal(image.format,'png');
    assert.equal(image.hasAlpha,name!=='icon.png');
  }
  const favicon=await sharp(join(assets,'favicon.png')).metadata();
  assert.equal(favicon.width,64);assert.equal(favicon.height,64);
});
