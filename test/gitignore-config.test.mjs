import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ConfigError, resolveModels, resolveSettings } from '../lib/config.mjs';
import { appendExcludes, excludeLines, mergeLines } from '../lib/gitignore.mjs';
import { checkCodexModels, ModelError } from '../lib/models.mjs';
import { DEFAULT_MODELS } from '../lib/roles.mjs';

test('除外行: 成果物 openspec/ は含まず、リンクに効くよう末尾の / を付けない', () => {
  const lines = excludeLines(['claude', 'codex']);
  assert.ok(!lines.some((l) => /^\/?openspec\/?$/.test(l) || l.includes('openspec/specs') || l.includes('openspec/changes')));
  assert.ok(lines.includes('/.claude/skills/openspec-*') && lines.includes('/.agents/skills/openspec-*'));
  assert.ok(!lines.some((l) => l.startsWith('/.') && l.endsWith('/') && l.includes('skills')), 'スキルの行は / で終わらない');
  // 実体は常に .agents/skills。Codex を導入しなくても、その行は入る
  assert.ok(excludeLines(['claude']).includes('/.agents/skills/openspec-*'));
  assert.deepEqual(excludeLines(['claude']).filter((l) => l.includes('codex')), []);
  assert.deepEqual(excludeLines(['codex']).filter((l) => l.includes('.claude')), []);
});

test('mergeLines: 足りない行だけ追記し、再実行しても増えない', () => {
  const wanted = ['/a/', '/b/'];
  const first = mergeLines('node_modules/', wanted);
  assert.equal(first.text, 'node_modules/\n/a/\n/b/\n');
  const second = mergeLines(first.text, wanted);
  assert.deepEqual(second.added, []);
  assert.equal(second.text, first.text);
  assert.deepEqual(mergeLines('/a/\n', wanted).added, ['/b/']);
});

test('appendExcludes: ファイルが無くても作り、2 回目は何も足さない', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ccb-gi-'));
  const added = await appendExcludes(dir, ['claude']);
  assert.ok(added.length > 0);
  const text = await readFile(path.join(dir, '.gitignore'), 'utf8');
  assert.deepEqual(await appendExcludes(dir, ['claude']), []);
  assert.equal(await readFile(path.join(dir, '.gitignore'), 'utf8'), text);
  await writeFile(path.join(dir, 'x'), '');
});

test('resolveModels: 一部だけ上書きでき、不正値は ConfigError', () => {
  const m = resolveModels({ claude: { review: { model: 'opus' } }, codex: { debug: { effort: 'high' } } });
  assert.deepEqual(m.claude.review, { model: 'opus', effort: 'medium' });
  assert.deepEqual(m.codex.debug, { model: 'gpt-6.2-sol', effort: 'high' });
  assert.deepEqual(m.claude.implement, DEFAULT_MODELS.claude.implement);
  assert.throws(() => resolveModels({ claude: { review: { effort: 'ultra' } } }), ConfigError); // ultra は Codex のみ
  assert.throws(() => resolveModels({ claude: { unknown: {} } }), /unknown role/);
  assert.throws(() => resolveModels({ codex: { review: { model: 'a b' } } }), ConfigError);
});

test('resolveSettings: コマンドライン > 設定ファイル > 既定', () => {
  const existing = { agents: ['claude'], patchSet: 'b1' };
  assert.deepEqual(resolveSettings({ flags: {}, existing }).agents, ['claude']);
  assert.equal(resolveSettings({ flags: {}, existing }).patchSet, 'b1');
  assert.equal(resolveSettings({ flags: { patchSet: 'b2' }, existing }).patchSet, 'b2');
  assert.equal(resolveSettings({ flags: {}, existing: null }).patchSet, 'none');
  assert.deepEqual(resolveSettings({ flags: {}, existing: null }).agents, ['claude', 'codex']);
  assert.throws(() => resolveSettings({ flags: { agents: ['gemini'] }, existing: null }), ConfigError);
  assert.throws(() => resolveSettings({ flags: { patchSet: 'xx' }, existing: null }), ConfigError);
  // agentDocs: 既定は agents に合わせる。既存の設定・フラグが優先
  assert.deepEqual(resolveSettings({ flags: {}, existing: null }).agentDocs, ['claude', 'agents']);
  assert.deepEqual(resolveSettings({ flags: {}, existing }).agentDocs, ['claude']);
  assert.deepEqual(resolveSettings({ flags: {}, existing: { agentDocs: [] } }).agentDocs, []);
  assert.deepEqual(resolveSettings({ flags: { agentDocs: ['agents', 'claude'] }, existing }).agentDocs, ['claude', 'agents']);
  assert.throws(() => resolveSettings({ flags: { agentDocs: ['x'] }, existing: null }), ConfigError);
});

