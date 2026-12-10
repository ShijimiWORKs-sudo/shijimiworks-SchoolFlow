import fs from 'node:fs';
import {builtinModules} from 'node:module';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
import ignore from 'ignore';
import {parse} from 'dotenv';

export interface BoundaryIssue {code:string;file:string;detail:string}
export interface CodeInspection {issues:BoundaryIssue[];files:string[];assets:string[];externalModules:string[]}
const normalized=(value:string)=>value.replaceAll('\\','/');
const codeExtensions=['.ts','.tsx','.js','.jsx','.mjs','.cjs'];
const assetExtensions=new Set(['.json','.png','.jpg','.jpeg','.pdf','.svg']);
const allowedModules=new Set(['react','react-native','expo','expo-status-bar','react-native-safe-area-context','expo-sqlite/kv-store','expo-asset','expo-file-system','expo-file-system/legacy','expo-sharing','expo-crypto']);
const serverModules=new Set([...builtinModules,...builtinModules.map(name=>'node:'+name),'pg','sharp','dotenv','openai','google-auth-library','@supabase/supabase-js']);
const forbiddenIdentifiers=new Set(['fetch','XMLHttpRequest','WebSocket','EventSource','eval','Function','NativeModules','TurboModuleRegistry','requireNativeComponent']);
const forbiddenMethods=new Set(['fromURI','getInitialURL','openURL','getDocumentAsync','launchCameraAsync','launchImageLibraryAsync','requestCameraPermissionsAsync','requestMediaLibraryPermissionsAsync','pickFileAsync','pickDirectoryAsync','downloadFileAsync','uploadAsync','createUploadTask','createDownloadResumable']);
function walkFiles(directory:string):string[]{
  if(!fs.existsSync(directory))return[];
  return fs.readdirSync(directory,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?walkFiles(path.join(directory,entry.name)):entry.isFile()?[path.join(directory,entry.name)]:[]);
}
function resolveLocal(root:string,from:string,specifier:string):string|undefined{
  let base:string;
  if(specifier.startsWith('.'))base=path.resolve(path.dirname(from),specifier);
  else if(specifier.startsWith('@schoolflow/domain/'))base=path.join(root,'packages/domain',specifier.slice('@schoolflow/domain/'.length));
  else return;
  const choices=[base,...codeExtensions.map(extension=>base+extension),...codeExtensions.map(extension=>path.join(base,'index'+extension))];
  if(/\.[cm]?js$/.test(base))choices.push(base.replace(/\.[cm]?js$/,'.ts'),base.replace(/\.[cm]?js$/,'.tsx'));
  return choices.find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
}
/** Inspect our source graph only. SDK internals and generated bundles are not application calls. */
export function inspectMobileCode(root:string):CodeInspection{
  const issues:BoundaryIssue[]=[],seen=new Set<string>(),assets=new Set<string>(),externals=new Set<string>();
  const entries=['apps/mobile/index.ts','apps/mobile/App.tsx'].map(file=>path.join(root,file));
  entries.push(...walkFiles(path.join(root,'apps/mobile/src')).filter(file=>codeExtensions.includes(path.extname(file))));
  const report=(file:string,code:string,detail:string)=>issues.push({code,file:normalized(path.relative(root,file)),detail});
  function inspect(filename:string){
    filename=path.resolve(filename);if(seen.has(filename))return;seen.add(filename);
    if(!fs.existsSync(filename)){report(filename,'SOURCE_MISSING','Required application source is absent.');return;}
    const relative=normalized(path.relative(root,filename));
    if(relative.startsWith('../')||!(relative.startsWith('apps/mobile/')||/^packages\/domain\/(actions|calendar|errors)\.ts$/.test(relative))){report(filename,'SERVER_BOUNDARY','Only mobile sources and explicitly reviewed pure domain modules are allowed.');return;}
    const source=ts.createSourceFile(filename,fs.readFileSync(filename,'utf8'),ts.ScriptTarget.Latest,true,filename.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
    const bundledAssets=new Set<string>();
    const assetFactories=new Set<string>();
    for(const statement of source.statements)if(ts.isImportDeclaration(statement)&&ts.isStringLiteral(statement.moduleSpecifier)&&statement.moduleSpecifier.text==='expo-asset'&&statement.importClause?.namedBindings&&ts.isNamedImports(statement.importClause.namedBindings))for(const entry of statement.importClause.namedBindings.elements)if((entry.propertyName?.text??entry.name.text)==='Asset')assetFactories.add(entry.name.text);
    function collect(node:ts.Node){
      if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer&&ts.isCallExpression(node.initializer)&&ts.isPropertyAccessExpression(node.initializer.expression)&&node.initializer.expression.name.text==='fromModule'&&ts.isIdentifier(node.initializer.expression.expression)&&assetFactories.has(node.initializer.expression.expression.text))bundledAssets.add(node.name.text);
      ts.forEachChild(node,collect);
    }
    collect(source);
    function dependency(specifier:string){
      if(specifier.startsWith('.')||specifier.startsWith('@schoolflow/domain/')){
        const target=resolveLocal(root,filename,specifier);
        if(!target){report(filename,'IMPORT_UNRESOLVED',specifier);return;}
        if(assetExtensions.has(path.extname(target))){
          if(!normalized(path.relative(root,target)).startsWith('apps/mobile/assets/'))report(filename,'ASSET_BOUNDARY','Assets must be bundled under apps/mobile/assets.');
          assets.add(normalized(path.relative(root,target)));return;
        }
        inspect(target);return;
      }
      externals.add(specifier);
      if(serverModules.has(specifier)||specifier.startsWith('node:'))report(filename,'SERVER_IMPORT',specifier);
      else if(!allowedModules.has(specifier))report(filename,'UNREVIEWED_MODULE',specifier);
    }
    function visit(node:ts.Node){
      if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))dependency(node.moduleSpecifier.text);
      if(ts.isImportEqualsDeclaration(node))report(filename,'DYNAMIC_IMPORT','Import-equals cannot bypass the static graph.');
      if(ts.isIdentifier(node)&&forbiddenIdentifiers.has(node.text))report(filename,'NETWORK_OR_DYNAMIC_CODE',node.text);
      if(ts.isStringLiteralLike(node)||ts.isTemplateHead(node)||ts.isTemplateMiddle(node)||ts.isTemplateTail(node)){
        if(/^(?:https?|wss?):\/\//i.test(node.text)||/\b(?:127\.0\.0\.1|localhost)\b/.test(node.text))report(filename,'NETWORK_ADDRESS','Application source contains a network address.');
        if(node.text==='live')report(filename,'LIVE_SWITCH','The application must only expose demo mode.');
      }
      if(ts.isPropertyAccessExpression(node)){
        if(node.expression.getText(source)==='process'&&node.name.text==='env')report(filename,'RUNTIME_ENV','No server/environment configuration in the runtime graph.');
        if(forbiddenMethods.has(node.name.text))report(filename,'INPUT_OR_NETWORK_API',node.name.text);
        if(node.name.text==='downloadAsync'&&!(ts.isIdentifier(node.expression)&&bundledAssets.has(node.expression.text)))report(filename,'NETWORK_DOWNLOAD','Only a statically bundled Asset.fromModule instance may resolve its asset.');
      }
      if(ts.isElementAccessExpression(node)){
        if(ts.isStringLiteralLike(node.argumentExpression)){
          const member=node.argumentExpression.text;
          if(forbiddenIdentifiers.has(member))report(filename,'NETWORK_OR_DYNAMIC_CODE',member);
          if(forbiddenMethods.has(member)||member==='downloadAsync')report(filename,'INPUT_OR_NETWORK_API',member);
          if(node.expression.getText(source)==='process'&&member==='env')report(filename,'RUNTIME_ENV','No environment configuration in the runtime graph.');
        }else if(['globalThis','global','window','process'].includes(node.expression.getText(source)))report(filename,'DYNAMIC_GLOBAL','Computed global APIs cannot bypass the static boundary.');
      }
      if(ts.isCallExpression(node)){
        if(node.expression.kind===ts.SyntaxKind.ImportKeyword)report(filename,'DYNAMIC_IMPORT','Use static imports so the entire graph is reviewable.');
        if(ts.isIdentifier(node.expression)&&node.expression.text==='require'){
          if(node.arguments.length!==1||!ts.isStringLiteral(node.arguments[0]))report(filename,'DYNAMIC_REQUIRE','Bundled requires must use literal paths.');
          else dependency(node.arguments[0].text);
        }
        if(ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='addEventListener'&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0])&&['url','share','shareIntent'].includes(node.arguments[0].text))report(filename,'SHARE_RECEIVER','Incoming URLs or shares are outside the synthetic demo.');
      }
      ts.forEachChild(node,visit);
    }
    visit(source);
  }
  entries.forEach(inspect);
  return{issues,files:[...seen].map(file=>normalized(path.relative(root,file))).sort(),assets:[...assets].sort(),externalModules:[...externals].sort()};
}

