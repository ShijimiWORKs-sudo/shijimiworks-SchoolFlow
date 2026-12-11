const {withAndroidManifest}=require('expo/config-plugins');
module.exports=function withParentPrivacy(config){
  return withAndroidManifest(config,mod=>{
    const manifest=mod.modResults.manifest;
    manifest.$['xmlns:tools']='http://schemas.android.com/tools';
    const app=manifest.application[0];
    Object.assign(app.$,{'android:allowBackup':'false','android:fullBackupContent':'@xml/schoolflow_backup_rules','android:dataExtractionRules':'@xml/schoolflow_data_extraction_rules','android:usesCleartextTraffic':'false'});
    return mod;
  });
};
