// 導入先の CLAUDE.md / AGENTS.md を、OpenSpec で開発するための雛形で置き換える。
// 両ファイルの本文は同じ（Claude だけを導入しても CLAUDE.md 単体で完結させるため）。
// この 2 ファイルはコミット対象。既存の内容は退避せずに丸ごと置き換える（git で戻せる前提）。
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 設定 agentDocs の値と、書き出すファイルの対応
export const DOC_FILES = { claude: 'CLAUDE.md', agents: 'AGENTS.md' };
export const DOC_KINDS = Object.keys(DOC_FILES);

const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'agent-docs.md');

export async function loadTemplate() {
  return readFile(TEMPLATE, 'utf8');
}

// 導入する対象（agents）から決まる既定。claude → CLAUDE.md、codex → AGENTS.md。
export function defaultAgentDocs(agents) {
  return [...(agents.includes('claude') ? ['claude'] : []), ...(agents.includes('codex') ? ['agents'] : [])];
}

// 書き出すパスの一覧（相対パス）
export const docPaths = (kinds) => DOC_KINDS.filter((k) => kinds.includes(k)).map((k) => DOC_FILES[k]);

// 雛形を、指定のパス（docPaths の返り値）へ書き出す。
export async function writeAgentDocs(dir, paths, text) {
  for (const rel of paths) await writeFile(path.join(dir, rel), text);
  return paths;
}
