// The Cloudflare resources of one deployment (docs/cloudflare.md). The Worker and the D1 database hold the data:
// both are protected, so Pulumi refuses to delete or replace them, and the plan gate (src/plan.ts) refuses any plan
// that tries.
import { join, relative } from 'node:path';
import * as cloudflare from '@pulumi/cloudflare';
import * as pulumi from '@pulumi/pulumi';
import type { DeploymentConfig } from '../src/config.ts';
import type { DeployContext } from '../src/context.ts';
import { migrationsInput, pendingMigrations } from '../src/migrations.ts';
import { deriveOrigins, workersDevHost } from '../src/origins.ts';
import { ASSETS_DIR, WORKER_DIR, type Release } from '../src/release.ts';
import type { AppSecrets } from '../src/secrets.ts';
import { applicationVars } from '../src/settings.ts';

export interface CloudflareDeploymentInput {
  config: DeploymentConfig;
  release: Release;
  context: DeployContext;
  secrets: AppSecrets;
}

/** Stack outputs. None is secret; preflight reads the `cloudflare` group to check it is deploying to the right stack. */
export interface DeploymentOutputs {
  appUrl: pulumi.Output<string>;
  contentOrigin: pulumi.Output<string>;
  healthCheckUrl: pulumi.Output<string>;
  /** The workers.dev address, turned off because the app has a host name of its own; null otherwise. */
  disabledWorkersDevUrl: string | null;
  applicationVersion: string;
  sourceCommit: string;
  releaseDigest: string;
  provider: 'cloudflare';
  cloudflare: {
    accountId: string;
    workerName: pulumi.Output<string>;
    databaseName: pulumi.Output<string>;
    databaseId: pulumi.Output<string>;
    contentZone: string;
    contentZoneId: string;
    appHostname: string | null;
    migrationTag: string | null;
  };
}

/** A release path as the provider sees it: relative to the program's folder, so state does not change by runner path. */
function releasePath(release: Release, ...parts: string[]): string {
  return relative(process.cwd(), join(release.dir, ...parts));
}

export function deployCloudflare({ config, release, context, secrets }: CloudflareDeploymentInput): DeploymentOutputs {
  const { contract, manifest } = release;
  const { accountId } = context;
  const zone = config.domains.content;
  const appHostname = config.domains.app;
  const origins = deriveOrigins({ workerName: config.cloudflare.workerName, accountSubdomain: context.accountSubdomain, contentZone: zone, appHostname });
  if (appHostname !== undefined && !context.appZone) throw new Error('domains.app is set but the deploy context has no app zone: run preflight again.');

  const database = new cloudflare.D1Database('database', { accountId, name: config.cloudflare.databaseName }, { protect: true });

  const vars = applicationVars(config.settings, origins);
  const bindings: cloudflare.types.input.WorkersScriptBinding[] = [
    { type: 'd1', name: contract.d1.binding, id: database.uuid },
    ...contract.durableObjects.map((d) => ({ type: 'durable_object_namespace', name: d.binding, className: d.className })),
    { type: 'assets', name: contract.assets.binding },
    ...Object.entries(vars).map(([name, text]) => ({ type: 'plain_text', name, text })),
    ...Object.entries(secrets).map(([name, text]) => ({ type: 'secret_text', name, text: pulumi.secret(text as string) })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const workerFile = (name: string) => releasePath(release, WORKER_DIR, name);

  const worker = new cloudflare.WorkersScript(
    'worker',
    {
      accountId,
      scriptName: config.cloudflare.workerName,
      mainModule: contract.mainModule,
      contentFile: workerFile(contract.mainModule),
      contentSha256: manifest.files[`${WORKER_DIR}/${contract.mainModule}`]!,
      // An additional module's hash is computed by the provider (its contentSha256 is read-only).
      files: Object.fromEntries(manifest.worker.wasmModules.map((name) => [name, { contentFile: workerFile(name), contentType: 'application/wasm' }])),
      compatibilityDate: contract.compatibilityDate,
      compatibilityFlags: contract.compatibilityFlags,
      assets: {
        directory: releasePath(release, ASSETS_DIR),
        config: {
          htmlHandling: contract.assets.htmlHandling,
          notFoundHandling: contract.assets.notFoundHandling,
          runWorkerFirst: contract.assets.runWorkerFirst,
          ...(contract.assets.headers !== undefined ? { headers: contract.assets.headers } : {}),
        },
      },
      bindings,
      migrations: migrationsInput(pendingMigrations(contract.migrations, context.liveMigrationTag)),
    },
    { protect: true, dependsOn: [database] },
  );

  // The workers.dev address, without preview URLs: the app's address, or turned off when the app has a host name of its
  // own, so the site answers only on its own origins. Turning it off is an update of this resource, never a delete.
  const workersDev = new cloudflare.WorkersScriptSubdomain('workers-dev', { accountId, scriptName: worker.scriptName, enabled: appHostname === undefined, previewsEnabled: false });

  // The app on a host name of its own: a Custom Domain (Cloudflare makes its DNS record and certificate).
  const appDomain =
    appHostname !== undefined
      ? new cloudflare.WorkersCustomDomain('app-domain', { accountId, hostname: appHostname, service: worker.scriptName, zoneId: context.appZone!.id })
      : undefined;

  if (contract.crons.length > 0) {
    new cloudflare.WorkersCronTrigger('schedules', { accountId, scriptName: worker.scriptName, schedules: contract.crons.map((cron) => ({ cron })) });
  }

  // The content origin: every subdomain of the content zone goes to the Worker. The proxied record only makes the names
  // resolve; with a route in front, its address (the discard prefix 100::) is never contacted.
  const dns = new cloudflare.DnsRecord('content-wildcard', {
    zoneId: context.contentZoneId,
    name: `*.${zone}`,
    type: 'AAAA',
    content: '100::',
    proxied: true,
    ttl: 1,
    comment: 'Open Artifacts content origin, managed by Pulumi',
  });
  new cloudflare.WorkersRoute('content-route', { zoneId: context.contentZoneId, pattern: `*.${zone}/*`, script: worker.scriptName }, { dependsOn: [dns] });

  const ready = pulumi.all([workersDev.id, dns.id, ...(appDomain ? [appDomain.id] : [])]);
  // With a host name of its own, the workers.dev address the smoke test expects to be off.
  const workersDevUrl = appHostname !== undefined && context.accountSubdomain ? `https://${workersDevHost(config.cloudflare.workerName, context.accountSubdomain)}` : null;
  return {
    appUrl: ready.apply(() => origins.app),
    contentOrigin: ready.apply(() => origins.content),
    healthCheckUrl: ready.apply(() => `${origins.app}/__open-artifacts/health`),
    disabledWorkersDevUrl: workersDevUrl,
    applicationVersion: manifest.applicationVersion,
    sourceCommit: manifest.source.commit,
    releaseDigest: release.digest,
    provider: 'cloudflare',
    cloudflare: {
      accountId,
      workerName: worker.scriptName,
      databaseName: database.name,
      databaseId: database.uuid,
      contentZone: zone,
      contentZoneId: context.contentZoneId,
      appHostname: appHostname ?? null,
      migrationTag: contract.migrations.at(-1)?.tag ?? null,
    },
  };
}
