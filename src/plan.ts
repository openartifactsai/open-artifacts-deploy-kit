// The destructive change gate. It reads the JSON of `pulumi preview --json` and refuses a plan that would delete or
// replace anything, unprotect a stateful resource, change Durable Object classes other than by adding SQLite classes,
// or create a resource over one that already exists on the account (taking over a Worker, a database, DNS or routes
// this stack does not manage). Pulumi's `protect` already stops deletes and replacements of the Worker and the
// database at apply time; this gate refuses them before apply, for every resource, independent of that flag.
import type { WorkerContract } from './contract.ts';
import type { CloudflareInventory } from './context.ts';

export const TYPES = {
  stack: 'pulumi:pulumi:Stack',
  provider: 'pulumi:providers:cloudflare',
  database: 'cloudflare:index/d1Database:D1Database',
  worker: 'cloudflare:index/workersScript:WorkersScript',
  workersDev: 'cloudflare:index/workersScriptSubdomain:WorkersScriptSubdomain',
  cron: 'cloudflare:index/workersCronTrigger:WorkersCronTrigger',
  dns: 'cloudflare:index/dnsRecord:DnsRecord',
  route: 'cloudflare:index/workersRoute:WorkersRoute',
  customDomain: 'cloudflare:index/workersCustomDomain:WorkersCustomDomain',
} as const;

/** Resources holding application data: the catalog (D1) and the artifacts (the Worker's Durable Objects). */
const STATEFUL = new Set<string>([TYPES.database, TYPES.worker]);
const KNOWN_TYPES = new Set<string>(Object.values(TYPES));
const SAFE_OPS = new Set(['same', 'create', 'update', 'read', 'refresh']);

interface ResourceState {
  urn?: string;
  type?: string;
  protect?: boolean;
  inputs?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
}

export interface PreviewStep {
  op: string;
  urn: string;
  oldState?: ResourceState;
  newState?: ResourceState;
  replaceReasons?: string[];
}

export interface PreviewJson {
  steps?: PreviewStep[];
}

export interface GateResult {
  violations: string[];
  /** Counts by operation and resource type, without values. */
  summary: Record<string, Record<string, number>>;
}

const typeOf = (step: PreviewStep): string => step.newState?.type ?? step.oldState?.type ?? step.urn.split('::')[2] ?? 'unknown';
const nameOf = (step: PreviewStep): string => step.urn.split('::').at(-1) ?? step.urn;

function checkMigrations(migrations: unknown, contract: WorkerContract, where: string, violations: string[]): void {
  if (migrations === undefined || migrations === null) return;
  if (typeof migrations !== 'object') return void violations.push(`${where}: migrations cannot be inspected (${typeof migrations}); refusing`);
  const m = migrations as Record<string, unknown>;
  const tags = contract.migrations.map((s) => s.tag);
  const classes = new Set(contract.migrations.flatMap((s) => s.newSqliteClasses));
  const allowedKeys = new Set(['newTag', 'oldTag', 'newSqliteClasses', 'steps']);
  for (const key of Object.keys(m)) if (!allowedKeys.has(key)) violations.push(`${where}: Durable Object migration "${key}" is not allowed (only new SQLite classes are)`);
  if (m.newTag !== tags.at(-1)) violations.push(`${where}: migration newTag ${JSON.stringify(m.newTag)} is not the release's last tag ${JSON.stringify(tags.at(-1))}`);
  if (m.oldTag !== undefined && !tags.includes(m.oldTag as string)) violations.push(`${where}: migration oldTag ${JSON.stringify(m.oldTag)} is not a tag of this release`);
  const steps = Array.isArray(m.steps) ? (m.steps as Record<string, unknown>[]) : [{ newSqliteClasses: m.newSqliteClasses }];
  for (const step of steps) {
    for (const key of Object.keys(step)) if (key !== 'newSqliteClasses') violations.push(`${where}: Durable Object migration step "${key}" is not allowed`);
    const created = step.newSqliteClasses;
    if (!Array.isArray(created) || created.some((c) => !classes.has(c as string))) violations.push(`${where}: migration creates classes outside this release's contract`);
  }
}

