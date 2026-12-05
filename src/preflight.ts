// Preflight: read-only checks against the Cloudflare account and the target stack before any preview. It finds the
// workers.dev subdomain, the content zone, the Worker's live migration tag and what already exists, and refuses a stack
// whose recorded identity is another deployment's.
import type { DeploymentConfig } from './config.ts';
import type { CloudflareApi } from './cloudflare-api.ts';
import { CloudflareApiError } from './cloudflare-api.ts';
import type { DeployContext } from './context.ts';
import { deriveOrigins } from './origins.ts';

export class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreflightError';
  }
}

/** The Pulumi project name in infra/Pulumi.yaml. */
export const PROJECT = 'open-artifacts';

/** A fully qualified stack name, organization/project/stack, so a run never resolves a short name to another org. */
export function checkStackName(stack: string | undefined): string {
  if (!stack) throw new PreflightError('PULUMI_STACK is not set. Set it as a GitHub Variable, such as my-org/open-artifacts/production.');
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(stack);
  if (!match) throw new PreflightError(`PULUMI_STACK "${stack}" must be fully qualified: <organization>/${PROJECT}/<stack>.`);
  if (match[2] !== PROJECT) throw new PreflightError(`PULUMI_STACK "${stack}" names project "${match[2]}"; this program is project "${PROJECT}".`);
  return stack;
}

/**
 * The stack's recorded identity (its `cloudflare` output) must be this deployment's: a mismatch means PULUMI_STACK
 * points at another deployment's stack, where a deploy would replace that deployment's Worker and database.
 * A stack with no outputs yet (new, or its first deploy failed) passes.
 */
export function checkStackIdentity(outputs: Record<string, unknown>, config: DeploymentConfig, accountId: string): void {
  const recorded = outputs.cloudflare as Record<string, unknown> | undefined;
  if (!recorded) return;
  const expected: Record<string, string> = {
    accountId,
    workerName: config.cloudflare.workerName,
    databaseName: config.cloudflare.databaseName,
    contentZone: config.domains.content.zone,
  };
  const differs = Object.entries(expected).filter(([key, value]) => recorded[key] !== value);
  if (differs.length > 0) {
    throw new PreflightError(
      `The stack belongs to another deployment: its ${differs.map(([k]) => `${k} is ${JSON.stringify(recorded[k])}`).join(', ')}, ` +
        `but this configuration has ${differs.map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ')}. ` +
        'Check PULUMI_STACK. Changing these names on a running deployment is not supported (it would replace the Worker or the database).',
    );
  }
}

interface ScriptInfo {
  id: string;
  migration_tag?: string;
}
interface DnsRecordInfo {
  id: string;
  name: string;
  type: string;
}
interface RouteInfo {
  id: string;
  pattern: string;
  script?: string;
}

export async function runPreflight(api: CloudflareApi, config: DeploymentConfig, accountId: string): Promise<DeployContext> {
  if (!/^[0-9a-f]{32}$/.test(accountId)) throw new PreflightError('CLOUDFLARE_ACCOUNT_ID must be a 32-character account ID (Cloudflare dashboard, Account home, Account ID).');
  const account = `/accounts/${accountId}`;
  const zoneName = config.domains.content.zone;

  let accountSubdomain: string;
  try {
    accountSubdomain = (await api.get<{ subdomain: string }>(`${account}/workers/subdomain`, 'Account > Workers Scripts > Read')).result.subdomain;
  } catch (error) {
    if (error instanceof CloudflareApiError && error.status === 404) {
      throw new PreflightError('This account has no workers.dev subdomain yet. Open Workers & Pages in the Cloudflare dashboard once to choose one, then run again.');
    }
    throw error;
  }
  if (!accountSubdomain) throw new PreflightError('This account has no workers.dev subdomain yet. Open Workers & Pages in the Cloudflare dashboard once to choose one.');
  deriveOrigins({ workerName: config.cloudflare.workerName, accountSubdomain, contentZone: zoneName });

  const zones = (await api.get<{ id: string; name: string; status: string }[]>(`/zones?name=${encodeURIComponent(zoneName)}&account.id=${accountId}`, 'Zone > Zone > Read')).result;
  const zone = zones.find((z) => z.name === zoneName);
  if (!zone) throw new PreflightError(`Zone ${zoneName} is not on this Cloudflare account, or the API token cannot read it (it needs Zone > Zone > Read on that zone).`);
  if (zone.status !== 'active') throw new PreflightError(`Zone ${zoneName} is ${zone.status}, not active: finish adding it to Cloudflare (nameservers) first.`);

  const scripts = (await api.get<ScriptInfo[]>(`${account}/workers/scripts`, 'Account > Workers Scripts > Read')).result;
  const script = scripts.find((s) => s.id === config.cloudflare.workerName);

  const databases = await api.list<{ uuid: string; name: string }>(`${account}/d1/database?name=${encodeURIComponent(config.cloudflare.databaseName)}`, 'Account > D1 > Read');
  const records = await api.list<DnsRecordInfo>(`/zones/${zone.id}/dns_records`, 'Zone > DNS > Read', 500);
  const routes = (await api.get<RouteInfo[]>(`/zones/${zone.id}/workers/routes`, 'Zone > Workers Routes > Read')).result;

  return {
    accountId,
    accountSubdomain,
    contentZoneId: zone.id,
    liveMigrationTag: script?.migration_tag || null,
    inventory: {
      workerExists: script !== undefined,
      databaseExists: databases.some((d) => d.name === config.cloudflare.databaseName),
      dnsRecords: records.filter((r) => r.name !== zoneName).map((r) => ({ id: r.id, name: r.name, type: r.type })),
      routes: routes.map((r) => ({ id: r.id, pattern: r.pattern, ...(r.script ? { script: r.script } : {}) })),
    },
  };
}
