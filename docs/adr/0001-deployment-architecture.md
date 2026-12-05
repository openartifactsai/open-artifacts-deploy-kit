# ADR 0001: Deployment architecture and the Cloudflare feasibility spike

- Status: accepted. Distribution as a template that users copy is superseded by
  [ADR 0002](0002-reusable-workflow-distribution.md).
- Date: 2026-12-05
- Written after the bootstrap implementation, from the evidence gathered while building it.

## Context

Open Artifacts needs a way for a person to run their own instance from their own GitHub repository and cloud account.
The working baseline was: a standalone template repository, Pulumi with TypeScript, pure Pulumi unless evidence says
otherwise, build once and deploy many, Pulumi Cloud as a replaceable default backend, declarative YAML plus GitHub
Variables and Secrets, pinned application versions, provider-specific modules, protected stateful resources,
Cloudflare only, manual first deploy with opt-in automation, and cross-site origin isolation.

Upstream facts this rests on (openartifactsai/open-artifacts at `4a4f4790` on main and tag `v0.23.0` = `985c551b`,
read 2026-12-05):

- The Cloudflare host is `deploy/cloudflare`: `build.mjs` bundles `packages/host-cloudflare` into `dist/site/worker.js`
  plus `dist/site/sheets.wasm` (CompiledWasm), static assets in `dist/assets` with a generated `_headers`, and a
  **rooms test Worker** in `dist/rooms` that must never be deployed (it lets anyone in).
- `wrangler.jsonc` declares: compatibility date `2026-11-01`; flags `nodejs_compat`, `enable_request_signal`,
  `request_signal_passthrough`; `no_bundle`; one CompiledWasm rule; assets with `run_worker_first:
  ["/_open-artifacts/shell/index.html"]`; D1 binding `DB`; Durable Objects `ROOMS` → `ArtifactObject` and `HUB` →
  `SiteHubObject`; migration `v1` with both as `new_sqlite_classes`; cron `17 * * * *`; vars `OA_APP_ORIGIN` and
  `OA_CONTENT_ORIGIN`.
- **No deployable artifact is published.** Releases carry only `open-artifacts-plugins.zip`;
  `@openartifactsai/host-cloudflare` is `private`. A deployment must build from source.
- The project was renamed from Open Artifact to Open Artifacts in 0.23.0 (repository `openartifactsai/open-artifacts`;
  the old address redirects). Environment variables kept their `OA_` prefix.
- The upstream Cloudflare deploy was run once by hand with wrangler on 2026-11-22; an upgrade over a deployed site,
  rollback and `d1 export` were never run there.

## Spike: can Pulumi manage the whole Worker?

Versions: Pulumi CLI 3.279.0, `@pulumi/pulumi` 3.279.0, `@pulumi/cloudflare` 6.24.0 (bridges
terraform-provider-cloudflare v5.29.0, commit `8e7a3660`). Method: the installed type definitions, the bridged
Terraform provider's source at that commit, its issue tracker, and offline previews of this program against the real
provider (local file backend, fake credentials: a preview of resources that do not exist yet makes no API call).

| Capability | Result | Evidence |
| --- | --- | --- |
| D1 database | Supported, `D1Database`; `name` and `accountId` force replacement | TF schema `RequiresReplace`; offline preview of a rename: `replace` because of `name` |
| ES module Worker | `WorkersScript` with `mainModule`, `contentFile`, `contentSha256` | types; offline preview |
| Compiled WASM module | `files` part with `contentType: application/wasm`; its `contentSha256` is **read-only** (the provider computes it) | offline preview rejected the first version that set it |
| Static assets and change detection | `assets.directory`; the provider hashes a manifest of the folder (path-independent) and uploads only files the API lacks | `assets.go` |
| `_headers` | Must be passed as `assets.config.headers`: the provider uploads every file of the folder, `_headers` included, as an asset | `getAssetManifest` walks every file |
| `run_worker_first` list | Supported (`assets.config.runWorkerFirst`) | types, validator |
| SQLite Durable Objects, both classes, migration `v1` | Supported (`migrations.newSqliteClasses`, `newTag`) | provider acceptance test of exactly this shape with a WASM module |
| **Migrations on later updates** | **Defect**: the provider re-sends the configured migrations on every update; a code-only update of a Worker at `v1` fails with 412 / 10079. Fixed upstream after v5.29.0, not released, not in `@pulumi/cloudflare` 6.24.0 | cloudflare/terraform-provider-cloudflare#7498 |
| Plain and secret env bindings | `plain_text` / `secret_text`; secret values are kept from state, not re-read | `UpdateSecretTextsFromState` |
| D1, DO, assets bindings | `d1` (`id`), `durable_object_namespace` (`className`), `assets` | types; offline preview |
| Cron triggers | `WorkersCronTrigger` | types |
| workers.dev for the Worker | `WorkersScriptSubdomain` (enable, previews off) | types |
| The account's workers.dev subdomain | **No resource or data source.** Read with the REST API in preflight | package listing |
| Wildcard route, proxied wildcard DNS | `WorkersRoute`, `DnsRecord` | types; offline preview |
| Update, replacement, deletion | Script name and account force replacement; deleting the Worker deletes its Durable Objects | TF schema; Cloudflare `force` doc string |
| Apply exactly the reviewed plan | `pulumi up --plan` exists but is `[EXPERIMENTAL]` in 3.279.0 | `pulumi up --help` |

