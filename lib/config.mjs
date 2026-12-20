// 共有設定 .openspec-bootstrap/settings.json の読み書きと、役割別モデル表の確定。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_MODELS, EFFORTS, ROLE_NAMES } from './roles.mjs';
import { DOC_KINDS, defaultAgentDocs } from './agent-docs.mjs';

export const CONFIG_FILE = '.openspec-bootstrap/settings.json';
export const CONFIG_FORMAT = 1;
export const VENDORS = ['claude', 'codex'];
// 委任の文言の差し込みセット（patches/<名前>.json）。none は差し込まない。
export const PATCH_SETS = ['none', 'b1', 'b2', 'b3'];

export class ConfigError extends Error {}

// 設定ファイルを読む。無ければ null。壊れていれば ConfigError。
export async function readConfig(dir) {
  let text;
  try {
    text = await readFile(path.join(dir, CONFIG_FILE), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return parseConfig(text, CONFIG_FILE);
}

function parseConfig(text, file) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ConfigError(`${file} is not valid JSON. Fix its content or delete it, then run again.`);
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    throw new ConfigError(`${file}: the top level must be an object.`);
  }
  if (json.format !== CONFIG_FORMAT) {
    throw new ConfigError(`${file}: format is not ${CONFIG_FORMAT} (got ${JSON.stringify(json.format)}).`);
  }
  return json;
}

// 書いた本文を返す（インストーラが、設定の変更を見分けるための印に使う）。
export async function writeConfig(dir, config) {
  const text = JSON.stringify(config, null, 2) + '\n';
  await mkdir(path.join(dir, path.dirname(CONFIG_FILE)), { recursive: true });
  await writeFile(path.join(dir, CONFIG_FILE), text);
  return text;
}

// コマンドライン指定 > 既存の設定 > 既定値 の順で、導入に使う設定を決める。
export function resolveSettings({ flags, existing }) {
  const agents = flags.agents ?? existing?.agents ?? [...VENDORS];
  const patchSet = flags.patchSet ?? existing?.patchSet ?? 'none';
  const overrides = existing?.models ?? {};

  if (!Array.isArray(agents) || agents.length === 0 || agents.some((a) => !VENDORS.includes(a))) {
    throw new ConfigError(`agents must be one or more of ${VENDORS.join(' / ')} (got ${JSON.stringify(agents)}).`);
  }
  if (!PATCH_SETS.includes(patchSet)) {
    throw new ConfigError(`patchSet must be one of ${PATCH_SETS.join(' / ')} (got ${JSON.stringify(patchSet)}).`);
  }
  const uniqueAgents = VENDORS.filter((v) => agents.includes(v));
  // 子の起動を止めるフックは、委任の文言を差し込むとき（patchSet が none 以外）だけ既定で入れる。
  // 差し込みなしで入れると、利用者が使う通常の子（Explore など）まで止まってしまうため。
  const agentGuard = flags.agentGuard ?? existing?.hooks?.agentGuard ?? patchSet !== 'none';
  const allow = existing?.hooks?.allowAgents ?? [];
  if (typeof agentGuard !== 'boolean') throw new ConfigError('hooks.agentGuard must be true or false.');
  if (!Array.isArray(allow) || allow.some((a) => typeof a !== 'string')) throw new ConfigError('hooks.allowAgents must be an array of strings.');
  // CLAUDE.md / AGENTS.md の置き換え。既定は導入する対象に合わせる（claude → CLAUDE.md、codex → AGENTS.md）。
  const agentDocs = flags.agentDocs ?? existing?.agentDocs ?? defaultAgentDocs(uniqueAgents);
  if (!Array.isArray(agentDocs) || agentDocs.some((d) => !DOC_KINDS.includes(d))) {
    throw new ConfigError(`agentDocs must be a subset of ${DOC_KINDS.join(' / ')} (got ${JSON.stringify(agentDocs)}).`);
  }
  return { agents: uniqueAgents, patchSet, models: resolveModels(overrides), agentGuard, agentDocs: DOC_KINDS.filter((d) => agentDocs.includes(d)) };
}

// 既定の表に、設定の models（一部だけでよい）を重ねて、検査する。
export function resolveModels(overrides) {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new ConfigError('models must be an object.');
  }
  const result = {};
  for (const vendor of VENDORS) {
    const vendorOverrides = overrides[vendor] ?? {};
    for (const role of Object.keys(vendorOverrides)) {
      if (!ROLE_NAMES.includes(role)) {
        throw new ConfigError(`models.${vendor} has an unknown role "${role}" (valid roles: ${ROLE_NAMES.join(', ')}).`);
      }
    }
    result[vendor] = {};
    for (const role of ROLE_NAMES) {
      const merged = { ...DEFAULT_MODELS[vendor][role], ...(vendorOverrides[role] ?? {}) };
      const where = `models.${vendor}.${role}`;
      if (typeof merged.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._\-\[\]]*$/.test(merged.model)) {
        throw new ConfigError(`${where}.model is invalid: ${JSON.stringify(merged.model)}`);
      }
      if (!EFFORTS[vendor].includes(merged.effort)) {
        throw new ConfigError(`${where}.effort is invalid: ${JSON.stringify(merged.effort)} (valid values: ${EFFORTS[vendor].join(', ')})`);
      }
      result[vendor][role] = { model: merged.model, effort: merged.effort };
    }
  }
  return result;
}

// 書き出す設定。models は利用者が書いた上書き分だけを引き継ぐ（既定値は書かない）。
// bootstrap は、セッション開始のインストーラが取得する本ツールの場所と版（コミット）。
// 版は、実行中の本ツールの版（ref）が分かればそれ、分からなければ既存の値を引き継ぐ。
export function buildConfig({ settings, openspecVersion, existing, source, ref }) {
  const config = {
    format: CONFIG_FORMAT,
    openspec: { version: openspecVersion },
    agents: settings.agents,
    patchSet: settings.patchSet,
    agentDocs: settings.agentDocs,
  };
  const bootstrap = { source: existing?.bootstrap?.source ?? source };
  const pinned = ref ?? existing?.bootstrap?.ref;
  if (pinned) bootstrap.ref = pinned;
  config.bootstrap = bootstrap;
  config.hooks = { agentGuard: settings.agentGuard };
  const allow = existing?.hooks?.allowAgents;
  if (Array.isArray(allow) && allow.length > 0) config.hooks.allowAgents = allow;
  const models = existing?.models;
  if (models && Object.keys(models).length > 0) config.models = models;
  return config;
}
