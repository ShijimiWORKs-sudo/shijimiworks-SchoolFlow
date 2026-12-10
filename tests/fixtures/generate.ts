import sharp from 'sharp';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const directory = fileURLToPath(new URL('.', import.meta.url));
await mkdir(directory, { recursive: true });
const svg = Buffer.from(`<svg width="900" height="1200" xmlns="http://www.w3.org/2000/svg"><rect width="900" height="1200" fill="white"/><rect x="60" y="60" width="780" height="10" fill="#19756b"/><text x="60" y="145" font-family="sans-serif" font-size="36">SchoolFlow 合成資料</text><text x="60" y="220" font-family="sans-serif" font-size="27">架空小学校 / 2027年4月5日</text><text x="60" y="320" font-family="sans-serif" font-size="30">遠足の参加票を4月13日までに提出</text><text x="60" y="415" font-family="sans-serif" font-size="24">これは動作確認用の合成資料です。</text><text x="60" y="460" font-family="sans-serif" font-size="24">実在する児童・学校の情報を含みません。</text><text x="60" y="1100" font-family="sans-serif" font-size="20" fill="#687c79">FIXTURE ONLY / No actual school or child data</text></svg>`);
const png = await sharp(svg).png().toBuffer();
const jpg = await sharp(png).jpeg({ quality: 90 }).toBuffer();
const pdf = await PDFDocument.create();
pdf.setTitle('SchoolFlow synthetic fixture'); pdf.setProducer('SchoolFlow synthetic fixture generator');
pdf.setCreationDate(new Date('2026-12-10T00:00:00Z')); pdf.setModificationDate(new Date('2026-12-10T00:00:00Z'));
const font = await pdf.embedFont(StandardFonts.Helvetica);
const image = await pdf.embedPng(png);
const first = pdf.addPage([450,600]); first.drawImage(image,{x:0,y:0,width:450,height:600});
const second = pdf.addPage([450,600]);
second.drawText('SYNTHETIC PAGE 2 - SchoolFlow', { x:35,y:530,size:20,font,color:rgb(0.1,0.4,0.35) });
second.drawText('Pay 500 JPY by 2027-04-15.', { x:35,y:450,size:17,font });
second.drawText('Fictional data only. No actual school.', { x:35,y:400,size:14,font });
const third = pdf.addPage([450,600]);
third.drawText('SYNTHETIC PAGE 3 - No action items', { x:35,y:530,size:18,font });
third.drawText('UNSELECTED PAGE MUST NOT LEAVE WORKER', { x:20,y:440,size:13,font });
const pdfBytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
const baseline = {
  candidate_index:1,type:'task',title:'遠足の参加票を提出',description:'合成資料の動作確認です。',audience_text:'家庭',date_mode:'date',due_date:'2027-04-13',due_time:null,start_date:null,end_date:null,start_at:null,end_at:null,timezone:'Asia/Tokyo',required_on:null,prepare_on:null,date_expression:'4月13日まで',condition_text:'',amount_jpy:null,amount_basis:'not_applicable',payment_method_note:'',checklist_labels:[],evidence:[],inference_flags:['year_inferred'],
};
const pages = [
  { source_page_number:1, text:'架空小学校 2027年4月5日。遠足の参加票を4月13日までに提出。', candidate:baseline },
  { source_page_number:2, text:'Pay 500 JPY by 2027-04-15.', candidate:{ ...baseline, type:'payment',title:'合成教材費を支払う',due_date:'2027-04-15',date_expression:'2027-04-15',amount_jpy:500,amount_basis:'household_total',inference_flags:[] } },
  { source_page_number:3, text:'SYNTHETIC PAGE 3 - No action items. UNSELECTED PAGE MUST NOT LEAVE WORKER.' },
];
const files = [{name:'synthetic-notice.png',bytes:png,pages:pages.slice(0,1)},{name:'synthetic-notice.jpg',bytes:jpg,pages:pages.slice(0,1)},{name:'synthetic-notice.pdf',bytes:pdfBytes,pages}];
for (const file of files) await writeFile(join(directory,file.name),file.bytes);
await writeFile(join(directory,'fixture-manifest.json'),JSON.stringify({ notice:'全件合成。SHA-256一致の同梱fixtureだけをlocal adapterが処理。実OCR・AI精度評価ではない。',files:files.map(f=>({name:f.name,sha256:createHash('sha256').update(f.bytes).digest('hex'),pages:f.pages})) },null,2)+'\n');
console.log('Generated three synthetic fixture files and SHA-256 allowlist.');
