// 差分の重ね合わせ: SKILL.md の書き換え、子の定義の追加。
// 対象は collectFiles が返す Map（相対パス → Buffer）。ディスクには触れない。
// OpenSpec のスキルの実体は .agents/skills/ に 1 組だけで、Claude（.claude/skills はそこへのリンク）と Codex が同じ文面を読む。
import { agentName, DEFAULT_MODELS, ROLE_NAMES, ROLES } from './roles.mjs';

export class PatchError extends Error {}

export const SKILL_ROOT = '.agents/skills';

// 別の提供元へレビューを任せる実行コマンドの置き場所（導入先）
export const DELEGATE_PATH = '.openspec-bootstrap/delegate.mjs';
// スキルが呼ぶ openspec の代わりに使う実行ファイル（固定版を npx で呼ぶ薄いラッパー）
export const WRAPPER_PATH = '.openspec-bootstrap/openspec.mjs';
export const WRAPPER_COMMAND = `node ${WRAPPER_PATH}`;

// 指揮役の反対側の提供元
const OTHER = { claude: 'codex', codex: 'claude' };

// 反対側の review 役のモデルと思考量で、レビューを任せるコマンド。
export function delegateCommand(vendor, models) {
  const to = OTHER[vendor];
  const { model, effort } = models[to].review;
  return `node ${DELEGATE_PATH} --to ${to} --model ${model} --effort ${effort} --instructions <file>`;
}

