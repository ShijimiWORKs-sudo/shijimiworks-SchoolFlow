import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';

// Read-only verification of Expo export artifacts, not an installed-device test.
// Usage: node --import tsx scripts/check-mobile-bundles.ts [export-parent-directory]
export function mobileBundleRequirements(mode:unknown){
  if(mode==='demo')return{applicationSources:['App.tsx','src/demo/index.ts'],metroSyntheticSamples:true,nativeAssetsRequirePackageInspection:false};
  if(mode==='parent-local')return{
    applicationSources:['App.tsx','src/parent-ui/ParentApp.tsx','src/parent/index.ts','modules/schoolflow-device/index.ts','modules/schoolflow-calendar/index.ts'],
    metroSyntheticSamples:false,nativeAssetsRequirePackageInspection:true,
  };
  throw new Error('Only the disconnected demo and parent-local bundle modes are supported');
}

export async function checkMobileBundles(exportDirectory='.local/mobile-export'){
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const mobile=path.join(root,'apps/mobile');
const requireMobile=createRequire(path.join(mobile,'package.json'));
const requireWeb=createRequire(path.join(root,'apps/web/package.json'));
const exportParent=path.resolve(root,exportDirectory);
const config=(await import(pathToFileURL(path.join(mobile,'app.config.ts')).href)).default;
const mode=config.extra?.schoolflowMode;
const requirements=mobileBundleRequirements(mode);
type Json=Record<string,any>;
function ensure(condition:unknown,message:string):asserts condition {if(!condition)throw new Error(message);}
const json=async(file:string):Promise<Json>=>JSON.parse(await fs.readFile(file,'utf8'));
const slash=(value:string)=>value.replaceAll('\\','/');
const digest=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
const inside=(parent:string,child:string)=>{const relative=path.relative(parent,child);return relative!==''&&!relative.startsWith(`..${path.sep}`)&&relative!=='..'&&!path.isAbsolute(relative);};
async function nonempty(file:string){const stat=await fs.stat(file);ensure(stat.isFile()&&stat.size>0,`Missing or empty artifact: ${file}`);return stat;}
async function exportedFile(directory:string,relative:unknown){
  ensure(typeof relative==='string'&&relative.length>0&&!/^[a-z][a-z\d+.-]*:/i.test(relative)&&!relative.startsWith('/')&&!relative.startsWith('\\'),`Export references a non-local path: ${String(relative)}`);
  const file=path.resolve(directory,slash(relative));
  ensure(inside(directory,file),`Export reference escapes its directory: ${relative}`);
  await nonempty(file);
  ensure(inside(await fs.realpath(directory),await fs.realpath(file)),`Export reference escapes through a link: ${relative}`);
  return file;
}
async function walk(directory:string):Promise<string[]>{
  const entries=await fs.readdir(directory,{withFileTypes:true}),files:string[]=[];
  for(const entry of entries){
    ensure(!entry.isSymbolicLink(),`Unexpected export symlink: ${entry.name}`);
    const file=path.join(directory,entry.name);
    if(entry.isDirectory())files.push(...await walk(file));else if(entry.isFile())files.push(file);
  }
  return files;
}
const metro=requireMobile('./metro.config.cjs');
const serverRoot=path.resolve(metro.server?.unstable_serverRoot??metro.projectRoot??mobile);
// SDK 58 getExportSourceUrl emits /<server-root-relative-path>. Relative paths,
// sourceRoot, Windows absolute paths and file: URLs are accepted as well.
function sourceFile(source:string,sourceRoot?:string):string {
  if(source.startsWith('file:'))return fileURLToPath(source);
  if(/^[A-Za-z]:[\\/]/.test(source))return path.resolve(source);
  ensure(!/^[a-z][a-z\d+.-]*:/i.test(source),`Non-local source map source: ${source}`);
  if(sourceRoot){
    const base=sourceRoot.startsWith('file:')?fileURLToPath(sourceRoot):path.resolve(serverRoot,sourceRoot);
    return path.resolve(base,source.replace(/^\//,''));
  }
  return path.resolve(serverRoot,source.replace(/^\//,''));
}
type MappedSource={source:string;content:string|null;sourceRoot?:string};
function sources(map:Json,inheritedRoot?:string):MappedSource[]{
  ensure(map.version===3,'Only Source Map v3 is supported');
  const sourceRoot=map.sourceRoot??inheritedRoot;
  if(map.sections){
    ensure(Array.isArray(map.sections),'Invalid indexed source map');
    return map.sections.flatMap((section:Json)=>{ensure(section.map&&!section.url,'External source map sections are not offline');return sources(section.map,sourceRoot);});
  }
  ensure(Array.isArray(map.sources)&&Array.isArray(map.sourcesContent)&&map.sources.length===map.sourcesContent.length,'Source map must include every source content');
  ensure(typeof map.mappings==='string'&&map.mappings.length>0,'Source map mappings are missing');
  return map.sources.map((source:unknown,index:number)=>{ensure(typeof source==='string','Invalid source name');return{source,content:map.sourcesContent[index],sourceRoot};});
}
const reactPackageFile=requireMobile.resolve('react/package.json');
const reactRoot=await fs.realpath(path.dirname(reactPackageFile));
const react=await json(reactPackageFile);
const reactNativeFile=requireMobile.resolve('react-native/package.json');
const reactNative=await json(reactNativeFile);
const expoFile=requireMobile.resolve('expo/package.json');
const expo=await json(expoFile);
const expected=await json(path.join(path.dirname(expoFile),'bundledNativeModules.json'));
const webReact=await json(requireWeb.resolve('react/package.json'));
ensure(react.version==='19.3.0'&&expected.react===react.version,`Native React ${react.version} differs from SDK expected ${expected.react}`);
ensure(reactNative.version===expected['react-native'],`React Native ${reactNative.version} differs from SDK expected ${expected['react-native']}`);
ensure(webReact.version==='19.3.1','Existing Web React must remain 19.3.1');
const rendererFile=path.join(path.dirname(reactNativeFile),'Libraries/Renderer/implementations/ReactFabric-prod.js');
const rendererText=await fs.readFile(rendererFile,'utf8');
const rendererVersion=rendererText.match(/reconcilerVersion:\s*["']([^"']+)["']/)?.[1];
ensure(rendererVersion===react.version,`Native renderer ${rendererVersion} differs from React ${react.version}`);
const compilerPackage=requireMobile.resolve('hermes-compiler/package.json');
const compilerPlatform=({win32:'win64-bin/hermesc.exe',linux:'linux64-bin/hermesc',darwin:'osx-bin/hermesc'} as Record<string,string>)[process.platform];
ensure(compilerPlatform,'Unsupported host for Hermes compiler version inspection');
const compilerOutput=execFileSync(path.join(path.dirname(compilerPackage),'hermesc',compilerPlatform),['-version'],{encoding:'utf8',windowsHide:true,timeout:10000});
const expectedBytecodeVersion=Number(compilerOutput.match(/HBC bytecode version:\s*(\d+)/)?.[1]);
ensure(Number.isSafeInteger(expectedBytecodeVersion)&&expectedBytecodeVersion>0,'Cannot inspect installed Hermes bytecode version');
const requiredSamples=new Map<string,string>();
if(requirements.metroSyntheticSamples){
  const catalogue=await json(path.join(mobile,'assets/samples/catalogue.json'));
  for(const sample of catalogue.samples){
    requiredSamples.set(sample.sourceFilename,sample.sourceSha256);
    for(const page of sample.pages)requiredSamples.set(page.imageFile,page.imageSha256);
  }
}

async function checkPlatform(platform:'android'|'ios'){
  const directory=path.join(exportParent,platform);
  const metadata=await json(await exportedFile(directory,'metadata.json'));
  ensure(metadata.version===0&&metadata.bundler==='metro','Unexpected Expo metadata format');
  const entry=metadata.fileMetadata?.[platform];
  ensure(entry&&Array.isArray(entry.assets),`No ${platform} metadata`);
  const entryFile=await exportedFile(directory,entry.bundle);
  const assetmap=await json(await exportedFile(directory,'assetmap.json'));
  const metadataAssets=new Map<string,string>();
  const sampleHashes=new Set<string>();
  for(const asset of entry.assets){
    ensure(typeof asset.ext==='string','Asset extension is missing');
    const file=await exportedFile(directory,asset.path);
    metadataAssets.set(slash(asset.path),file);
    sampleHashes.add(digest(await fs.readFile(file)));
  }
  for(const asset of Object.values(assetmap) as Json[]){
    ensure(Array.isArray(asset.fileHashes)&&Array.isArray(asset.files)&&asset.fileHashes.length===asset.files.length,'Asset map has incomplete file hashes');
    for(let index=0;index<asset.fileHashes.length;index++){
      const hash=asset.fileHashes[index];
      ensure(typeof hash==='string'&&/^[a-f\d]+$/i.test(hash),'Invalid exported asset hash');
      const key=`assets/${hash}`,file=metadataAssets.get(key);
      ensure(file,`Asset map reference is absent from metadata: ${key}`);
      const original=await fs.readFile(asset.files[index]);
      ensure(digest(original)===digest(await fs.readFile(file)),`Exported asset differs from source: ${key}`);
    }
  }
  for(const [filename,hash] of requiredSamples){
    ensure(digest(await fs.readFile(path.join(mobile,'assets/samples',filename)))===hash,`Sample catalogue hash differs: ${filename}`);
    ensure(sampleHashes.has(hash),`Offline sample is missing from ${platform} metadata assets: ${filename}`);
  }
  const files=await walk(directory);
  const bundles=files.filter(file=>/\.(js|hbc)$/.test(file));
  ensure(bundles.includes(entryFile),'Metadata entry bundle is missing');
  ensure(files.filter(file=>file.endsWith('.map')).every(file=>bundles.includes(file.slice(0,-4))),'Source map has no corresponding JS/Hermes bundle');
  const reactFiles=new Set<string>(),applicationFiles=new Set<string>();
  const bytecodeVersions=new Set<number>();
  let mappedSources=0,foundRenderer=false,foundReactProduction=false;
  for(const bundle of bundles){
    const data=await fs.readFile(bundle);
    ensure(data.length>12,`Empty bundle: ${bundle}`);
    const hermes=data.subarray(0,8).toString('hex')==='c61fbc03c103191f';
    ensure(hermes===bundle.endsWith('.hbc'),`Hermes bytecode header/extension mismatch: ${bundle}`);
    if(hermes){const version=data.readUInt32LE(8);ensure(version===expectedBytecodeVersion,`Hermes bytecode ${version} differs from installed compiler ${expectedBytecodeVersion}`);bytecodeVersions.add(version);}
    const mapFile=await exportedFile(directory,path.relative(directory,`${bundle}.map`));
    const map=await json(mapFile);
    if(hermes)ensure(map.x_hermes_function_offsets&&typeof map.x_hermes_function_offsets==='object'&&Object.values(map.x_hermes_function_offsets).some(Array.isArray),'Hermes export requires its composed bytecode source map');
    for(const mapped of sources(map)){
      mappedSources++;
      const name=slash(mapped.source);
      ensure(!/(^|\/)node_modules\/react-dom\//.test(name),`Web React DOM entered ${platform}: ${name}`);
      const isReact=/(^|\/)node_modules\/react\//.test(name);
      const isRenderer=/\/react-native\/Libraries\/Renderer\/implementations\/ReactFabric-prod\.js$/.test(name);
      const isApplication=/(^|\/)apps\/mobile\/.*\.[jt]sx?$|(^|\/)packages\/domain\/.*\.ts$/.test(name);
      if(!isReact&&!isRenderer&&!isApplication)continue;
      ensure(typeof mapped.content==='string'&&mapped.content.length>0,`Source content missing: ${name}`);
      const resolved=await fs.realpath(sourceFile(mapped.source,mapped.sourceRoot));
      ensure(digest(mapped.content)===digest(await fs.readFile(resolved)),`Export is stale or source path/content differs: ${name}`);
      if(isReact){
        ensure(inside(reactRoot,resolved),`Unexpected React copy in ${platform}: ${name}`);
        reactFiles.add(resolved);
        if(name.endsWith('/cjs/react.production.js')){
          ensure(mapped.content.match(/exports\.version\s*=\s*["']([^"']+)["']/)?.[1]===react.version,`Bundled React version mismatch: ${name}`);
          foundReactProduction=true;
        }
      }
      if(isRenderer){
        ensure(mapped.content.match(/reconcilerVersion:\s*["']([^"']+)["']/)?.[1]===react.version,'Bundled renderer version differs');
        foundRenderer=true;
      }
      if(isApplication)applicationFiles.add(resolved);
    }
  }
  ensure(foundReactProduction&&foundRenderer&&reactFiles.size>=2,'Native React implementation or renderer is missing from source maps');
  for(const source of requirements.applicationSources)ensure(applicationFiles.has(await fs.realpath(path.join(mobile,source))),`Required ${mode} application source is missing from bundle: ${source}`);
  ensure(bytecodeVersions.size===1,'Expected one consistent Hermes bytecode version per native export');
  console.log(JSON.stringify({platform,mode,status:'PASS',expo:expo.version,reactNative:reactNative.version,react:react.version,renderer:rendererVersion,webReact:webReact.version,reactCopies:1,reactSourceFiles:reactFiles.size,bundles:bundles.length,hermesBytecodeVersions:[...bytecodeVersions],sourceMaps:bundles.length,mappedSources,currentApplicationSources:applicationFiles.size,metadataAssets:metadataAssets.size,offlineSampleFiles:requiredSamples.size,nativeAssets:requirements.nativeAssetsRequirePackageInspection?'Not present in Metro metadata; validate bundled OCR model and native synthetic assets in APK/IPA separately':'not applicable',deviceExecution:'not tested'},null,2));
}
for(const platform of ['android','ios'] as const){
  try{await checkPlatform(platform);}catch(error){process.exitCode=1;console.error(JSON.stringify({platform,status:'FAIL',error:error instanceof Error?error.message:String(error)}));}
}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await checkMobileBundles(process.argv[2]);