test('checkCodexModels: 実在しないモデルは ModelError、一覧が無ければ警告のみ', () => {
  assert.throws(() => checkCodexModels(DEFAULT_MODELS.codex, ['gpt-6-luna']), ModelError);
  assert.ok(checkCodexModels(DEFAULT_MODELS.codex, null).warning);
  const all = [...new Set(Object.values(DEFAULT_MODELS.codex).map((m) => m.model))];
  assert.equal(checkCodexModels(DEFAULT_MODELS.codex, all).warning, null);
});

test('checkCodexModels: 短い名前は正式名に解決し、複数・該当なしは止める', () => {
  const avail = ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna', 'gpt-6.2-astra'];
  const m = { review: { model: 'sol', effort: 'medium' }, implement: { model: 'gpt-6-luna', effort: 'high' } };
  const r = checkCodexModels(m, avail);
  assert.equal(r.models.review.model, 'gpt-6.2-sol');
  assert.equal(r.models.review.effort, 'medium');
  assert.equal(r.models.implement.model, 'gpt-6-luna');
  assert.equal(checkCodexModels({ r: { model: 'luna', effort: 'low' } }, avail).models.r.model, 'gpt-6-luna');
  assert.throws(() => checkCodexModels({ review: { model: 'gpt', effort: 'low' } }, avail), /ambiguous/);
  assert.throws(() => checkCodexModels({ review: { model: 'nova', effort: 'low' } }, avail), /no match/);
  assert.equal(checkCodexModels(m, null).models, m);
});

test('placeFiles: ファイルとリンクを書き、利用者の openspec/ は上書きしない。外へ出るパスは拒否する', async () => {
  const { placeFiles, PlaceError } = await import('../lib/place.mjs');
  const { lstat, readlink } = await import('node:fs/promises');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'osb-place-'));
  await writeFile(path.join(dir, 'keep.txt'), 'x');
  const files = new Map([['.agents/skills/a/SKILL.md', Buffer.from('1')], ['openspec/config.yaml', Buffer.from('導入物')]]);
  await (await import('node:fs/promises')).mkdir(path.join(dir, 'openspec'));
  await writeFile(path.join(dir, 'openspec/config.yaml'), '利用者');
  const kept = await placeFiles(dir, files, new Map([['.claude/skills/a', '../../.agents/skills/a']]));
  assert.deepEqual(kept, ['openspec/config.yaml']);
  assert.equal(await readFile(path.join(dir, 'openspec/config.yaml'), 'utf8'), '利用者');
  assert.ok((await lstat(path.join(dir, '.claude/skills/a'))).isSymbolicLink());
  assert.equal(await readlink(path.join(dir, '.claude/skills/a')), '../../.agents/skills/a');
  await placeFiles(dir, files, new Map([['.claude/skills/a', '../../.agents/skills/a']])); // 2 回目も通る
  await assert.rejects(placeFiles(dir, new Map([['../out.txt', Buffer.from('')]])), PlaceError);
  await assert.rejects(placeFiles(dir, new Map(), new Map([['l', '../../etc']])), PlaceError);
  await assert.rejects(placeFiles(dir, new Map(), new Map([['l', '/etc']])), PlaceError);
});
