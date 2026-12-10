const {getDefaultConfig}=require('expo/metro-config');
const config=getDefaultConfig(__dirname);
if(!config.resolver.assetExts.includes('pdf'))config.resolver.assetExts.push('pdf');
// Next uses React 19.3.1; the SDK 58 native renderer requires 19.3.0.
// Resolve React consistently from this app, including hoisted Expo modules.
config.resolver.resolveRequest=(context,moduleName,platform)=>{
  if(moduleName==='react'||moduleName.startsWith('react/'))return {type:'sourceFile',filePath:require.resolve(moduleName,{paths:[__dirname]})};
  return context.resolveRequest(context,moduleName,platform);
};
module.exports=config;
