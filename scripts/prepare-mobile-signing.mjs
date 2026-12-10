import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import forge from 'node-forge';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const directory=path.join(root,'.local','mobile-signing');
const credentialsPath=path.join(directory,'credentials.json');
const repo='ShijimiWORKs-sudo/shijimiworks-SchoolFlow';
const names=['SCHOOLFLOW_ANDROID_KEYSTORE','SCHOOLFLOW_ANDROID_PASSWORD','SCHOOLFLOW_ANDROID_ALIAS'];
const secretNames=JSON.parse(execFileSync('gh',['secret','list','--repo',repo,'--json','name'],{encoding:'utf8',windowsHide:true})).map(row=>row.name);
if(!fs.existsSync(credentialsPath)&&names.some(name=>secretNames.includes(name)))throw new Error('Existing signing secrets require their original local backup; refusing to replace them.');
fs.mkdirSync(directory,{recursive:true});
if(!fs.existsSync(credentialsPath)){
  const keys=forge.pki.rsa.generateKeyPair({bits:3072,e:0x10001});
  const certificate=forge.pki.createCertificate();certificate.publicKey=keys.publicKey;
  certificate.serialNumber='01'+randomBytes(15).toString('hex');
  certificate.validity.notBefore=new Date();certificate.validity.notAfter=new Date();certificate.validity.notAfter.setUTCFullYear(certificate.validity.notAfter.getUTCFullYear()+30);
  const subject=[{name:'commonName',value:'SchoolFlow Mobile Preview'},{name:'organizationName',value:'ShijimiWORKs'},{name:'countryName',value:'JP'}];
  certificate.setSubject(subject);certificate.setIssuer(subject);
  certificate.setExtensions([{name:'basicConstraints',cA:false},{name:'keyUsage',digitalSignature:true}]);
  certificate.sign(keys.privateKey,forge.md.sha256.create());
  const password=randomBytes(36).toString('base64url'),alias='schoolflow-preview';
  const archive=forge.pkcs12.toPkcs12Asn1(keys.privateKey,[certificate],password,{algorithm:'aes256',count:100_000,saltSize:32,friendlyName:alias});
  fs.writeFileSync(path.join(directory,'schoolflow-preview.p12'),Buffer.from(forge.asn1.toDer(archive).getBytes(),'binary'),{mode:0o600});
  const certificateBytes=Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes(),'binary');
  fs.writeFileSync(credentialsPath,JSON.stringify({alias,password,keystore:'schoolflow-preview.p12',certificateSha256:createHash('sha256').update(certificateBytes).digest('hex'),expiresAt:certificate.validity.notAfter.toISOString()},null,2),{mode:0o600});
}
const credentials=JSON.parse(fs.readFileSync(credentialsPath,'utf8'));
const values=[fs.readFileSync(path.join(directory,credentials.keystore)).toString('base64'),credentials.password,credentials.alias];
for(let index=0;index<names.length;index++)execFileSync('gh',['secret','set',names[index],'--repo',repo],{input:values[index],stdio:['pipe','ignore','pipe'],windowsHide:true});
console.log(JSON.stringify({stored:'GitHub Actions secrets; local backup excluded from Git',certificateSha256:credentials.certificateSha256,expiresAt:credentials.expiresAt}));
