import type {ExpoConfig} from 'expo/config';

if(process.env.SCHOOLFLOW_MODE && process.env.SCHOOLFLOW_MODE!=='demo')throw new Error('This mobile preview only supports demo mode.');
const projectId=process.env.SCHOOLFLOW_EAS_PROJECT_ID;
if(projectId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId))throw new Error('Invalid registered EAS project ID.');
const config:ExpoConfig={
  name:'SchoolFlow',slug:'schoolflow-mobile-preview',version:'0.1.0',
  orientation:'default',userInterfaceStyle:'light',
  icon:'./assets/icon.png',
  ios:{bundleIdentifier:'jp.shijimiworks.schoolflow.preview',buildNumber:'2',supportsTablet:true,infoPlist:{ITSAppUsesNonExemptEncryption:false}},
  android:{package:'jp.shijimiworks.schoolflow.preview',versionCode:2,allowBackup:false,permissions:[],
    blockedPermissions:['android.permission.SYSTEM_ALERT_WINDOW','android.permission.INTERNET','android.permission.ACCESS_NETWORK_STATE','android.permission.CAMERA','android.permission.RECORD_AUDIO','android.permission.READ_EXTERNAL_STORAGE','android.permission.WRITE_EXTERNAL_STORAGE','android.permission.READ_MEDIA_IMAGES','android.permission.READ_MEDIA_VIDEO'],
    adaptiveIcon:{foregroundImage:'./assets/adaptive-icon.png',backgroundColor:'#EEF3ED'}},
  updates:{enabled:false,checkAutomatically:'NEVER',fallbackToCacheTimeout:0},
  plugins:['expo-sqlite','./plugins/with-preview-signing.cjs'],
  extra:{schoolflowMode:'demo',cloudConnected:false,...(projectId?{eas:{projectId}}:{})},
};
export default config;
