// 配置: 生成物（ファイルとシンボリックリンク）を対象ディレクトリへ書き出す。
import { lstat, mkdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class PlaceError extends Error {}

// 利用者の成果物の置き場。ここに既にあるファイルは上書きしない（openspec/config.yaml など）。
export const USER_OWNED_PREFIX = 'openspec/';

const inside = (root, dest) => dest === root || dest.startsWith(root + path.sep);

// 相対パスが対象ディレクトリの外へ出ないことを確かめて書き出す。
// 返り値は、利用者の成果物として既存のため書かなかったパスの一覧。
export async function placeFiles(dir, files, links = new Map()) {
  const root = path.resolve(dir);
  for (const rel of [...files.keys(), ...links.keys()]) {
    if (!inside(root, path.resolve(root, rel))) throw new PlaceError(`Destination is outside the target directory: ${rel}`);
  }
  // リンク先も、対象ディレクトリの中に収まること（相対リンクを解決して確かめる）
  for (const [rel, target] of links) {
    if (path.isAbsolute(target) || !inside(root, path.resolve(root, path.dirname(rel), target))) {
      throw new PlaceError(`Link ${rel} points to ${target}, which is outside the target directory.`);
    }
  }
  const kept = [];
  for (const [rel, buf] of files) {
    const dest = path.join(root, rel);
    if (rel.startsWith(USER_OWNED_PREFIX) && (await exists(dest))) {
      kept.push(rel);
      continue;
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, buf);
  }
  for (const [rel, target] of links) {
    const dest = path.join(root, rel);
    await mkdir(path.dirname(dest), { recursive: true });
    if (await exists(dest)) {
      // 同じ向き先のリンクならそのまま。違うもの（実体のディレクトリなど）は、導入物の置き場なので作り直す。
      if ((await lstat(dest)).isSymbolicLink() && (await readlink(dest)) === target) continue;
      await rm(dest, { recursive: true, force: true });
    }
    await symlink(target, dest);
  }
  return kept;
}

async function exists(p) {
  try {
    await lstat(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
