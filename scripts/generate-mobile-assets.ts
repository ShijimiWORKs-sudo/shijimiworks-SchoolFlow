import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {normalizeImport,type AllowedMime} from '../services/api/src/ingest';
import type {SampleCandidate} from '../apps/mobile/src/demo/types';

// Build-time only. The mobile bundle imports generated JSON and static assets,
// never this script, the decoder, a server adapter, or application environment.
const root=fileURLToPath(new URL('../',import.meta.url));
const fixtures=join(root,'tests/fixtures');
const outputs=new Map<string,Buffer>();
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const specifications=[
  {id:'notice-png',name:'synthetic-notice.png',format:'PNG',mimeType:'image/png',title:'遠足のお知らせ（PNG）'},
  {id:'notice-jpeg',name:'synthetic-notice.jpg',format:'JPEG',mimeType:'image/jpeg',title:'遠足のお知らせ（JPEG）'},
  {id:'notice-pdf',name:'synthetic-notice.pdf',format:'PDF',mimeType:'application/pdf',title:'3ページのお知らせ（PDF）'},
] as const;
interface FixturePage {source_page_number:number;text:string;candidate?:Record<string,unknown>}
interface FixtureFile {name:string;sha256:string;pages:FixturePage[]}
interface PageMetadata {pageNumber:number;imageFile:string;imageSha256:string;width:number;height:number;evidenceText:string;candidates:SampleCandidate[]}
interface SampleMetadata {id:string;title:string;format:'PNG'|'JPEG'|'PDF';mimeType:AllowedMime;sourceFilename:string;sourceSha256:string;pages:PageMetadata[]}
const manifestBytes=await readFile(join(fixtures,'fixture-manifest.json'));
const manifest=JSON.parse(manifestBytes.toString('utf8')) as {files:FixtureFile[]};
outputs.set('apps/mobile/assets/samples/fixture-manifest.json',manifestBytes);
const samples:SampleMetadata[]=[];

for(const spec of specifications){
  const fixture=manifest.files.find(file=>file.name===spec.name);
  if(!fixture)throw new Error(`MOBILE_FIXTURE_MISSING:${spec.name}`);
  const bytes=await readFile(join(fixtures,spec.name));
  if(digest(bytes)!==fixture.sha256)throw new Error(`MOBILE_FIXTURE_HASH_MISMATCH:${spec.name}`);
  const bundledName=spec.format==='JPEG'?'synthetic-notice-jpeg.jpg':spec.name;
  const pageCount=spec.format==='PDF'?3:1;
  if(fixture.pages.length!==pageCount||fixture.pages.some((page,index)=>page.source_page_number!==index+1))throw new Error('MOBILE_FIXTURE_PAGE_ORDER');
  outputs.set(`apps/mobile/assets/samples/${bundledName}`,bytes);
  const fileKey='00000000-0000-4000-8000-000000000001';
  const normalized=spec.format==='PDF'?await normalizeImport(
    [{file_key:fileKey,bytes,declared_mime:spec.mimeType,declared_bytes:bytes.length}],
    fixture.pages.map(page=>({file_key:fileKey,source_page_number:page.source_page_number,rotation:0 as const})),
  ):null;
  if(normalized&&normalized.source_page_counts[fileKey]!==pageCount)throw new Error('MOBILE_PDF_PAGE_COUNT');
  const pages:PageMetadata[]=[];
  for(const page of fixture.pages){
    const rendered=normalized?.pages.find(result=>result.source_page_number===page.source_page_number);
    if(normalized&&!rendered)throw new Error('MOBILE_PDF_PAGE_MISSING');
    const imageFile=rendered?`synthetic-notice-page-${page.source_page_number}.png`:bundledName;
    const imageBytes=rendered?.bytes??bytes;
    if(rendered)outputs.set(`apps/mobile/assets/samples/${imageFile}`,imageBytes);
    const image=await sharp(imageBytes).metadata();
    if(!image.width||!image.height)throw new Error('MOBILE_IMAGE_DIMENSIONS');
    const candidates:SampleCandidate[]=[];
    if(page.candidate){
      const original=page.candidate;
      const excerpt=original.type==='payment'?'Pay 500 JPY by 2027-04-15.':'遠足の参加票を4月13日までに提出';
      if(!page.text.includes(excerpt))throw new Error('MOBILE_EVIDENCE_MISMATCH');
      const evidence=[{page_number:page.source_page_number,field:'due_date',excerpt,block_keys:[`fixture-page-${page.source_page_number}`]}];
      const inferred=(original.inference_flags as string[]).includes('year_inferred');
      if(inferred){
        if(!page.text.includes('2027年4月5日'))throw new Error('MOBILE_YEAR_EVIDENCE_MISSING');
        evidence.push({page_number:page.source_page_number,field:'due_date',excerpt:'2027年4月5日',block_keys:[`fixture-page-${page.source_page_number}`]});
      }
      candidates.push({...original,id:`${spec.id}-p${page.source_page_number}-c${String(original.candidate_index)}`,evidence,
        issues:inferred?[{code:'YEAR_INFERRED',field:'due_date',severity:'warning',message:'締切の年は発行日の2027年から補っています。原文と年を確認してください。'}]:[],
        evidence_verified:true});
    }
    pages.push({pageNumber:page.source_page_number,imageFile,imageSha256:digest(imageBytes),width:image.width,height:image.height,evidenceText:page.text,candidates});
  }
  samples.push({id:spec.id,title:spec.title,format:spec.format,mimeType:spec.mimeType,sourceFilename:bundledName,sourceSha256:fixture.sha256,pages});
}

