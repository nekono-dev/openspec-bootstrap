// ステージング: 空の一時ディレクトリで OpenSpec の固定版を実行し、生成物を集める。
// 利用者のグローバル設定（~/.config/openspec）を汚さないよう、HOME ごと一時ディレクトリへ隔離する。
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, readlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// 本ツールが対応づけている OpenSpec の版。版を上げるときは patches/skills.json を見直す。
export const OPENSPEC_VERSION = '2.4.1';

// 拡張ワークフローをすべて入れる（OpenSpec の ALL_WORKFLOWS と同じ並び）。
export const WORKFLOWS = ['propose', 'explore', 'new', 'continue', 'apply', 'update', 'ff', 'sync', 'archive', 'bulk-archive', 'verify', 'onboard'];

export class StageError extends Error {}

// openspec init の --tools の値
const TOOL_IDS = { claude: 'claude', codex: 'codex' };

// 実行後に必ず存在するはずのファイル（欠けていれば OpenSpec 側の失敗とみなす）
const EXPECTED = {
  claude: ['.claude/skills/openspec-apply-change/SKILL.md', '.claude/skills/openspec-verify-change/SKILL.md'],
  codex: ['.agents/skills/openspec-apply-change/SKILL.md', '.agents/skills/openspec-verify-change/SKILL.md'],
  common: ['openspec/config.yaml'],
};

function run(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    execFile('npx', args, { cwd, env, maxBuffer: 16 * 1024 * 1024, timeout: 300_000 }, (err, stdout, stderr) => {
      if (err) reject(new StageError(`openspec failed (${args.slice(2).join(' ')}): ${err.message}\n${stderr || stdout}`));
      else resolve();
    });
  });
}

// OpenSpec を実行する既定の実装。cwd は空の git 管理外ディレクトリ、home は隔離した HOME。
export async function runOpenspec({ cwd, home, tools, version = OPENSPEC_VERSION }) {
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    OPENSPEC_TELEMETRY: '0',
  };
  const base = ['--yes', `@fission-ai/openspec@${version}`];
  await run([...base, 'config', 'set', 'profile', 'custom'], { cwd, env });
  await run([...base, 'config', 'set', 'workflows', JSON.stringify(WORKFLOWS)], { cwd, env });
  await run([...base, 'init', '--tools', tools.map((t) => TOOL_IDS[t]).join(','), '--scope', 'project', '--no-animation'], { cwd, env });
}

// 空の一時ディレクトリで OpenSpec を 1 回だけ実行し、そのディレクトリを返す（呼び出し側が片づける）。
// 両 vendor を 1 回で生成する（スキルは同一で、vendor ごとに実行する意味が無いため）。
export async function stageAll({ agents, runner = runOpenspec, version = OPENSPEC_VERSION }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'openspec-bootstrap-'));
  const cwd = path.join(root, 'work');
  const home = path.join(root, 'home');
  await mkdir(cwd);
  await mkdir(home);
  try {
    await runner({ cwd, home, tools: agents, version });
    const expected = [...EXPECTED.common, ...agents.flatMap((a) => EXPECTED[a])];
    for (const rel of expected) {
      try {
        await access(path.join(cwd, rel));
      } catch {
        throw new StageError(`${rel} is missing from the OpenSpec output. The output of @fission-ai/openspec@${version} differs from what was expected.`);
      }
    }
    return { dir: cwd, cleanup: () => rm(root, { recursive: true, force: true }) };
  } catch (e) {
    await rm(root, { recursive: true, force: true });
    throw e;
  }
}

// ディレクトリ配下の全ファイルを { 相対パス(/区切り): Buffer } で、シンボリックリンクを { 相対パス: リンク先 } で返す。
// OpenSpec は .claude/skills/openspec* を .agents/skills/openspec* への相対リンクとして作るため、リンクも扱う。
export async function collectFiles(root) {
  const files = new Map();
  const links = new Map();
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (entry.isSymbolicLink()) links.set(rel, await readlink(full));
      else if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.set(rel, await readFile(full));
    }
  }
  await walk(root);
  return { files, links };
}
