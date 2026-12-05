# AGENTS.md

## Project

A GitHub template that deploys a self-hosted Open Artifacts instance (upstream: `openartifactsai/open-artifacts`) to
Cloudflare with Pulumi and GitHub Actions. Architecture and decisions: `docs/architecture.md`,
`docs/adr/0001-deployment-architecture.md`.

## Repository map

- `deployment.yaml` + `schemas/deployment.schema.json`: the user's configuration and its schema.
- `src/`: shared logic (config, origins, secrets, upstream contract, release, migrations, preflight, plan gate).
- `infra/`: the Pulumi project; `infra/cloudflare.ts` declares every resource.
- `scripts/`: workflow steps. `tests/`: offline tests; `tests/provider/`: provider contract tests.
- `.github/workflows/`: `validate.yml`, `preview.yml` and `deploy.yml` (both call `pipeline.yml`).

## Commands

Node.js 24; TypeScript runs without a build step (erasable syntax only, `.ts` import extensions).

```bash
npm ci && npm run check        # typecheck, validate deployment.yaml, offline tests
npm run test:provider          # needs the Pulumi CLI
```

## Invariants

- The D1 database and the Worker are `protect: true`; their names come from `deployment.yaml`, never from the
  application version. Never add `ignoreChanges` or `retainOnDelete` to hide lifecycle changes.
- The plan gate (`src/plan.ts`) refuses every delete and replace. Do not weaken it to make a test pass.
- Durable Object migrations: only appended `new_sqlite_classes`; sent only when pending (provider defect, ADR 0001).
- The runtime contract is read from upstream `wrangler.jsonc` and unknown fields fail closed. Do not copy upstream
  settings into this repository.
- App and content origins stay on different sites. Never set `OA_CONTENT_SAME_SITE` or `OA_ALLOW_HTTP`.
- Only `dist/site` is deployed; `dist/rooms` (the rooms test Worker) never is.
- Greenfield only: never take over, import or delete resources the stack did not create.

## Security

- No secret in `deployment.yaml`, stack outputs, logs, summaries or the release. Secrets reach only the workflow steps
  that use them, never a job or workflow `env`.
- The build job has no secrets and no environment. The deploy job runs `npm ci --ignore-scripts`.
- Actions pinned to full commit SHAs; npm versions exact with a lockfile.
- No `pulumi destroy`, `--show-secrets` or `stack export` in workflows.
- Never run a real `pulumi up`, `destroy` or wrangler deploy, or create cloud resources, without the maintainer's
  explicit authorization.

## Documentation

English. User-facing quick path in `README.md`; detail in `docs/`. Mark anything not verified on a live account as
such. Non-code artifacts follow `docs/agent-guides/non-code-rules.md`.

## Definition of done

`npm run check` and `npm run test:provider` pass, `actionlint` is clean, docs match the behaviour, and the change
states what was verified offline versus on a live account.

## PR rules

- Do not merge a PR unless I explicitly ask you to.
- When reviewing a PR, post everything (findings, spec and standards checks, assessment, observations, verification, summary) as one comment on the PR.
- When I ask you to merge a PR, squash-merge by default unless I ask for something else.
- After a PR is merged, clean up local branches and worktrees, fast-forward main, then update and close related issues.

## Git conventions

Never include AI attribution in commit messages, PR titles, or PR descriptions, in any form. That means no

- `Co-Authored-By: ...`
- `Generated with ...` footers
- sign-offs or footers naming an LLM or AI agent (OpenAI, GPT, Claude, Anthropic, and the like)

When squash-merging, write a clean commit message that describes only the change itself.

## Non-code artifacts

Issues, PR descriptions, specs, plans, reviews, and every other non-code artifact give readers the
context and judgment the diff cannot, not a narrated diff or filler, and are published in full on
GitHub. The full rules: `docs/agent-guides/non-code-rules.md`
