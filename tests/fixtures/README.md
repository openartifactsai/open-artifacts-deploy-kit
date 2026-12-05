# Test fixtures

## `upstream-v0.23.0/`

Unmodified copies of `deploy/cloudflare/wrangler.jsonc` and `deploy/cloudflare/wrangler.rooms.jsonc` from
[openartifactsai/open-artifacts](https://github.com/openartifactsai/open-artifacts) at tag `v0.23.0`
(commit `985c551ba99cfac6fc1363cec5230aa72c221b58`), licensed under the Apache License 2.0; upstream's NOTICE is
reproduced beside them. The tests read them to check the contract mapping against the real upstream configuration.
When `deployment.yaml` moves to a new release, add that release's copies and point the tests at them.

## `preview-create.json`

The output of `pulumi preview --json` for a first deploy: this program with the release prepared from upstream
v0.23.0, `@pulumi/cloudflare` 6.24.0, Pulumi CLI 3.279.0, a local file backend and fake account, zone and token values
(a preview of resources that do not exist yet makes no Cloudflare API call). Its `duration` and download diagnostics
were removed. Secret bindings appear as `[secret]`, as in any preview. `npm run test:provider` produces the same
shape from a small fixture release; record this file again the same way when the provider version changes.
