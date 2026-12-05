// Which Durable Object migrations an upload must carry. The Workers API treats a migration as a one-time step: an
// upload carries either no migrations, or `old_tag` equal to the Worker's current tag plus only the steps after it.
// The Cloudflare provider in @pulumi/cloudflare 6.24.0 (terraform-provider-cloudflare v5.29.0) re-sends the configured
// migrations on every update, so a code-only update of a Worker at tag v1 fails with 412 / 10079
// (cloudflare/terraform-provider-cloudflare#7498, fixed after v5.29.0). The kit therefore computes the pending steps
// from the live tag, as wrangler does.
import type { MigrationStep } from './contract.ts';

export interface PendingMigrations {
  oldTag?: string;
  newTag: string;
  /** One step: sent in the flat form the provider's acceptance tests cover. Several: sent as `steps`. */
  steps: { newSqliteClasses: string[] }[];
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

/**
 * The migrations to send, given the contract's steps and the Worker's live migration tag (null: no Worker yet, or a
 * Worker without Durable Objects). Undefined: nothing to send.
 */
export function pendingMigrations(steps: MigrationStep[], liveTag: string | null): PendingMigrations | undefined {
  const last = steps.at(-1);
  if (liveTag === null || liveTag === '') {
    if (!last) return undefined;
    return { newTag: last.tag, steps: steps.map((s) => ({ newSqliteClasses: s.newSqliteClasses })) };
  }
  const at = steps.findIndex((s) => s.tag === liveTag);
  if (at === -1) {
    throw new MigrationError(
      `The Worker's live Durable Object migration tag "${liveTag}" is not in this release's migrations (${steps.map((s) => s.tag).join(', ') || 'none'}). ` +
        'This is a downgrade past a migration or a Worker this kit did not create; deploying could orphan Durable Object data, so it is refused.',
    );
  }
  if (at === steps.length - 1) return undefined;
  return { oldTag: liveTag, newTag: last!.tag, steps: steps.slice(at + 1).map((s) => ({ newSqliteClasses: s.newSqliteClasses })) };
}

/** The provider's `migrations` input for pending migrations. */
export function migrationsInput(pending: PendingMigrations | undefined): Record<string, unknown> | undefined {
  if (!pending) return undefined;
  const base = pending.oldTag ? { oldTag: pending.oldTag, newTag: pending.newTag } : { newTag: pending.newTag };
  if (pending.steps.length === 1) return { ...base, newSqliteClasses: pending.steps[0]!.newSqliteClasses };
  return { ...base, steps: pending.steps };
}