// Text-free artwork uses the existing web palette and has no font dependency.
const mark='<rect x="280" y="236" width="464" height="552" rx="80" fill="#20594c"/><rect x="344" y="312" width="336" height="400" rx="30" fill="#ffffff"/><path d="M400 400h216M400 466h144" fill="none" stroke="#20594c" stroke-width="28" stroke-linecap="round"/><circle cx="568" cy="594" r="72" fill="#d9b76b"/><path d="m531 594 25 25 48-54" fill="none" stroke="#20594c" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>';
const iconSvg=`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#f6f7f3"/>${mark}</svg>\n`;
const transparentSvg=`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${mark}</svg>`;
outputs.set('apps/mobile/assets/icon.svg',Buffer.from(iconSvg));
outputs.set('apps/mobile/assets/icon.png',await sharp(Buffer.from(iconSvg)).removeAlpha().png().toBuffer());
outputs.set('apps/mobile/assets/adaptive-icon.png',await sharp(Buffer.from(transparentSvg)).png().toBuffer());
outputs.set('apps/mobile/assets/splash-icon.png',await sharp(Buffer.from(transparentSvg)).png().toBuffer());
outputs.set('apps/mobile/assets/favicon.png',await sharp(Buffer.from(iconSvg)).resize(64,64).removeAlpha().png().toBuffer());
const catalogue={schemaVersion:1,notice:'合成サンプル専用・クラウド未接続。候補は同梱fixtureから作成した確認用データであり、実OCR/AIの結果ではありません。',sourceManifestSha256:digest(manifestBytes),samples};
outputs.set('apps/mobile/assets/samples/catalogue.json',Buffer.from(JSON.stringify(catalogue,null,2)+'\n'));

const sampleEntries=samples.map(sample=>`  {...metadata('${sample.id}'),originalAsset:require('../assets/samples/${sample.sourceFilename}'),pages:[\n${sample.pages.map(page=>`    {...pageMetadata('${sample.id}',${page.pageNumber}),imageAsset:require('../assets/samples/${page.imageFile}')},`).join('\n')}\n  ]},`).join('\n');
outputs.set('apps/mobile/src/samples.ts',Buffer.from(`/* eslint-disable @typescript-eslint/no-require-imports -- Metro bundles assets through literal require paths. */\n// Generated by scripts/generate-mobile-assets.ts. All assets are bundled at build time.\nimport catalogue from '../assets/samples/catalogue.json';\nimport type {SampleCandidate} from './demo/types';\nexport type {SampleCandidate} from './demo/types';\n\nexport interface MobileSamplePage {pageNumber:number;imageAsset:number;imageFile:string;imageSha256:string;width:number;height:number;evidenceText:string;candidates:SampleCandidate[]}\nexport interface MobileSample {id:string;title:string;format:'PNG'|'JPEG'|'PDF';mimeType:'image/png'|'image/jpeg'|'application/pdf';sourceFilename:string;sourceSha256:string;originalAsset:number;pages:MobileSamplePage[]}\ntype SampleMetadata=Omit<MobileSample,'originalAsset'|'pages'>&{pages:Omit<MobileSamplePage,'imageAsset'>[]};\nconst source=catalogue.samples as SampleMetadata[];\nfunction metadata(id:string):SampleMetadata {const sample=source.find(entry=>entry.id===id);if(!sample)throw new Error('SAMPLE_NOT_FOUND');return sample;}\nfunction pageMetadata(id:string,page:number):Omit<MobileSamplePage,'imageAsset'> {const entry=metadata(id).pages.find(value=>value.pageNumber===page);if(!entry)throw new Error('SAMPLE_PAGE_NOT_FOUND');return entry;}\nexport const sampleNotice=catalogue.notice;\nexport const mobileSamples:MobileSample[]=[\n${sampleEntries}\n];\nexport function getMobileSample(id:string):MobileSample|undefined{return mobileSamples.find(sample=>sample.id===id);}\n`));

const check=process.argv.includes('--check');
for(const [relative,bytes] of outputs){
  const target=join(root,relative);
  if(check){
    const current=await readFile(target).catch(()=>null);
    if(!current?.equals(bytes))throw new Error(`MOBILE_ASSET_OUTDATED:${relative}`);
  }else{
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,bytes);
  }
}
console.log(`${check?'Verified':'Generated'} ${outputs.size} mobile asset files; original fixture bytes unchanged; PDF pages 1/2/3 included.`);
