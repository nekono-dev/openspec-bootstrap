// .gitignore への追記。まだ書かれていない行だけを末尾に足す（目印のブロックは作らない）。
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// 導入物の除外行。openspec/（config.yaml・specs・changes）は利用者の成果物なので除外しない。
// 末尾に / を付けない: .claude/skills/openspec* はシンボリックリンクで、「/」付きの行はリンクに効かないため。
// 実体は常に .agents/skills/ に置かれる（Claude だけを導入しても同じ）ので、その行は agents によらず入れる。
export function excludeLines(agents) {
  const lines = ['/.agents/skills/openspec', '/.agents/skills/openspec-*', '/.agents/skills/.openspec-target'];
  if (agents.includes('claude')) {
    lines.push('/.claude/skills/openspec', '/.claude/skills/openspec-*', '/.claude/agents/openspec-*.md');
  }
  if (agents.includes('codex')) {
    lines.push('/.codex/agents/openspec_*.toml', '/.codex/config.toml');
  }
  // .openspec-bootstrap/ は、設定とインストーラとガードだけをコミット対象にし、残り（openspec ラッパー・delegate.mjs・tmp/・導入済みの印）は除外する
  lines.push('/.openspec-bootstrap/*', '!/.openspec-bootstrap/settings.json', '!/.openspec-bootstrap/install.mjs', '!/.openspec-bootstrap/require-openspec-agent.mjs');
  return lines;
}

// 以前の版が書いた行。ディレクトリごとの除外は、中の一部だけを除外から外せないため、あれば消す。
const LEGACY_LINES = ['/.openspec-bootstrap/'];

// 追記後の本文と、追加した行を返す（書き込みはしない）。
export function mergeLines(current, wanted) {
  const kept = current.split('\n').filter((l) => !LEGACY_LINES.includes(l.trim()));
  const removedLegacy = kept.length !== current.split('\n').length;
  if (removedLegacy) current = kept.join('\n');
  const present = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = wanted.filter((l) => !present.has(l));
  if (missing.length === 0) return { text: current, added: [], changed: removedLegacy };
  const prefix = current === '' || current.endsWith('\n') ? current : `${current}\n`;
  return { text: `${prefix}${missing.join('\n')}\n`, added: missing, changed: true };
}

export async function appendExcludes(dir, agents) {
  const file = path.join(dir, '.gitignore');
  let current = '';
  try {
    current = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const { text, added, changed } = mergeLines(current, excludeLines(agents));
  if (changed) await writeFile(file, text);
  return added;
}
