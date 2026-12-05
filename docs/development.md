# Development

## Layout

| Path | What |
| --- | --- |
| `examples/deployment.yaml`, `schemas/` | The example configuration (kept in step with the template's) and its JSON Schema. |
| `src/` | Shared logic: configuration, origins, secrets, upstream contract, release, migrations, preflight, plan gate. |
| `infra/` | The Pulumi project (`Pulumi.yaml`) and program; `cloudflare.ts` declares the resources. |
| `scripts/` | Command-line steps the workflows run: validate, prepare and verify the release, preflight, check the plan, smoke test. |
| `tests/` | Offline tests (`*.test.ts`) and provider contract tests (`provider/`). |
| `.github/` | The reusable workflows (`pipeline.yml`, `config-check.yml`), the kit's CI (`validate.yml`), the shared setup action, Dependabot. |

TypeScript runs directly on Node.js 24 (type stripping): no build step, `tsc` only type-checks. Use only erasable
syntax (no `enum`, no parameter properties) and `.ts` import extensions.

## Commands

```bash
npm ci
npm run typecheck              # tsc, strict
npm run validate:config        # examples/deployment.yaml in template mode (placeholders allowed)
npm test                       # offline: unit, Pulumi mocks, workflow security
npm run test:provider          # needs the Pulumi CLI; downloads the Cloudflare provider plugin
node scripts/prepare-release.ts   # builds the release pinned in $OA_DEPLOYMENT_FILE (default: the example) into .release/
```

## Test layers

| Layer | What it proves | What it cannot |
| --- | --- | --- |
| Kit CI (`validate.yml`, on GitHub) | The `config-check.yml` job calls the reusable workflow the way a deployment repository does: the kit's self-checkout at `job.workflow_sha` | Secrets, environments, a real deploy |
| Offline (`npm test`) | Configuration rules, origin isolation, secret handling, the contract mapping against the real upstream `wrangler.jsonc`, release integrity, migration selection, the plan gate against real and deliberately dangerous plans, the resource graph (Pulumi mocks), workflow security properties | Anything about the provider or Cloudflare |
| Provider contract (`npm run test:provider`) | The real Pulumi engine and Cloudflare provider accept the program's inputs (schema, read-only fields, validators); protection and replacement behave as the gate expects | Anything the Cloudflare API decides at apply time |
| Live acceptance (runbook below) | That it works | Nothing, but it needs an account and costs money |

None of the offline layers is evidence that a deploy works. Treat "all tests pass" as "ready for live validation".

## Live acceptance runbook

Run on a dedicated Cloudflare account (Workers Free, the plan users start on), a dedicated zone, a fresh repository from
the template whose workflows pin the kit commit under test, and a fresh Pulumi stack. Record each step's result and the
run URL. Steps 1 to 9 are the release gate for marking the Cloudflare target as live-verified.

1. **Fresh deploy.** Run Deploy with `initialize_stack`. Expect: build, verify, preflight (Worker and database "not
   created yet"), plan check with 7 creates and no refusal, apply, smoke test passed. Check the Cloudflare dashboard:
   one Worker, one D1 database, one AAAA wildcard record (proxied), one route, one cron, workers.dev on, previews off.
2. **Owner sign-in.** Open `<app>/auth/sign-in`, sign in with `OA_OWNER_KEY`.
3. **Artifacts.** Create an artifact from the home page, edit it, reload: the change persists. Open it: the page is on
   `https://art-….<zone>`.
4. **Origin isolation.** In the artifact page's console, `document.cookie` has no app session cookie; a request to
   `https://oa-test.<zone>/` does not show the app; `https://<app>/` is not reachable from the content host's cookies.
5. **Link and remote MCP.** `open-artifacts remote add test <app>` on a computer, approve in the browser, publish an
   artifact; connect an MCP client to `<app>/mcp` (OAuth).
6. **Sharing.** Share an artifact by link with a signed-out browser; with `publicAccess: false`, setting general
   access to public is refused.
7. **Repeated deploy.** Run Deploy again without changes. Expect: the plan shows one update of `worker` (the
   `migrations` input going from `v1` to none) the first time, then on a third run nothing but `same`. No D1 or Worker
   replacement, no new DNS record or route, no cron duplicate, no secret change, no asset re-upload (check the apply
   log). Record any other diff: it is an idempotency defect.
8. **Upgrade with data.** Pin an older release first (fresh stack), create artifacts, then upgrade to the current one.
   Expect updates only; artifacts and sign-in survive; the Worker's migration tag is unchanged (or advanced by the new
   steps only).
9. **Destructive plan rejection.** Change `cloudflare.databaseName` and run Preview: preview fails with the
   protection error and the plan check refuses the replacement. Revert. Change `domains.content.zone` to another zone
   and run Preview: the DNS record and route replacement are refused.
10. **Failed deploy recovery.** Revoke the Cloudflare token's DNS permission and run Deploy with a change: the run
    fails, nothing is deleted; restore the permission, run Deploy: it completes.
11. **Kit update.** Change the pinned kit SHA to a newer commit in the three workflows and run Preview: the run's
    summary and `kit/` checkout show the new commit; nothing is replaced. Check whether Dependabot opens this change.
12. **Takeover refusal.** On a fresh stack with `workerName` set to an existing unrelated Worker, Deploy is refused by
    the plan check.

On Workers Free, record every Error 1102 (CPU) with the action that caused it: these are the measurements upstream
lacks, and they decide whether the kit must recommend Workers Paid.

Also confirm the API token permission list in the README (step 1 with exactly those permissions) and that the smoke
test's content-host check passes on a zone with Universal SSL only.