Not verified anywhere yet (needs a live account): idempotency of a second apply (the provider's computed fields
could still produce a diff), asset upload behaviour on a large first upload, `readReplication` drift on D1, the
migration workaround on a real update, cron behaviour after a script update, token permission names.

## Decisions

1. **Pure Pulumi.** Every resource, including the Worker code, WASM, assets, bindings and migrations, is a Pulumi
   resource. No Wrangler at deploy time, so no two tools share a resource. The one provider defect has a workaround:
   preflight reads the Worker's live migration tag and the program sends only pending migrations (none
   once at `v1`), as wrangler does and as the issue's tested workaround does. The cost is one benign update on the
   second deploy (`migrations` goes from set to unset). Remove the workaround when `@pulumi/cloudflare` ships the fix.
2. **Source build with a digest-bound handoff.** Upstream publishes nothing deployable, so a `build` job without
   secrets clones the pinned commit, checks the tag points at it, runs the upstream lockfile installs and builds, and
   writes a release folder whose `manifest.json` lists every file's SHA-256. The SHA-256 of `manifest.json` is the
   digest, passed as a job output; the `deploy` job and the Pulumi program refuse any other. So each deploy builds its
   own release; deploying one build to several environments waits for an upstream bundle.
3. **The runtime contract is read from upstream, fail-closed.** Compatibility settings, bindings, migrations, asset
   rules and crons come from the pinned commit's `wrangler.jsonc`, not from a copy in this repository. Any field the
   kit does not map (a new binding type, routes, placement, an unknown var, a non-additive migration) stops the build.
4. **Preflight + plan gate instead of `up --plan`.** Pulumi's update plans are experimental, and a plan mismatch on a
   provider-computed field would block deploys. Instead: the preview and the apply run in one job, on one verified
   release, under a per-stack concurrency lock; the gate refuses any delete or replace, unprotected stateful
   resources, non-additive Durable Object migrations, and creating a resource that already exists on the account; and
   `protect` makes the engine itself refuse deleting or replacing the Worker and the database at apply time. The
   remaining gap: `pulumi up` plans again instead of applying the checked plan. Without refresh both plans compare
   the same program, release and state, so they differ only through nondeterminism in the program or provider; such a
   difference could delete or replace the unprotected DNS record, route or cron trigger (recoverable by redeploying),
   never the Worker or the database.
5. **No Pulumi stack config.** The program reads `deployment.yaml`, the release, the preflight context and secret
   environment variables. Nothing about a deployment lives in a `Pulumi.<stack>.yaml`, so there is one source per
   setting, and stack identity is checked against the stack's outputs.
6. **Stack creation is explicit.** `initialize_stack` on the Deploy workflow; otherwise a missing stack fails.
7. **Greenfield only.** Existing Workers, databases, DNS records or routes in the zone stop the deploy. Import is
   future work.

## Deviations from the baseline

- **D4 (build once, deploy many)** is build-per-deploy until upstream publishes a bundle; see "Upstream requirements"
  in [../architecture.md](../architecture.md#upstream-requirements).
- **Variables**: `CLOUDFLARE_WORKERS_SUBDOMAIN` is not needed; preflight reads it from the API.
- **"Apply the same reviewed plan"** is approximated (decision 4), not exact.
- **Configuration**: `deployment.name` and `deployment.environment` were dropped: the stack is the environment, and a
  second name would be a second source of truth. The API version is `deploy.open-artifacts.ai/v1alpha1`, after the
  upstream rename.

## Consequences

- Deploys need network access to GitHub and npm for the upstream build, and take as long as that build (a few
  minutes).
- Bumping `@pulumi/cloudflare` must re-run the provider contract tests and re-record `tests/fixtures/preview-create.json`.
- A new upstream release that changes its Cloudflare contract fails the build until the kit maps the change.
