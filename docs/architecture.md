# Architecture

The decisions and their evidence are in [ADR 0001](adr/0001-deployment-architecture.md). This page describes the
system as built.

## Repository boundaries

| Repository | Owns |
| --- | --- |
| `openartifactsai/open-artifacts` (upstream) | The application, its build, and its Cloudflare runtime contract (`deploy/cloudflare/wrangler.jsonc`). Never modified by this kit. |
| This repository (the kit) | Configuration schema, release preparation, the Pulumi program, preflight, the plan gate, smoke tests, and the reusable workflows `pipeline.yml` and `config-check.yml`. Versioned on its own (`package.json` `version`, release tags). |
| `openartifactsai/open-artifacts-cloudflare-deploy` (the template) | A starting point only: an example `deployment.yaml`, three workflows of a few lines that call the kit pinned to a commit SHA, and Dependabot configuration. |
| A user's deployment repository, made from the template | Their `deployment.yaml`, the kit commit they pinned, their GitHub Variables and Secrets, and the workflow runs. |

The application version (`application.version` in `deployment.yaml`) and the kit version (the commit SHA in the
user's workflows) are independent: a kit update does not change the deployed application, and an application upgrade
does not need a kit update unless upstream changed its Cloudflare contract.

Inside a called workflow, `github.*` and a plain checkout describe the user's repository. Each kit job checks the kit
out at `job.workflow_repository` and `job.workflow_sha`, the commit the user pinned, under `kit/`, and the user's
repository under `site/`; `OA_DEPLOYMENT_FILE` points the kit at `site/deployment.yaml`. See
[ADR 0002](adr/0002-reusable-workflow-distribution.md).

## Three lifecycles

| What | Where it lives | Changed by |
| --- | --- | --- |
| Deployment configuration | The user's Git repository | Commits to `deployment.yaml`; GitHub Variables and Secrets |
| Infrastructure state | The Pulumi backend (Pulumi Cloud by default) | Deploy runs only |
| Application data | Cloudflare: the D1 catalog and each artifact's Durable Object storage | The running application |

Pulumi state records which Cloudflare resources exist and their settings. It is not a backup of application data.

## Application distribution

```text
deployment.yaml (repository, tag, optional commit), kit checked out at the pinned commit
   │
   ▼  build job: no secrets, no environment
resolve tag → commit (must equal the pinned commit, if any); git fetch <commit>; npm ci + build
   │  read deploy/cloudflare/wrangler.jsonc → contract (fail-closed)
   │  copy dist/site/{worker.js, *.wasm} and dist/assets (minus _headers)
   ▼
.release/  manifest.json (SHA-256 of every file) ── digest = SHA-256(manifest.json)
   │  uploaded as a run artifact (1 day), digest as a job output
   ▼  deploy job: secrets, environment `production`
verify digest, files, source, Worker exports
```

The manifest records the commit actually built, so the digest binds it: when `application.commit` is left out, a tag
moved during a run still cannot change what that run deploys, and the summary and stack outputs name the commit.

`dist/rooms` is never copied. The release check also refuses a Worker module that does not export `default`,
`ArtifactObject` and `SiteHubObject` (the rooms Worker exports `DevArtifactObject`).

## Deployment lifecycle

```text
Validate config → build release → verify release → select stack (create only if asked)
  → preflight (read-only) → pulumi preview → plan gate → pulumi up → smoke test → summary
```

- **Preflight** reads the account's workers.dev subdomain, the content zone, the Worker's live Durable Object
  migration tag, and what already exists (a Worker or database with the configured names, DNS records and routes in the
  zone). It refuses a stack whose recorded identity (its `cloudflare` output) is another deployment's. It writes
  `.deploy/context.json`.
- **The Pulumi program** (`infra/`) reads `deployment.yaml`, the verified release, the context and the secrets, and
  declares the resources in [cloudflare.md](cloudflare.md).
- **The plan gate** (`src/plan.ts`) refuses deletes and replacements of anything, unprotected stateful resources,
  Durable Object migrations other than added SQLite classes, unknown resource types, and creating a resource that
  already exists on the account.
- **The smoke test** checks the health endpoint on the app and through a content host, that a content host does not
  serve the app, and the sign-in page.

## Security model

- **Origin isolation.** The app is at `https://<worker>.<subdomain>.workers.dev`, or at `domains.app` (a Custom Domain,
  with workers.dev turned off), each artifact at `https://<id>.<zone>`. They must be different registrable sites (checked with the Public Suffix List, private section
  included, where `workers.dev` is listed), so an artifact page can never read the app's cookies. The kit never sets
  `OA_CONTENT_SAME_SITE` or `OA_ALLOW_HTTP`; the Worker itself refuses same-site origins without the former.
- **Dedicated content zone.** The route `*.<zone>/*` captures every subdomain, so the zone must serve nothing else; the
  gate refuses a first deploy into a zone with subdomain records or routes.
- **Secrets.** GitHub Secrets → step environment → `secret_text` bindings marked Pulumi secrets (encrypted in state,
  `[secret]` in previews). Never in `deployment.yaml`, outputs, summaries or the release. Never generated or rotated by
  a deploy.
- **Kit pinning.** The user's workflows call the kit by commit SHA, and the kit runs from exactly that commit, so kit
  code changes reach a deployment only through a reviewed change of that SHA. The pipeline refuses events other than
  `workflow_dispatch` and `push`, and creates a stack only on a manual run, whatever the calling workflow passes.
- **Build isolation.** The upstream build (npm install scripts included) runs in a job with no secrets, no environment
  and a read-only token; `prepare-release.ts` also strips credential-like variables from the upstream commands. The
  deploy job installs the kit's own dependencies with install scripts off.
- **Supply chain.** Actions pinned to commit SHAs; npm dependencies pinned exactly with a lockfile; the Pulumi CLI
  version pinned; actionlint downloaded with its checksum verified.
- **Least privilege.** The GitHub token is read-only everywhere. The Cloudflare token is scoped to one account and one
  zone (README).

## Extending to other providers

`provider: cloudflare` in `deployment.yaml` and `infra/cloudflare.ts` are the provider seam. Shared today: the
configuration schema and validation (`src/config.ts`), release source pinning (`src/release.ts`), the application
settings mapping (`src/settings.ts`, the upstream variable names every host uses), the origin rules
(`src/origins.ts`), the workflow stages, and the safety contract (protect stateful resources, gate destructive plans).

AWS, Azure and Google Cloud would most likely run the upstream Node host as a container with a persistent disk, as
upstream's `deploy/docker` and `deploy/aws` do. That shares nothing with Durable Objects, so no common "storage" or
"compute" abstraction exists here. Each provider gets its own module and its own plan-gate type list; shared
abstractions are extracted when the second provider exists.

## Upstream requirements

For build once, deploy many, upstream would need to publish, per release:

1. A Cloudflare bundle as a release asset: `dist/site/worker.js`, its `.wasm` modules, `dist/assets` (or its contents
   with `_headers` separated), and a machine-readable contract equivalent to `wrangler.jsonc` without comments or
   local-development values.
2. A manifest with every file's SHA-256 and the source commit, and the asset's digest in the release (GitHub already
   records asset digests), ideally with a build provenance attestation.
3. A stated compatibility promise for the contract: additive changes only within a minor version, and Durable Object
   migrations only appended.

With that, `prepare-release.ts` becomes a download and verify step, and the same bundle can go to several stacks.
