# Security policy

## Reporting

Report a vulnerability in this deployment kit privately through GitHub's *Security > Report a vulnerability* on this
repository. Do not open a public issue. Vulnerabilities in Open Artifacts itself go to
[openartifactsai/open-artifacts](https://github.com/openartifactsai/open-artifacts/security).

## What the kit protects

The security model is in [docs/architecture.md](docs/architecture.md#security-model): cross-site origin isolation,
secrets only in GitHub Secrets and encrypted Pulumi state, a secret-free build job, pinned dependencies and actions,
protected stateful resources and a plan gate against destructive changes.

## Your responsibilities as an operator

- Use a scoped Cloudflare API token (README), never the Global API Key. Restrict it to one account and one zone.
- Put the secrets on a GitHub Environment restricted to `main`, with required reviewers if your plan supports them.
- Keep `OA_OWNER_KEY` and `OA_SIGNING_KEYS` somewhere safe besides GitHub: GitHub Secrets cannot be read back.
- Use a content zone that serves nothing else.
- Call the kit by commit SHA only (the template does), and read the kit's release notes before changing that SHA: the
  kit's code runs with your deployment's secrets.