const blockedPermissions=['INTERNET','ACCESS_NETWORK_STATE','CAMERA','RECORD_AUDIO','READ_EXTERNAL_STORAGE','WRITE_EXTERNAL_STORAGE','READ_MEDIA_IMAGES','READ_MEDIA_VIDEO'].map(permission=>'android.permission.'+permission);
export function inspectMobileConfiguration(config:any,eas:any):BoundaryIssue[]{
  const issues:BoundaryIssue[]=[];
  const fail=(code:string,detail:string,file='apps/mobile/app.config.ts')=>issues.push({code,file,detail});
  if(config.updates?.enabled!==false||config.updates?.checkAutomatically!=='NEVER'||config.updates?.fallbackToCacheTimeout!==0||config.updates?.url)fail('REMOTE_UPDATES','Updates must be disabled with no remote update URL.');
  if(config.extra?.schoolflowMode!=='demo'||config.extra?.cloudConnected!==false)fail('DEMO_MODE','The build must explicitly use a disconnected demo.');
  if(Object.keys(config.extra??{}).some(key=>!['schoolflowMode','cloudConnected','eas'].includes(key)))fail('UNREVIEWED_BUILD_EXTRA','Only demo flags and the registered EAS project ID may be embedded.');
  if(config.android?.allowBackup!==false)fail('DEVICE_BACKUP','Demo state must not be backed up into another device.');
  if(!Array.isArray(config.android?.permissions)||config.android.permissions.length)fail('ANDROID_PERMISSIONS','No requested Android runtime permissions.');
  for(const permission of blockedPermissions)if(!config.android?.blockedPermissions?.includes(permission))fail('ANDROID_PERMISSION_NOT_BLOCKED',permission);
  if(config.scheme||config.android?.intentFilters?.length||config.ios?.associatedDomains?.length||config.ios?.infoPlist?.CFBundleURLTypes?.length)fail('INCOMING_LINKS','The preview must not register incoming links or share handlers.');
  for(const key of Object.keys(config.ios?.infoPlist??{}))if(/(?:Camera|PhotoLibrary|Microphone)UsageDescription$/.test(key))fail('IOS_INPUT_PERMISSION',key);
  // The local plugin only configures Gradle's build-time signing from CI secrets;
  // it does not put credentials or network permissions into the application.
  for(const plugin of config.plugins??[]){const name=Array.isArray(plugin)?plugin[0]:plugin;if(!['expo-sqlite','expo-asset','expo-splash-screen','./plugins/with-preview-signing.cjs'].includes(name))fail('UNREVIEWED_PLUGIN',String(name));}
  const preview=eas.build?.preview;
  if(preview?.developmentClient!==false||preview?.distribution!=='internal'||preview?.android?.buildType!=='apk'||preview?.ios?.simulator!==false)fail('PREVIEW_PROFILE','Preview must produce standalone internal APK and real-device iOS builds.','apps/mobile/eas.json');
  for(const [name,profile] of Object.entries(eas.build??{}) as [string,any][]){
    if(profile.env?.SCHOOLFLOW_MODE!=='demo'||profile.env?.EXPO_NO_DOTENV!=='1'||profile.developmentClient!==false)fail('BUILD_MODE',name,'apps/mobile/eas.json');
    if(name==='testflight'&&(profile.distribution!=='store'||profile.ios?.simulator!==false))fail('TESTFLIGHT_PROFILE','TestFlight requires a separate store/device profile.','apps/mobile/eas.json');
  }
  return issues;
}

