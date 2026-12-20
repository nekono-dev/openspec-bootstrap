# openspec-bootstrap

English | [日本語](README_ja.md)

Installs [OpenSpec](https://github.com/Fission-AI/OpenSpec) in place of `openspec init`, so that:

1. Files OpenSpec creates stay out of git (lines are appended to `.gitignore`).
2. It works with both Claude Code and Codex.
3. A fresh clone sets itself up: a session-start hook re-runs the installer.
4. Subagents can run on cheaper models or another provider (optional).

OpenSpec is pinned to 2.4.1, with all expanded workflows installed.

## Usage

Run at the root of the target git repository:

```bash
npx github:nekono-dev/openspec-bootstrap                  # Claude Code and Codex
npx github:nekono-dev/openspec-bootstrap --agents claude
```

| Option | Meaning |
|---|---|
| `--agents <list>` | `claude` / `codex`, comma-separated. Default: settings value, else both |
| `--patch-set <name>` | Delegation wording: `none` (default) / `b1` / `b2` / `b3` |
| `--dir <path>` | Target directory (default: current) |
| `--agent-guard` / `--no-agent-guard` | Hook that blocks non-role subagents. Default: only when the patch set is not `none` |
| `--agent-docs <list>` | Replace `CLAUDE.md` / `AGENTS.md` (`claude` / `agents`) with a template. Default: follows `--agents` |
| `--no-agent-docs` | Do not touch `CLAUDE.md` / `AGENTS.md` |
| `--dry-run` | Check only; write nothing |

Reopen your session after installing.

## What gets installed

Committed: `.gitignore`, `CLAUDE.md` / `AGENTS.md` (template), `.openspec-bootstrap/{settings.json,install.mjs}`, hook entries in `.claude/settings.json` and `.codex/hooks.json`, and `openspec/` (your specs and changes).
Git-ignored: skills (`.agents/skills/`, linked from `.claude/skills/`), role subagents (`.claude/agents/`, `.codex/agents/`), `.codex/config.toml`, and the rest of `.openspec-bootstrap/`.

Skills call OpenSpec through `node .openspec-bootstrap/openspec.mjs`, so no separate OpenSpec install is needed. If an OpenSpec version change breaks the rewrite, the install stops instead of silently skipping it.

## Auto-install on clone

Opening a session in a fresh clone re-installs automatically. Reopen the session once afterwards to load the skills.
Codex needs you to approve the hook and trust the project. `bootstrap.ref` (this tool's version) in the settings is written automatically by `npx github:...`.

## Delegation to subagents

| Patch set | Effect |
|---|---|
| `none` (default) | No patching, no subagent definitions |
| `b1` | Adds an optional "may delegate" paragraph to each skill |
| `b2` | `b1` + apply/explore delegate implementation and research |
| `b3` | Delegation is mandatory; verify requires a review by another provider |

`none` is the default because experiments showed no cost or speed gain ([docs/experiments.md](docs/experiments.md), in Japanese). Codex only reads project subagents after the project is trusted; verify real launches in the session log.

Default models (override via `models` in `settings.json`):

| Role | Claude | Codex |
|---|---|---|
| implement / investigate | haiku (high) | gpt-6-luna (high) |
| review / debug | sonnet (medium) | gpt-6.2-sol (medium) |
| author | sonnet (high) | gpt-6.2-sol (high) |

## Development

```bash
npm test    # unit tests, no network
```