// text 内のプレースホルダを展開する。1 つの文面を Claude と Codex の両方が読むので、呼び名は併記する。
//   {implement} など → `openspec-implement` (Claude Code) / `openspec_implement` (Codex)（導入する対象だけ）
//   {delegate}       → 指揮役ごとのコマンド（Claude が指揮なら codex へ、Codex が指揮なら claude へ）
function expand(text, agents, models) {
  const names = (role) =>
    agents.map((v) => `\`${agentName(v, role)}\` (${v === 'claude' ? 'Claude Code' : 'Codex'})`).join(' / ');
  const delegates = () =>
    agents.map((v) => `if you are ${v === 'claude' ? 'Claude Code' : 'Codex'}: \`${delegateCommand(v, models)}\``).join('; ');
  return text
    .replace(/\{delegate\}/g, delegates)
    .replace(/\{(implement|investigate|review|debug|author)\}/g, (_, role) => names(role));
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

// patches は patches/<セット名>.json の配列。1 件でも期待回数と違えば PatchError。
export function applyPatches(files, patches, { agents, models = DEFAULT_MODELS }) {
  for (const patch of patches) {
    const file = `${SKILL_ROOT}/${patch.skill}/SKILL.md`;
    const buf = files.get(file);
    if (!buf) throw new PatchError(`Patch target ${file} is missing from the OpenSpec output.`);
    const original = buf.toString('utf8');
    const expected = patch.expect ?? 1;
    const found = countOccurrences(original, patch.find);
    if (found !== expected) {
      const head = patch.find.length > 70 ? `${patch.find.slice(0, 70)}…` : patch.find;
      throw new PatchError(
        `${file}: expected the marker ${expected} time(s) but found it ${found} time(s): ${JSON.stringify(head)}\n` +
          'The OpenSpec version may have changed. Review the markers in patches/.',
      );
    }
    const text = expand(patch.text, agents, models);
    let updated;
    if (patch.where === 'before') updated = original.replace(patch.find, () => text + patch.find);
    else if (patch.where === 'after') updated = original.replace(patch.find, () => patch.find + text);
    else if (patch.where === 'replace') updated = original.replace(patch.find, () => text);
    else throw new PatchError(`Unknown where: ${patch.where}`);
    files.set(file, Buffer.from(updated, 'utf8'));
  }
}

// スキルが呼ぶ `openspec <コマンド>` を、固定版のラッパー経由に書き換える（利用者の環境に openspec が無くても動くように）。
// 対象は「バッククォート直後・行頭（インデント可）・PowerShell の { 直後」にある、既知のコマンド名つきの openspec だけ。
// 「"openspec sync" とユーザーが言ったとき」のような引用や、openspec/ のパスには触れない。
// expected は patches/cli-rewrite.json（ファイルごとの期待件数）。ずれたら PatchError（版が変わったとき黙って漏れるのを防ぐ）。
const CLI_COMMANDS = [
  '--version', 'status', 'instructions', 'new', 'list', 'validate', 'update', 'context', 'schemas', 'lifecycle',
  'store', 'config', 'archive', 'show', 'view', 'doctor', 'init', 'templates', 'feedback',
];
const CLI_RE = new RegExp(`(^[ \\t]*|\`|\\{ )openspec(?= (?:${CLI_COMMANDS.join('|')})\\b)`, 'gm');

export function rewriteCli(files, expected) {
  const seen = new Set();
  for (const [file, buf] of files) {
    if (!file.startsWith(`${SKILL_ROOT}/openspec`) || !file.endsWith('.md')) continue;
    const rel = file.slice(SKILL_ROOT.length + 1);
    const text = buf.toString('utf8');
    const count = (text.match(CLI_RE) ?? []).length;
    const want = expected[rel] ?? 0;
    if (count !== want) {
      throw new PatchError(
        `${file}: expected ${want} openspec command(s) to rewrite but found ${count}.\n` +
          'The OpenSpec version may have changed. Review patches/cli-rewrite.json.',
      );
    }
    seen.add(rel);
    if (count > 0) files.set(file, Buffer.from(text.replace(CLI_RE, (_, pre) => `${pre}${WRAPPER_COMMAND}`), 'utf8'));
  }
  for (const rel of Object.keys(expected)) {
    if (!seen.has(rel)) throw new PatchError(`Rewrite target ${SKILL_ROOT}/${rel} is missing from the OpenSpec output.`);
  }
}

// Claude の子の定義（Markdown + YAML frontmatter）
// すべての子に共通の作業場所の決まり。子は親より広い範囲へ書き出しがちなので、定義の中で縛る。
export const WORK_RULE =
  'Do all work inside the project directory. Put temporary working files (drafts, verification scripts, etc.) in ' +
  '.openspec-bootstrap/tmp/ and never write to /tmp or anywhere outside the project.';

export function renderClaudeAgent(role, { model, effort }) {
  const def = ROLES[role];
  const lines = [
    '---',
    `name: ${agentName('claude', role)}`,
    `description: ${JSON.stringify(def.description)}`,
    `model: ${model}`,
    `effort: ${effort}`,
  ];
  if (def.tools) lines.push(`tools: ${def.tools.join(', ')}`);
  lines.push('---', '', `${def.instructions}${WORK_RULE}`, '');
  return lines.join('\n');
}

// Codex の子の定義（TOML）。識別はファイル名でなく name フィールド。
export function renderCodexAgent(role, { model, effort }) {
  const def = ROLES[role];
  if (`${def.instructions}${WORK_RULE}`.includes('"""')) throw new PatchError(`The instructions for ${role} must not contain """.`);
  return [
    `name = ${JSON.stringify(agentName('codex', role))}`,
    `description = ${JSON.stringify(def.description)}`,
    `model = ${JSON.stringify(model)}`,
    `model_reasoning_effort = ${JSON.stringify(effort)}`,
    'developer_instructions = """',
    `${def.instructions}${WORK_RULE}`,
    '"""',
    '',
  ].join('\n');
}

// 子の定義を files に追加する。
export function addAgents(files, vendor, models) {
  for (const role of ROLE_NAMES) {
    if (vendor === 'claude') {
      files.set(`.claude/agents/${agentName('claude', role)}.md`, Buffer.from(renderClaudeAgent(role, models[role]), 'utf8'));
    } else {
      files.set(`.codex/agents/${agentName('codex', role)}.toml`, Buffer.from(renderCodexAgent(role, models[role]), 'utf8'));
    }
  }
}

// 別の提供元へレビューを任せる実行ファイルを files に追加する（source はその内容）。
export function addDelegate(files, source) {
  files.set(DELEGATE_PATH, Buffer.from(source, 'utf8'));
}

// Codex のサンドボックスの権限設定（プロジェクト設定）。導入のたびに、この内容で上書きする。
// 通信を許すのは、Codex が指揮役のとき、レビューを任せる先（claude -p）がモデルへ接続するため。
// ファイルへの書き込みは、作業ツリーの中に限ったままにする（workspace-write）。
export const CODEX_CONFIG_PATH = '.codex/config.toml';
export const CODEX_CONFIG = [
  '# Settings written by openspec-bootstrap. Overwritten on every install (manual edits are lost).',
  '# Why network is allowed: reviews are delegated to another provider (claude -p). Writes stay inside the working tree.',
  'sandbox_mode = "workspace-write"',
  '',
  '[sandbox_workspace_write]',
  'network_access = true',
  '',
].join('\n');

export function addCodexConfig(files) {
  files.set(CODEX_CONFIG_PATH, Buffer.from(CODEX_CONFIG, 'utf8'));
}

// openspec ラッパーを files に追加する（source はその内容）。
export function addWrapper(files, source) {
  files.set(WRAPPER_PATH, Buffer.from(source, 'utf8'));
}