const excludedProbes=['.env','.env.production','apps/mobile/.env.local','.local/private/raw/original.pdf','.local/postgres/base/database','apps/mobile/.expo/settings.json','.git/config','node_modules/example/index.js','apps/mobile/node_modules/example/index.js','test-results/screenshot.png','dist/result.js','apps/mobile/dist/result.js','android/app/build/outputs/apk/release.apk','ios/build/app.ipa','apps/mobile/android/app/build/outputs/apk/release.apk','credentials.json','apps/mobile/credentials.json','signing/apple.p8','signing/ios.mobileprovision','signing/android.keystore','signing/android.jks','private-key.pem'];
// npm ci needs the existing workspace manifests; these are not runtime imports.
const workspaceManifests=['apps/web/package.json','services/api/package.json','services/worker/package.json','packages/contracts/package.json','packages/domain/package.json'];
const publicRootMetadata=['package.json','package-lock.json','tsconfig.json','.easignore','.gitignore','.gitattributes','.npmrc','eslint.config.mjs','playwright.config.ts','README.md','SECURITY.md','requirements-dev.txt'];
const allowedUpload=(file:string)=>file.startsWith('apps/mobile/')||/^packages\/domain\/(?:actions|calendar|errors)\.ts$/.test(file)||workspaceManifests.includes(file)||publicRootMetadata.includes(file);
/** Verify EAS's source ignore rules and the source actually remaining under those rules. */
export function inspectMobileUpload(root:string,requiredFiles:string[],secretValues:string[]=[]):{issues:BoundaryIssue[];files:string[]}{
  const issues:BoundaryIssue[]=[],files:string[]=[];
  const filename=path.join(root,'.easignore');
  if(!fs.existsSync(filename))return{issues:[{code:'EASIGNORE_MISSING',file:'.easignore',detail:'An explicit upload filter is required.'}],files};
  const filter=ignore().add(fs.readFileSync(filename,'utf8'));
  for(const probe of excludedProbes)if(!filter.ignores(probe))issues.push({code:'UPLOAD_EXCLUSION_MISSING',file:'.easignore',detail:probe});
  for(const required of requiredFiles)if(filter.ignores(required)||!fs.existsSync(path.join(root,required)))issues.push({code:'UPLOAD_REQUIRED_MISSING',file:required,detail:'A required source or bundled asset would be absent from the archive.'});
  function walk(directory:string){
    for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
      const target=path.join(directory,entry.name),relative=normalized(path.relative(root,target));
      if(filter.ignores(relative+(entry.isDirectory()?'/':'')))continue;
      if(entry.isSymbolicLink()){issues.push({code:'UPLOAD_SYMLINK',file:relative,detail:'Do not upload a symlink to unreviewed external content.'});continue;}
      if(entry.isDirectory())walk(target);
      else if(entry.isFile()){
        files.push(relative);
        if(!allowedUpload(relative))issues.push({code:'UPLOAD_UNREVIEWED_FILE',file:relative,detail:'Only mobile sources and reviewed pure shared code belong in the build archive.'});
        if(/(?:^|\/)\.env(?:\.|$)|\.(?:p8|p12|mobileprovision|keystore|jks|pem|key)$/i.test(relative))issues.push({code:'UPLOAD_SECRET_FILE',file:relative,detail:'Potential credentials must not enter the source archive.'});
        if(!/\.(?:png|jpe?g|pdf)$/i.test(relative)){
          const content=fs.readFileSync(target,'utf8');
          const npmCredential=relative==='.npmrc'&&/(?:_authToken|_password|_auth)\s*=\s*(?!\$\{)[^\s#]+/.test(content);
          if(npmCredential||/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content)||secretValues.some(secret=>secret.length>=16&&content.includes(secret)))issues.push({code:'UPLOAD_SECRET_CONTENT',file:relative,detail:'A credential pattern or local secret value occurs in uploaded source.'});
        }
      }
    }
  }
  walk(root);return{issues,files:files.sort()};
}

