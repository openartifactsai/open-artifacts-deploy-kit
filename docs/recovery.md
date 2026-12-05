# Recovery

## Backups

This kit does not back up application data. What exists (upstream README, "Backup and export"):

- **The catalog (D1)**: Cloudflare Time Travel restores the database to any minute of the last 30 days (Workers Paid)
  or 7 days (Free), always on. For a copy you keep: `wrangler d1 export <databaseName> --remote --output=catalog.sql`
  (not run upstream).
- **Artifacts (Durable Objects)**: there is no account-level export. Each artifact's owner can download it from the
  Shell ("Whole folder (.zip)") or keep a linked computer, whose working copy is a full copy. Restoring is importing the
  zip again.

**Restoring D1 does not restore artifacts.** The catalog says which artifacts exist and who may open them; their
files, comments and data live in their Durable Objects. An artifact deleted for good (purged, or past
`OA_TRASH_DAYS`) has no storage left to point at.

## A deploy failed

Nothing is rolled back automatically, and nothing stateful is deleted: the Worker and the database are protected, and
the plan gate refuses deletions. Read the failed step:

| Step | Typical cause | What to do |
| --- | --- | --- |
| Validate / Build | Placeholder, tag and commit mismatch, upstream build error, unmapped contract field | Fix `deployment.yaml`; for a contract field, update the kit or keep the previous release. |
| Verify the release | Digest mismatch | Re-run the whole workflow (not only the deploy job): the artifact changed or is from another run. |
| Select the stack | Missing stack, wrong `PULUMI_STACK`, bad token | See the README troubleshooting table. |
| Preflight | Token permissions, zone not active, no workers.dev subdomain, stack identity mismatch | The message names the cause. |
| Preview / plan check | A replacement or deletion (often a changed `cloudflare.*` name or zone), an existing resource in the way | Revert the change. Taking over existing resources is not supported. |
| Apply | Cloudflare API error | Fix the cause and run Deploy again: Pulumi continues from what was applied. |
| Smoke test | Propagation delay, or a runtime configuration error (the Worker answers 500 naming the setting) | Wait a few minutes and run Deploy again; otherwise open the app URL to read the error. |

### Partial first deploy

If the first apply created some resources and failed, run Deploy again (without `initialize_stack` is fine: the stack
exists). Resources recorded in the stack are updated, not recreated. If the run was interrupted before Pulumi could
record a resource it had created (rare: a cancelled runner), the next preflight sees "already exists" and the gate
refuses. Delete that resource by hand if it holds nothing (a new, empty Worker or database), then run Deploy again.
Adopting existing resources into the stack is not supported by the kit.

## A deploy succeeded but the site is broken

Roll back the application code: set the previous `application.version` and `application.commit`, run Deploy. Read
[upgrades.md](upgrades.md#five-kinds-of-rollback) first: a release that migrated the catalog or Durable Objects may not
roll back cleanly.

## Lost or corrupted Pulumi state

The Cloudflare resources and data are unaffected. Pulumi Cloud keeps every state version: restore the last good one
from the stack's history (`pulumi stack history`, then `pulumi stack export --version <n> --file state.json` and
`pulumi stack import --file state.json`; the exported file contains secrets in encrypted form, never in clear text).
Without any state, the kit cannot manage those resources again: importing them into a new stack is not supported.

## Not implemented

Automated backups, restore, disaster recovery, deleting a deployment, and adopting an existing deployment (one made
with wrangler, or resources created outside the stack).
