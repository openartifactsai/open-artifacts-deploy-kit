// What preflight (scripts/preflight.ts) found on the Cloudflare account, read-only, before a preview or deploy: the
// facts the Pulumi program needs but cannot know offline, and an inventory of what already exists so the plan gate can
// refuse to take over resources this stack does not manage.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './config.ts';

export const DEFAULT_CONTEXT_FILE = join(REPO_ROOT, '.deploy/context.json');

export interface CloudflareInventory {
  /** A Worker with the configured name exists. */
  workerExists: boolean;
  /** A D1 database with the configured name exists. */
  databaseExists: boolean;
  /** DNS records of the content zone other than at its apex (the wildcard route would capture them). */
  dnsRecords: { id: string; name: string; type: string }[];
  /** Worker routes of the content zone. */
  routes: { id: string; pattern: string; script?: string }[];
}

export interface DeployContext {
  accountId: string;
  /** The account's workers.dev subdomain: the app is at https://<worker>.<subdomain>.workers.dev. */
  accountSubdomain: string;
  contentZoneId: string;
  /** The Worker's current Durable Object migration tag; null when there is no Worker or no migration yet. */
  liveMigrationTag: string | null;
  inventory: CloudflareInventory;
}

export function readDeployContext(file: string = DEFAULT_CONTEXT_FILE): DeployContext {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`No deploy context at ${file}. Run scripts/preflight.ts first (it reads the Cloudflare account).`);
  }
  const context = JSON.parse(text) as DeployContext;
  for (const key of ['accountId', 'accountSubdomain', 'contentZoneId'] as const) {
    if (typeof context[key] !== 'string' || context[key] === '') throw new Error(`The deploy context ${file} has no ${key}.`);
  }
  return context;
}