export async function checkMobileBoundary(root:string){
  const graph=inspectMobileCode(root);
  const config=(await import(pathToFileURL(path.join(root,'apps/mobile/app.config.ts')).href)).default;
  const eas=JSON.parse(fs.readFileSync(path.join(root,'apps/mobile/eas.json'),'utf8'));
  const environment=fs.existsSync(path.join(root,'.env'))?parse(fs.readFileSync(path.join(root,'.env'))):{};
  const secrets=Object.entries(environment).filter(([key,value])=>/SECRET|TOKEN|PASSWORD|API_KEY|DATABASE_URL|SERVICE_ROLE_KEY/.test(key)&&value.length>=16).map(([,value])=>value);
  const required=[...graph.files,...graph.assets,'package.json','package-lock.json','tsconfig.json','apps/mobile/package.json','apps/mobile/tsconfig.json','apps/mobile/app.config.ts','apps/mobile/eas.json','apps/mobile/metro.config.cjs','apps/mobile/assets/icon.png','apps/mobile/assets/adaptive-icon.png'];
  for(const plugin of config.plugins??[]){const name=Array.isArray(plugin)?plugin[0]:plugin;if(typeof name==='string'&&name.startsWith('./'))required.push(normalized(path.join('apps/mobile',name)));}
  const upload=inspectMobileUpload(root,required,secrets);
  return{issues:[...graph.issues,...inspectMobileConfiguration(config,eas),...upload.issues],sourceFiles:graph.files.length,bundledAssets:graph.assets.length,externalModules:graph.externalModules,uploadFiles:upload.files.length};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=fileURLToPath(new URL('../',import.meta.url));
  try{
    const result=await checkMobileBoundary(root);
    if(result.issues.length){console.error(JSON.stringify({status:'FAIL',issues:result.issues},null,2));process.exitCode=1;}
    else console.log(JSON.stringify({status:'PASS',...result,meaning:'Static application graph/configuration/source-archive checks only; not a native-build or real-device result.'},null,2));
  }catch{console.error('Mobile boundary check failed before completion; inspect local configuration without publishing secrets.');process.exitCode=1;}
}