export function checkPlan(preview: PreviewJson, inventory: CloudflareInventory, contract: WorkerContract): GateResult {
  const steps = preview.steps;
  if (!Array.isArray(steps) || steps.length === 0) return { violations: ['The preview has no steps: it did not run, or its output is not `pulumi preview --json`.'], summary: {} };
  const violations: string[] = [];
  const summary: GateResult['summary'] = {};

  for (const step of steps) {
    const type = typeOf(step);
    const where = `${nameOf(step)} (${type})`;
    (summary[step.op] ??= {})[type] = (summary[step.op]?.[type] ?? 0) + 1;

    if (!KNOWN_TYPES.has(type)) violations.push(`${where}: a resource type this kit does not manage is in the plan`);
    if (!SAFE_OPS.has(step.op)) {
      const reasons = step.replaceReasons?.length ? ` (because of ${step.replaceReasons.join(', ')})` : '';
      violations.push(
        STATEFUL.has(type)
          ? `${where}: "${step.op}"${reasons} would destroy application data; it is never done by a deploy`
          : `${where}: "${step.op}"${reasons} is not allowed in a deploy (deletes and replacements need a manual, reviewed operation)`,
      );
      continue;
    }
    if (STATEFUL.has(type) && step.newState && step.newState.protect !== true) violations.push(`${where}: must stay protected (protect: true)`);
    if (type === TYPES.worker && (step.op === 'create' || step.op === 'update')) checkMigrations(step.newState?.inputs?.migrations, contract, where, violations);

    // A resource the plan creates is not in this stack's state: anything already there is someone else's.
    if (step.op !== 'create') continue;
    if (type === TYPES.worker && inventory.workerExists) violations.push(`${where}: a Worker with this name already exists on the account and this stack does not manage it; it would be overwritten`);
    if (type === TYPES.database && inventory.databaseExists) violations.push(`${where}: a D1 database with this name already exists on the account and this stack does not manage it`);
    if (type === TYPES.dns) {
      const others = inventory.dnsRecords;
      if (others.length > 0) violations.push(`${where}: the content zone already has DNS records under its apex (${others.slice(0, 5).map((r) => `${r.type} ${r.name}`).join(', ')}); the zone must serve nothing else`);
    }
    if (type === TYPES.route) {
      const others = inventory.routes;
      if (others.length > 0) violations.push(`${where}: the content zone already has Worker routes (${others.slice(0, 5).map((r) => r.pattern).join(', ')}); the zone must serve nothing else`);
    }
    if (type === TYPES.customDomain) {
      const records = inventory.appRecords ?? [];
      if (records.length > 0) violations.push(`${where}: the app's host name already has DNS records (${records.map((r) => `${r.type} ${r.name}`).join(', ')}); remove them or pick another name for domains.app`);
      const domains = inventory.appCustomDomains ?? [];
      if (domains.length > 0) violations.push(`${where}: the app's host name is already a Custom Domain of Worker ${domains.map((d) => d.service).join(', ')}; this stack does not manage it`);
    }
  }
  return { violations, summary };
}

/** A Markdown summary of the plan and the gate's verdict, safe to print: types and counts only, no values. */
export function formatGate(result: GateResult): string {
  const lines = ['### Plan check', '', '| Operation | Resource type | Count |', '| --- | --- | --- |'];
  for (const [op, types] of Object.entries(result.summary)) for (const [type, n] of Object.entries(types)) lines.push(`| ${op} | \`${type}\` | ${n} |`);
  lines.push('');
  if (result.violations.length === 0) lines.push('No destructive or unsafe change found.');
  else lines.push(`**Refused** (${result.violations.length}):`, '', ...result.violations.map((v) => `- ${v}`));
  return `${lines.join('\n')}\n`;
}
