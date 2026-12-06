# ADR 0002: Deployments call the kit as a reusable workflow

- Status: accepted
- Date: 2026-12-05
- Supersedes the distribution part of ADR 0001: the kit was first built as a GitHub template that users copy whole.

## Context

As a template, every deployment repository held a full copy of the kit: the Pulumi program, scripts, tests and
workflows. A repository made from a template shares no Git history with it, so a kit fix (a security fix in the
pipeline, a provider workaround that can be removed) could reach existing deployments only by hand: users would diff
dozens of files they did not write and copy them over. Forking instead was rejected: a fork of a public repository
must be public (exposing the content zone and site settings), Actions are disabled in a new fork until enabled, an
owner gets one fork per repository, and pull requests from a fork default to the upstream repository.

## Decision

The kit is published as reusable workflows: `pipeline.yml` (build, preflight, preview, plan check, apply, smoke test)
and `config-check.yml` (offline validation of `deployment.yaml`). A separate template repository,
`openartifactsai/open-artifacts-cloudflare-deploy`, gives users their starting point: `deployment.yaml`, three
workflows of a few lines (`deploy.yml`, `preview.yml`, `validate.yml`) that call the kit by commit SHA, and a
Dependabot configuration for `github-actions`.

- **The kit runs at the commit the caller pinned.** Each kit job checks the kit out with
  `repository: ${{ job.workflow_repository }}` and `ref: ${{ job.workflow_sha }}`, under `kit/`. The user's repository
  is checked out under `site/`, and `OA_DEPLOYMENT_FILE` points the kit at its `deployment.yaml`. Local actions are
  `./kit/...` paths, because a `./` path resolves against the caller's workspace.
- **Safety checks live in the kit, not in the caller's workflows**, because users can edit theirs. The pipeline
  refuses events other than `workflow_dispatch` and `push` before any job with secrets runs, and creates a Pulumi stack
  only when `initialize_stack` is set on a `workflow_dispatch` run.
- **The caller passes each secret by name.** `pipeline.yml` declares the five secrets it reads under
  `on.workflow_call.secrets`, and the template's workflows pass each one (`NAME: ${{ secrets.NAME }}`). The deploy job
  declares `environment: production`, so a secret the user keeps on that environment still reaches it when passed by
  name. Variables need nothing: `vars` in the called job are the caller's. (This replaces `secrets: inherit`; see
  Correction below.)
- **Users pin a SHA, never a branch or tag.** The kit runs with the deployment's Cloudflare and Pulumi credentials.

## Evidence

A live run on GitHub (2026-12-05, run 47491114765, two temporary public repositories, no cloud resources) called a
probe reusable workflow from another repository, once by SHA and once by branch:

| Read inside the called job | By SHA | By branch | Conclusion |
| --- | --- | --- | --- |
| `job.workflow_sha` | the kit commit | the kit commit | The kit's own commit, with no extra permission |
| `job.workflow_repository` | the kit repository | same | The kit's own repository |
| `github.workflow_sha`, `github.sha`, `github.repository` | the caller's | same | The `github` context describes the caller |
| OIDC `job_workflow_sha` | the kit commit | same | Agrees; not needed |
| `actions/checkout` without `repository` | the caller's repository | same | Kit code needs its own checkout |
| Caller environment `production` secret and variable, `environment:` on the called job, `secrets: inherit` | received | received | Holds only when caller and kit have the same owner (see Correction) |

## Correction (2026-12-06)

Both spike repositories belonged to one personal account. The first live deploy from a user's repository
(`iceboundrock/oa-cf-demo`, private, GitHub Free, run 47585759527) called the kit in `openartifactsai` with
`secrets: inherit`. The repository variables arrived; every secret arrived empty, and the run stopped at
`pulumi stack select` with "PULUMI_ACCESS_TOKEN must be set". GitHub documents the limit: `inherit` passes secrets
"across repositories within the same organization" or "across organizations within the same enterprise"
(workflow syntax, `jobs.<job_id>.secrets.inherit`, read 2026-12-06). A user's repository is never in the kit's
organization, so callers must name each secret. GitHub's `required: true` checks only that the caller names a secret,
not that it has a value, so the deploy job's first step stops with the names of any required secret that arrived empty.

GitHub's documentation states the remaining facts used here: a private repository may call a reusable workflow in a
public repository, and Dependabot updates the references of called reusable workflows.

## Consequences

- Updating the kit is a one-line change per workflow, proposed by Dependabot. **Not verified:** whether Dependabot
  rewrites a SHA pin together with its `# vX.Y.Z` comment; the live acceptance runbook checks it.
- The kit needs releases: tags, release notes that state configuration changes, and a template that points at the
  latest release's SHA.
- The kit's `validate.yml` calls `config-check.yml` locally, so every kit change runs the self-checkout on GitHub.
- actionlint 1.7.12 does not know `job.workflow_repository` and `job.workflow_sha`; `.github/actionlint.yaml` exempts
  those two properties only.
- Users who want to change the Pulumi program fork the kit and pin their fork.
- The kit's repository was renamed from `open-artifacts-self-hosted-deployment-template` to
  `open-artifacts-deploy-kit` before its first release, so no deployment pins the old `uses:` path.
