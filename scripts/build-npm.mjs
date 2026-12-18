import { cpSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

rmSync(DIST, { recursive: true, force: true });
execFileSync(
  process.execPath,
  [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(ROOT, 'tsconfig.build.json')],
  { cwd: ROOT, stdio: 'inherit' },
);
cpSync(path.join(ROOT, 'apps', 'web', 'public'), path.join(DIST, 'apps', 'web', 'public'), { recursive: true });
cpSync(path.join(ROOT, 'packages', 'db', 'migrations'), path.join(DIST, 'packages', 'db', 'migrations'), { recursive: true });
cpSync(path.join(ROOT, 'packages', 'scanners', 'rules'), path.join(DIST, 'packages', 'scanners', 'rules'), { recursive: true });

console.log('npm runtime built -> dist');
