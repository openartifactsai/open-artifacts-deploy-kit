# Upgrades and rollbacks

## Upgrading the application

1. Pick a release tag from [upstream releases](https://github.com/openartifactsai/open-artifacts/releases) and read
   its notes.
2. Find the commit: `git ls-remote https://github.com/openartifactsai/open-artifacts refs/tags/vX.Y.Z 'refs/tags/vX.Y.Z^{}'`
   (for an annotated tag, the `^{}` line is the commit).
3. Set `application.version` and `application.commit` in `deployment.yaml`, commit, run **Preview**, then **Deploy**.

`application.commit` is optional. Without it the build uses whatever commit the tag points at when it runs, so if
upstream ever moves a tag, your next deploy builds the new commit without any change on your side. The run shows a
warning and the summary records the commit built. Pin the commit when you want each deploy to build exactly what you
reviewed.

What happens to data: the Worker keeps its name, so its Durable Objects (every artifact) stay. The catalog's schema
migrates itself on the first request after the deploy; each artifact's object adds the tables it lacks when next used
(upstream behaviour). If the release adds Durable Object classes, the kit sends only the new migration steps.

What can stop it:

- The build refuses a release whose Cloudflare contract has something the kit does not map (a new binding type, a
  new required variable, a deleted or renamed Durable Object class). Update the kit first (a newer kit release),
  or stay on the previous release.
- The plan gate refuses deletions and replacements. An upgrade should produce updates only.

Upstream has not yet run an upgrade over a deployed Cloudflare site (its README, 2026-11-22). Do your first upgrade
with a fresh export of what matters ([recovery.md](recovery.md#backups)).

## Five kinds of rollback

| Kind | Possible? | How |
| --- | --- | --- |
| Application code | Usually | Set the previous version and commit, run Deploy. Works while the newer release made no one-way change (below). |
| Infrastructure settings | Yes | Revert the `deployment.yaml` commit, run Deploy. Names in `cloudflare` cannot change (identity). |
| Catalog (D1) schema | **No** automatic downgrade | The catalog migrates forward on first request. Older code against a newer schema is untested upstream. Restore with D1 Time Travel to before the upgrade if needed: that also discards catalog changes made since. |
| Durable Object migrations | **No** | A Durable Object lifecycle change cannot be rolled back to a version from before it (Cloudflare). The kit refuses to deploy a release that does not know the Worker's live migration tag. |
| Application data | Partly | See [recovery.md](recovery.md). |

## Updating the kit

Your workflows name the kit by commit SHA, with the release in a comment:

```yaml
uses: openartifactsai/open-artifacts-deploy-kit/.github/workflows/pipeline.yml@<commit SHA> # v0.1.0
```

To update, change the SHA (and the comment) in `deploy.yml`, `preview.yml` and `validate.yml` to a newer kit release,
then run Preview. The template's Dependabot configuration proposes these changes as a pull request; whether
Dependabot rewrites a SHA pin together with its version comment has not been verified yet. Read the kit's release
notes first: a change of the configuration format (`apiVersion`) needs an edit of `deployment.yaml` in the same pull
request, and the pull request's Config check validates it against the new kit.

Never point `uses:` at a branch or a moving tag: the kit runs with your Cloudflare and Pulumi credentials, and a SHA
is the only reference that cannot change under you.

## Rotating secrets

A deploy never rotates a secret. To rotate one:

- **`OA_SIGNING_KEYS`**: add the new key first, keep the old one after it (`new,old`), deploy; later remove the old
  one and deploy again. Removing a key at once invalidates page and link tokens signed with it.
- **`OA_OWNER_KEY`**: replace the secret and deploy. The old key stops working.
- **`CLOUDFLARE_API_TOKEN`, `PULUMI_ACCESS_TOKEN`**: create the new token, replace the secret, revoke the old one.

Changing a secret updates the Worker in place (its secret bindings); the plan shows an update of `worker`.

## Deploying on merge (opt-in)

Not enabled by default. To deploy every change of `deployment.yaml` merged to `main`, add to your repository's
`deploy.yml`:

```yaml
on:
  push:
    branches: [main]
    paths: [deployment.yaml]
```

Nothing else changes: on `push`, `initialize_stack` evaluates to false, so a merge never creates a stack. Keep
required reviewers on the `production` environment if you want a person to approve each deploy.

The kit does not set up automatic version bumps (Dependabot or Renovate for `application.version`).
