# Open Artifacts Deploy

Deploy your own [Open Artifacts](https://github.com/openartifactsai/open-artifacts) instance on your own Cloudflare
account, from your own GitHub repository, without giving up ownership of your artifacts, infrastructure or data.

This repository is the deployment kit. You don't copy it: you create a small repository of your own from the template
[open-artifacts-cloudflare-deploy](https://github.com/openartifactsai/open-artifacts-cloudflare-deploy). It holds one
file you edit (`deployment.yaml`) and three short workflows that call this kit's reusable workflows, pinned to a commit
of this repository. You set a few GitHub Variables and Secrets and run **Deploy**. The kit builds the Open Artifacts
release you pinned, checks the plan, creates or updates the Cloudflare resources with [Pulumi](https://www.pulumi.com/),
and checks that the site answers. Upgrading the application is changing the pinned version; upgrading the kit is
changing one commit SHA, which Dependabot proposes as a pull request
([docs/upgrades.md](docs/upgrades.md#updating-the-kit)).

## What you get

- **Your accounts.** The Worker, the database, the domain and the deployment history live in your accounts.
- **Pinned and verified.** The application is built from a release tag, checked against the exact commit you pin
  (optional, recommended), and the kit runs at the exact commit your workflows pin. The build and the deploy are separate jobs, and the deploy refuses
  a release whose digest changed in between.
- **Protected data.** The database and the Worker (which holds every artifact) are protected from deletion and
  replacement. Every deploy is checked against a plan gate that refuses deletes, replacements, unsafe Durable Object
  migrations and taking over resources it did not create.
- **Separate sites.** The app and the artifacts are served on different sites, as Open Artifacts requires.

## Support status

| Target | Status |
| --- | --- |
| Cloudflare (Workers, D1, Durable Objects), app on `workers.dev`, artifacts on a dedicated zone | Implemented. Deployed to a real account on 2026-12-06 (kit v0.3.0, Workers Free): deploy and smoke test passed, Desktop linked and published. Not yet run live: a repeat deploy, an upgrade, removal. |
| App on a host name of your own (`domains.app`, a Custom Domain), artifacts on a dedicated zone | Implemented. Deployed to a real account on 2026-12-06 by switching a running workers.dev deployment: preview showed one create and two updates, deploy and smoke test passed, workers.dev answers 404. Not yet run live: a first deploy straight onto a host name, an apex host name. |
| Cloudflare Access, one domain for both (`OA_CONTENT_SAME_SITE`) | Not implemented. |
| AWS, Azure, Google Cloud | Not implemented. |

## Prerequisites

1. **A Cloudflare account.** Workers Free is enough to start. Its main limit is 10 ms of CPU per request: upstream
   expects opening and importing large artifacts to pass it, which shows as **Error 1102** ("Worker exceeded resource
   limits"). Free also caps requests at 100,000 a day and Durable Objects at daily quotas. If you hit these, move to
   Workers Paid (USD 5 a month): nothing in the deployment changes. How Open Artifacts fares on Free has not been
   measured yet ([Cloudflare limits](https://developers.cloudflare.com/workers/platform/limits/),
   [upstream costs](https://github.com/openartifactsai/open-artifacts/blob/main/deploy/cloudflare/README.md#costs)).
2. **Where the app answers.** By default, the Worker's workers.dev address: open *Workers & Pages* in the Cloudflare
   dashboard once and choose a subdomain; the app will be at `https://open-artifacts.<your-subdomain>.workers.dev`. Or a
   host name of your own, such as `artifacts.example.com` (`domains.app`), on a zone of the same account that is not
   the content domain. That zone can serve other things; the name itself must be free.
3. **A domain used for nothing else**, added to that Cloudflare account as an active zone, for example
   `example-content.net`. Each artifact is served at `https://<id>.example-content.net`, and the Worker takes every
   subdomain of it. The deploy refuses a zone that already has records or Worker routes under its apex.
4. **A Pulumi Cloud account** (the free tier works) to keep the deployment state. See
   [docs/state-management.md](docs/state-management.md) for what it stores and the alternatives.

## Quickstart

1. On [open-artifacts-cloudflare-deploy](https://github.com/openartifactsai/open-artifacts-cloudflare-deploy), click
   **Use this template** and create your repository (private is fine).
2. In your repository, edit `deployment.yaml`: set `domains.content` to your dedicated zone, and `domains.app` if the
   app gets a host name of its own. Review `settings`.
   Commit.
3. In your repository, *Settings > Environments*, create an environment named **`production`**. Add the Variables and
   Secrets below to it.
4. *Actions > Deploy > Run workflow*, with **initialize_stack** checked. This first run creates the Pulumi stack.
5. When it finishes, the run summary shows your app URL. Sign in at `<app URL>/auth/sign-in` with your owner key.

Run **Preview** first if you want to see the plan without changing anything; it needs the stack, so on a new
repository run Deploy once (step 4).

## GitHub Variables and Secrets

Put them on the `production` environment and restrict that environment to the `main` branch (*Deployment branches*);
add required reviewers if your plan offers them. Repository-level secrets also work, but then anyone with write
access can run the workflows with them from any branch.

| Variable | Example | What |
| --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | `0123456789abcdef0123456789abcdef` | Dashboard, *Account home*, Account ID. |
| `PULUMI_STACK` | `my-org/open-artifacts/production` | The stack: your Pulumi organization, the project `open-artifacts`, a stack name. A new Pulumi Cloud account comes with an organization, often named after your email and ending in `-org`. |

| Secret | How to make it | What |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | See below | Deploys the resources. |
| `PULUMI_ACCESS_TOKEN` | Pulumi Cloud: account menu at the bottom left, *Personal access tokens* (or search "personal access token" in the sidebar); set an expiry | Reads and writes the deployment state. |
| `OA_SIGNING_KEYS` | `openssl rand -base64 48 \| tr -d '\n=+/'` | Signs page and link tokens. Keep it: changing it signs everyone out. |
| `OA_OWNER_KEY` | `openssl rand -base64 32 \| tr -d '\n=+/'` | The owner's sign-in key. Keep a copy: you sign in with it. |
| `OA_AUTH` | optional, JSON | Other sign-in methods (GitHub, OIDC); see [Sign-in with GitHub or an OIDC provider](#sign-in-with-github-or-an-oidc-provider). |

The key commands are upstream's: `tr` drops the trailing newline and the `+ / =` characters, which would need escaping
in the `#key=<owner key>` sign-in address. The kit never generates, rotates or prints these. Rotating one is a separate,
deliberate step ([docs/upgrades.md](docs/upgrades.md#rotating-secrets)).

### Cloudflare API token

Create a **custom API token** (*My Profile > API Tokens > Create Token > Custom token*; never the Global API Key) with:

| Scope | Permission | Used for |
| --- | --- | --- |
| Account (your account only) | Workers Scripts: Read | Preflight: reading the account's workers.dev subdomain and the existing Workers |
| Account (your account only) | Workers Scripts: Edit | The Worker, its assets, cron trigger and workers.dev address |
| Account (your account only) | D1: Edit | The database |
| Zone (your content zone only) | Zone: Read | Finding the zone |
| Zone (your content zone only) | DNS: Edit | The wildcard DNS record |
| Zone (your content zone only) | Workers Routes: Edit | The wildcard route |
| Zone (the app's zone, with `domains.app` only) | Zone: Read, DNS: Read, Workers Routes: Edit | Finding the zone, checking the name is free, the Custom Domain |

Add *Workers Scripts* twice, once with Read and once with Edit. In the first live test (2026-12-06), a token without
*Workers Scripts: Read* was refused preflight's first call, `GET /accounts/<id>/workers/subdomain`, with
`403: 10000: Authentication error`. Leave *Client IP Address Filtering* empty: GitHub's runners change address on
every run.

Restrict *Account Resources* to your account and *Zone Resources* to the content zone (and the app's zone with
`domains.app`). This set is derived from the API calls the kit makes, and deployed on a live account on 2026-12-06,
with the app on workers.dev and on a host name of its own. Whether each permission is the least that works has not
been tried one by one; a missing permission fails preflight or the apply with a 403 that names the call.

## Deploy

*Actions > Deploy > Run workflow*. The run builds the pinned release (no secrets in that job), verifies it, runs
read-only checks against your account, previews, checks the plan, applies it and smoke-tests the site. The summary
shows the version, commit, URLs, stack and health result. Leave **initialize_stack** unchecked after the first deploy,
so a mistyped `PULUMI_STACK` fails instead of creating a second deployment.

## Sign-in with GitHub or an OIDC provider

By default only the owner signs in, with the owner key. To let other people sign in with GitHub, Google or your
company's SSO (Okta, Keycloak, Microsoft Entra and other OIDC providers), Open Artifacts acts as the OAuth client.
Nothing is configured on Cloudflare for this.

1. Register an OAuth application with the provider. The callback URL is on the app URL
   (`https://<workerName>.<your-subdomain>.workers.dev`, or `https://<domains.app>`; shown in the run summary):
   - GitHub: an *OAuth App* (not a GitHub App), callback `<app URL>/auth/github/callback`.
   - OIDC: callback `<app URL>/auth/oidc:<id>/callback`, where `<id>` is the `id` you give it in step 2.
2. Set the Secret `OA_AUTH` on the `production` environment, as one line of JSON. GitHub next to the owner key:

   ```json
   [{"kind":"owner-key"},{"kind":"github","clientId":"Iv1.…","clientSecret":"…"}]
   ```

   Google next to the owner key:

   ```json
   [{"kind":"owner-key"},{"kind":"oidc","id":"google","name":"Google","issuer":"https://accounts.google.com","clientId":"….apps.googleusercontent.com","clientSecret":"GOCSPX-…"}]
   ```

   Other OIDC providers take the same shape with their own `issuer`; add `"scopes":["openid","email","profile","groups"]`
   to use group claims. All fields: [upstream sign-in settings](https://github.com/openartifactsai/open-artifacts/blob/main/packages/host/README.md#sign-in).
3. In `deployment.yaml`, decide who gets an account: `settings.owners` lists the administrators' emails, and
   `settings.signup` is `invite` (people something was shared with), `domain:<your-domain>` or `open`. Only verified
   emails count.
4. Run Deploy. The plan shows one update of `worker` (its secret bindings) and nothing else.

`OA_OWNER_KEY` stays required while `owner-key` is in `OA_AUTH`. Without it, the owner signs in through the provider:
put your own email in `settings.owners` first, or nobody can administer the site.

Cloudflare Access as a sign-in method is supported upstream but not by this kit: the Access application would be
configured by hand, and its path rules have not been tried with an app on `workers.dev`.

## Upgrade

Change `application.version` in `deployment.yaml` to a newer release tag, and `application.commit` to the commit it
points at (or remove `commit` to build whatever the tag points at), commit, and run Deploy. Data stays: the catalog migrates itself on the first request, and the Worker keeps
its Durable Objects. Read [docs/upgrades.md](docs/upgrades.md) before upgrading, especially about rollbacks.

To find a release's commit: `git ls-remote https://github.com/openartifactsai/open-artifacts refs/tags/v0.23.0
'refs/tags/v0.23.0^{}'`. For an annotated tag, take the `^{}` line.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `domains.content: replace the placeholder` | Set your zone in `deployment.yaml`. |
| `domains.app: … is on the same site … as the content zone` | The app and the content need two registrable domains. Leave `domains.app` out, or use a name of another domain. |
| `No zone on this Cloudflare account holds …` | Add the app's domain to the same Cloudflare account, or give the token Zone: Read on it. |
| `the app's host name already has DNS records` | Remove the A, AAAA or CNAME record at that name, or pick another name. |
| `domains: … must be string` after a kit update | `domains` changed in v0.4.0: `content: <zone>`, and `app: <host name>` or nothing. |
| `Tag vX points at …, but deployment.yaml pins …` | The commit does not match the tag: copy it from `git ls-remote` as above. |
| `Stack … does not exist or cannot be read` | First deploy: check **initialize_stack**. Otherwise check `PULUMI_STACK` and `PULUMI_ACCESS_TOKEN`. |
| `GET /accounts/…/workers/subdomain failed (403: 10000: Authentication error)` | The token lacks *Workers Scripts: Read*, its *Account Resources* leave out this account, it has IP filtering, or the secret is not the token's value. |
| `These secrets reached the kit empty: …` | Set them, and pass each one by name in your workflow's `secrets:` block (`secrets: inherit` does not cross organizations). |
| `This account has no workers.dev subdomain yet` | Open *Workers & Pages* in the dashboard once. |
| `Zone … is not on this Cloudflare account` or a 403 | The zone name, the account ID or the token's permissions (table above). |
| `the content zone already has DNS records under its apex` | The zone is in use. Use a dedicated zone, or remove those records if they are not needed. |
| `a Worker / D1 database with this name already exists` | Something already uses `cloudflare.workerName` / `databaseName`. Pick other names, or remove the old resource yourself. The kit never takes over or deletes resources it did not create. |
| `The stack belongs to another deployment` | `PULUMI_STACK` points at another deployment's stack. |
| `The pipeline runs only from workflow_dispatch or push` | Your workflow calls the pipeline from another event (such as `pull_request`). Deploy and Preview are started by hand, or by a push if you opted in. |
| Plan check `Refused` | The change would delete, replace or take over something. See [docs/recovery.md](docs/recovery.md). |
| Error 1102 "Worker exceeded resource limits" | A request needed more CPU than the plan allows (10 ms on Workers Free). Moving the account to Workers Paid raises it; the deployment itself does not change. Please report which action it was. |
| Error 1027 | The Workers Free daily request limit (100,000, reset at 00:00 UTC). |
| Smoke test fails right after the first deploy | A new workers.dev name or DNS record can take a few minutes, and a new Custom Domain's certificate took five; the smoke test waits up to 15 minutes. If it still fails, run Deploy again. It replaces nothing; the second deploy makes one expected update of the Worker (its Durable Object migration input is cleared). |

## Documentation

- [Architecture](docs/architecture.md): boundaries, distribution, lifecycle, security model
- [Cloudflare](docs/cloudflare.md): resources, ownership, provider findings
- [Configuration](docs/configuration.md): every field of `deployment.yaml` (example: [examples/deployment.yaml](examples/deployment.yaml))
- [State management](docs/state-management.md): Pulumi state, backends, stacks
- [Upgrades and rollbacks](docs/upgrades.md) and [Recovery](docs/recovery.md)
- [Development](docs/development.md): tests, and the live acceptance runbook
- [ADR 0001](docs/adr/0001-deployment-architecture.md): the deployment architecture and the evidence behind it
- [ADR 0002](docs/adr/0002-reusable-workflow-distribution.md): why deployments call this kit instead of copying it

## License

Apache License 2.0, as Open Artifacts. See [LICENSE](LICENSE).
