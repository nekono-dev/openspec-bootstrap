#!/usr/bin/env node
// openspec ラッパー。導入されたスキルが呼ぶ `openspec <コマンド>` の代わりに使われる。
//   node .openspec-bootstrap/openspec.mjs <openspec の引数...>
// 設定（.openspec-bootstrap/settings.json）の openspec.version の固定版を npx で呼ぶだけ。
// 利用者のグローバル環境に openspec が無くても、Claude と Codex で同じように動く。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let version;
try {
  version = JSON.parse(readFileSync(path.join(root, '.openspec-bootstrap', 'settings.json'), 'utf8')).openspec?.version;
} catch {
  // 下で扱う
}
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error('openspec-bootstrap: cannot read openspec.version from .openspec-bootstrap/settings.json. Re-run the openspec-bootstrap installer.');
  process.exit(2);
}
const r = spawnSync('npx', ['--yes', `@fission-ai/openspec@${version}`, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, OPENSPEC_TELEMETRY: process.env.OPENSPEC_TELEMETRY ?? '0' },
});
if (r.error) {
  console.error(`openspec-bootstrap: cannot run npx: ${r.error.message}`);
  process.exit(127);
}
process.exit(r.status ?? 1);
