import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const python=path.resolve('.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
const result=spawnSync(fs.existsSync(python)?python:'python',['packages/contracts/design/contracts/validate_contracts.py'],{stdio:'inherit',windowsHide:true,env:{...process.env,PYTHONUTF8:'1'}});
process.exitCode=result.status??1;
