const {withAppBuildGradle}=require('expo/config-plugins');
module.exports=function withPreviewSigning(config){
  if(process.env.SCHOOLFLOW_SIGNING!=='github')return config;
  return withAppBuildGradle(config,config=>{
    if(config.modResults.language!=='groovy')throw new Error('Preview signing requires the Expo Groovy template.');
    const marker='// SCHOOLFLOW_INTERNAL_PREVIEW_SIGNING';
    if(!config.modResults.contents.includes(marker))config.modResults.contents+=`
${marker}
def previewStorePath = System.getenv("SF_ANDROID_KEYSTORE_PATH")
def previewStorePassword = System.getenv("SF_ANDROID_KEYSTORE_PASSWORD")
def previewAlias = System.getenv("SF_ANDROID_KEY_ALIAS")
if (!previewStorePath || !previewStorePassword || !previewAlias) {
    throw new GradleException("Internal preview signing credentials are missing")
}
android {
    signingConfigs {
        schoolflowPreview {
            storeFile file(previewStorePath)
            storeType "PKCS12"
            storePassword previewStorePassword
            keyAlias previewAlias
            keyPassword previewStorePassword
        }
    }
    buildTypes.release.signingConfig = signingConfigs.schoolflowPreview
}
`;
    return config;
  });
};
