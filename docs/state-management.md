# State management

## What the state is

Pulumi records, per stack, which Cloudflare resources it created, their IDs and their last applied settings.
Secret inputs (the `secret_text` bindings) are encrypted in it. It is how a deploy knows to update rather than
create, and the reason a deploy never creates a second database.

It is not application data. The catalog is in D1 and the artifacts are in Durable Object storage on Cloudflare; losing
the state does not lose them, and restoring the state does not restore them.

## Backend

Pulumi Cloud is the default because it needs no setup beyond an access token and gives locking, history and
encryption. Open Artifacts itself does not depend on it.

- State persists across GitHub runners: it lives in the backend, never in Git, the Actions cache or artifacts.
- Pulumi Cloud locks a stack during an update; the workflow's concurrency group also keeps one deploy per stack.
- Secrets are encrypted with the stack's Pulumi Cloud key.

**Another backend** (S3, Azure Blob, Google Cloud Storage, a local folder): set the GitHub Variable
`PULUMI_BACKEND_URL` (for example `s3://my-bucket`). An empty value means Pulumi Cloud. A self-managed backend also
needs a secrets provider: create the stack with `--secrets-provider` (a cloud KMS key, or `passphrase` with
`PULUMI_CONFIG_PASSPHRASE` added to the workflow's step environments). This path has not been run by the workflows;
the backend's own credentials must be added to the steps that call Pulumi.

## Stacks

- `PULUMI_STACK` must be fully qualified: `<organization>/open-artifacts/<stack>`. One stack is one deployment.
- A stack is created only when Deploy runs with `initialize_stack`; otherwise a missing stack fails the run.
- Preflight compares the stack's recorded identity (its `cloudflare` output: account, Worker, database, zone) with the
  configuration and refuses a mismatch, so pointing at another deployment's stack cannot replace its resources.
- A failed deploy never deletes or recreates the stack. Run Deploy again after fixing the cause.

## What not to do

- `pulumi stack export --show-secrets`, `pulumi stack output --show-secrets`: they print secrets in clear text.
- `pulumi stack rm`: the resources stay on Cloudflare, unmanaged, and the next deploy refuses to create over them.
- `pulumi refresh` followed by accepting deletions you did not intend.
- Editing state by hand, except to recover from a documented failure ([recovery.md](recovery.md)).
