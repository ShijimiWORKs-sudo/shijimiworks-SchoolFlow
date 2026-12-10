import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type { NextConfig } from 'next';
const config: NextConfig = {
  outputFileTracingRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'),
  devIndicators: false,
  logging: {incomingRequests:false,fetches:{fullUrl:false},browserToTerminal:false,serverFunctions:false},
  serverExternalPackages: ['pg', 'sharp', 'pdfjs-dist', '@napi-rs/canvas'],
  poweredByHeader: false,
  async headers() { return [{source:'/:path*',headers:[
    {key:'X-Content-Type-Options',value:'nosniff'},
    {key:'Referrer-Policy',value:'same-origin'},
    {key:'X-Frame-Options',value:'DENY'},
    {key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=()'}
  ]}]; }
};
export default config;
