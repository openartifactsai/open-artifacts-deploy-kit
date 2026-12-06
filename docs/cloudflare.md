# Cloudflare

## Resources

All are declared in `infra/cloudflare.ts`. Logical names are fixed; Cloudflare names come from `deployment.yaml`.

| Pulumi resource | Cloudflare object | Protected | Notes |
| --- | --- | --- | --- |
| `database` (`D1Database`) | D1 database `cloudflare.databaseName` | yes | The catalog: users, sessions, artifacts, grants, links. Its schema is created and migrated by the Worker on first request. |
| `worker` (`WorkersScript`) | Worker `cloudflare.workerName` | yes | Code, WASM, static assets, bindings, Durable Object migrations. Deleting it deletes every artifact. |
| `workers-dev` (`WorkersScriptSubdomain`) | The Worker's workers.dev address | no | Enabled, preview URLs off. Turned off (an update) when `domains.app` is set. |
| `app-domain` (`WorkersCustomDomain`) | Custom Domain `domains.app` → the Worker | no | Only with `domains.app`. Cloudflare creates its DNS record and certificate. |
| `schedules` (`WorkersCronTrigger`) | Cron triggers | no | The upstream schedule (`17 * * * *`: expired sessions, device codes, the trash). |
| `content-wildcard` (`DnsRecord`) | `AAAA *.<zone> 100::`, proxied | no | Makes artifact host names resolve; the route answers before the address is used. |
| `content-route` (`WorkersRoute`) | Route `*.<zone>/*` → the Worker | no | Sends every content host to the Worker. |

The Worker's bindings come from the upstream contract: `DB` (D1), `ROOMS` → `ArtifactObject` and `HUB` →
`SiteHubObject` (SQLite-backed Durable Objects), `ASSETS`. Plain variables: `OA_APP_ORIGIN`, `OA_CONTENT_ORIGIN`,
`OA_PUBLIC_ACCESS` and the settings in `deployment.yaml`. Secrets: `OA_SIGNING_KEYS`, `OA_OWNER_KEY`, `OA_AUTH`.

## Ownership

Pulumi owns every resource above, and nothing else does. There is no Wrangler step. Do not change these resources in
the dashboard or with Wrangler: deploys compare with Pulumi's state, not the live resource (no refresh), so a manual
change is silently overwritten the next time that resource is updated. Things the kit reads but does not own:
the account's workers.dev subdomain, the content zone itself, the app's zone and its other records.

## Before the first deploy

- The account has a workers.dev subdomain (open *Workers & Pages* once).
- The content zone is active on the account and has no DNS records below its apex (records at the apex, such as MX
  or TXT, are fine) and no Worker routes.
- No Worker named `cloudflare.workerName` and no D1 database named `cloudflare.databaseName` exist.
- With `domains.app`: its zone (the name itself or a parent) is active on the same account, and the name has no A,
  AAAA or CNAME record and no Custom Domain yet. Other records of that zone, and MX or TXT on the name, are fine.
  Without `domains.app`, the account needs a workers.dev subdomain; with it, it does not.
- Workers Free is enough to start; see the plan limits in the [README](../README.md#prerequisites).

Universal SSL covers `<zone>` and its first-level subdomains, which includes `{id}.<zone>`, so no extra certificate
is needed. A deeper content origin (`{id}.content.<zone>`) is not supported by this kit for that reason. The app's
Custom Domain gets its own certificate from Cloudflare, at any depth. On a live account (2026-12-06) it was issued by
Google Trust Services for the zone apex, the host name and `*.<host name>`, about five minutes after the deploy; the app
answered only once it was there.

## Provider findings that shape the code

From the spike in [ADR 0001](adr/0001-deployment-architecture.md):

- **Migrations are sent only when pending.** `@pulumi/cloudflare` 6.24.0 re-sends configured Durable Object migrations
  on every update, which the API rejects (412 / 10079) once the Worker is at that tag
  ([#7498](https://github.com/cloudflare/terraform-provider-cloudflare/issues/7498)). Preflight reads the live tag;
  the program sends the steps after it, or none. Expect one small update of the Worker on the second deploy, when
  `migrations` changes from the initial `v1` to none.
- **`_headers` is passed as configuration**, not as a file in the assets folder: the provider uploads every file of
  the folder as an asset.
- **File paths are relative** to `infra/`, so state does not change when the runner's checkout path does.
- The WASM module's hash is computed by the provider; setting it is refused.

## Deleting a deployment

The kit has no delete workflow: removing protection and destroying the stack deletes the catalog and every artifact.
Export what you need first (see [recovery.md](recovery.md)), then do it by hand with the Pulumi CLI, after
`pulumi state unprotect` on the two protected resources.
