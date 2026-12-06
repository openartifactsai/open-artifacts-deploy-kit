// Shared test fixtures. Releases are built here, small but complete, from the real upstream v0.23.0 contract, so their
// hashes are always consistent and a test changes only what it is about.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWranglerContract, type WorkerContract } from '../src/contract.ts';
import type { DeploymentConfig } from '../src/config.ts';
import type { DeployContext } from '../src/context.ts';
import { listFiles, RELEASE_FORMAT, sha256, type ReleaseManifest } from '../src/release.ts';

export const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;
export const UPSTREAM_WRANGLER = readFileSync(join(FIXTURES, 'upstream-v0.23.0/wrangler.jsonc'), 'utf8');
export const UPSTREAM_ROOMS_WRANGLER = readFileSync(join(FIXTURES, 'upstream-v0.23.0/wrangler.rooms.jsonc'), 'utf8');

export const SOURCE = { repository: 'openartifactsai/open-artifacts', version: 'v0.23.0', commit: '985c551ba99cfac6fc1363cec5230aa72c221b58' };

/** The contract of upstream v0.23.0, with the _headers text prepare-release adds. */
export function upstreamContract(): WorkerContract {
  const contract = parseWranglerContract(UPSTREAM_WRANGLER);
  contract.assets.headers = '/_open-artifacts/*\n  X-Content-Type-Options: nosniff\n';
  return contract;
}

/** The tail of the real product bundle (dist/site/worker.js), and of the rooms test Worker (dist/rooms/worker.js). */
export const PRODUCT_WORKER = 'import compiled from "./sheets.wasm";\nvar worker_default = { fetch() {} };\nexport {\n  ArtifactObject,\n  SiteHubObject,\n  worker_default as default\n};\n';
export const ROOMS_WORKER = 'import compiled from "./sheets.wasm";\nvar dev_worker_default = { fetch() {} };\nexport {\n  DevArtifactObject,\n  dev_worker_default as default\n};\n';
/** The smallest valid WebAssembly module: magic and version. */
export const WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

export function tempDir(prefix = 'oa-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Writes a valid release folder and returns its path. */
export function makeRelease(options: { worker?: string; contract?: WorkerContract; source?: typeof SOURCE; applicationVersion?: string } = {}): string {
  const dir = tempDir('oa-release-');
  const contract = options.contract ?? upstreamContract();
  mkdirSync(join(dir, 'worker'), { recursive: true });
  mkdirSync(join(dir, 'assets/_open-artifacts/shell'), { recursive: true });
  writeFileSync(join(dir, 'worker', contract.mainModule), options.worker ?? PRODUCT_WORKER);
  writeFileSync(join(dir, 'worker/sheets.wasm'), WASM);
  writeFileSync(join(dir, 'assets/_open-artifacts/support.js'), 'export {};\n');
  writeFileSync(join(dir, 'assets/_open-artifacts/shell/index.html'), '<!doctype html>\n');
  writeFileSync(join(dir, 'contract.json'), `${JSON.stringify(contract, null, 2)}\n`);
  const manifest: ReleaseManifest = {
    format: RELEASE_FORMAT,
    source: options.source ?? SOURCE,
    applicationVersion: options.applicationVersion ?? '0.23.0',
    worker: { mainModule: contract.mainModule, wasmModules: ['sheets.wasm'] },
    files: Object.fromEntries(listFiles(dir).map((f) => [f, sha256(readFileSync(join(dir, f)))])),
  };
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

export function validConfig(): DeploymentConfig {
  return {
    apiVersion: 'deploy.open-artifacts.ai/v1alpha1',
    application: { ...SOURCE },
    provider: 'cloudflare',
    domains: { content: 'example-content.net' },
    settings: { ownerName: 'Owner', signup: 'invite', publicAccess: false },
    cloudflare: { workerName: 'open-artifacts', databaseName: 'open-artifacts' },
  };
}

export function validContext(overrides: Partial<DeployContext> = {}): DeployContext {
  return {
    accountId: '0123456789abcdef0123456789abcdef',
    accountSubdomain: 'example-account',
    contentZoneId: 'fedcba9876543210fedcba9876543210',
    appZone: null,
    liveMigrationTag: null,
    inventory: { workerExists: false, databaseExists: false, dnsRecords: [], routes: [], appRecords: [], appCustomDomains: [] },
    ...overrides,
  };
}

export const SECRETS_ENV = { OA_SIGNING_KEYS: 'k'.repeat(40), OA_OWNER_KEY: 'o'.repeat(30) };

export function writeYaml(text: string): string {
  const file = join(tempDir('oa-config-'), 'deployment.yaml');
  writeFileSync(file, text);
  return file;
}
