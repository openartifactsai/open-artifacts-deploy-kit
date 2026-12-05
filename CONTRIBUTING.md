# Contributing

Changes to Open Artifacts itself belong in
[openartifactsai/open-artifacts](https://github.com/openartifactsai/open-artifacts).

1. Read `AGENTS.md` (the invariants apply to people too) and `docs/development.md`.
2. `npm ci`, then `npm run check` and, with the Pulumi CLI installed, `npm run test:provider`.
3. Add a test that fails without your change. Safety changes need a negative test: a plan, configuration or release
   the kit must refuse.
4. Say in the pull request what you verified offline and what, if anything, on a live Cloudflare account.

Bumping `@pulumi/pulumi`: also bump `pulumi-version` in `.github/actions/setup/action.yml` (Dependabot does not), and
review the Node.js pin there.

Bumping `@pulumi/cloudflare`: re-run the provider contract tests, re-record `tests/fixtures/preview-create.json`
(`tests/fixtures/README.md`), and check whether the migration workaround in `src/migrations.ts` is still needed.

Moving `examples/deployment.yaml` to a new upstream release: verify the tag's commit, add the release's
`wrangler.jsonc` fixtures, run `node scripts/prepare-release.ts` once, and make the same change in the template
repository.

Releasing the kit: tag the commit (`vX.Y.Z`), write release notes that say whether `deployment.yaml` or the required
Variables and Secrets change, then point the template's three workflows at the new commit SHA.
