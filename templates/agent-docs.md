# Development workflow: OpenSpec

This repository is developed with OpenSpec (spec-driven development).
Specs live in `openspec/specs/`; proposed changes live in `openspec/changes/<change-id>/`.

## When to use OpenSpec

Use the OpenSpec workflow for any change that adds or changes behavior: new features, behavior changes, API or data format changes, and non-trivial bug fixes.

Skip it for trivial edits that do not change behavior: typos, comments, formatting, documentation wording, dependency bumps without code changes.

## Workflow

1. **Propose**: run the `openspec-propose` skill. It creates the proposal, the spec deltas and `tasks.md` under `openspec/changes/<change-id>/`.
   If the request is unclear, use `openspec-explore` first.
2. **Apply**: run the `openspec-apply-change` skill to implement the tasks, checking them off in `tasks.md`.
3. **Verify**: run the `openspec-verify-change` skill and the project's tests.
4. **Archive**: run the `openspec-archive-change` skill to merge the spec deltas into `openspec/specs/`.

When the user asks for a change to be made (not just proposed), the proposal is not the end of the task:
continue straight into apply, verify and archive in the same turn. Do not stop after the proposal to ask whether to apply it.
Stop only if the user explicitly asked for a proposal or review only.
Do not edit application code for a behavior change before its proposal exists.

Run OpenSpec commands as `node .openspec-bootstrap/openspec.mjs <command>` (the skills already do this).

## Project notes

<!-- Add project-specific instructions below (build, test, conventions). -->
