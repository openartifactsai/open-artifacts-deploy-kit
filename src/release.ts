// The prepared application release: the product Worker, its WebAssembly modules, the static assets and the runtime
// contract, listed with their SHA-256 in manifest.json. The SHA-256 of manifest.json is the release digest: the build
// job prints it, the deploy job refuses a release whose digest, files or source differ.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { WorkerContract } from './contract.ts';

export const RELEASE_FORMAT = 'open-artifacts-cloudflare-release/v1';
export const MANIFEST_FILE = 'manifest.json';
export const CONTRACT_FILE = 'contract.json';
export const WORKER_DIR = 'worker';
export const ASSETS_DIR = 'assets';

/** What a release was built from: the tag and the commit it pointed at when the build resolved it. */
export interface ApplicationSource {
  repository: string;
  version: string;
  commit: string;
}

/** What deployment.yaml asks for. Without `commit`, the build uses the commit the tag points at when it runs. */
export interface PinnedApplication {
  repository: string;
  version: string;
  commit?: string;
}

export interface ReleaseManifest {
  format: typeof RELEASE_FORMAT;
  source: ApplicationSource;
  /** The version the running Worker reports at /__open-artifacts/health. */
  applicationVersion: string;
  worker: { mainModule: string; wasmModules: string[] };
  /** Every file of the release but manifest.json, by path relative to the release folder, to its SHA-256 (hex). */
  files: Record<string, string>;
}

export interface Release {
  dir: string;
  digest: string;
  manifest: ReleaseManifest;
  contract: WorkerContract;
}

export class ReleaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseError';
  }
}

export function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Every file under a folder, as sorted POSIX paths relative to it. Symbolic links are refused. */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(dir, path).split(sep).join('/'));
      else throw new ReleaseError(`${path} is not a regular file or folder`);
    }
  };
  walk(dir);
  return out.sort();
}

/** The names a bundled ES module exports, from its trailing `export { … }` clause (esbuild's output form). */
export function moduleExports(source: string): string[] {
  const match = /export\s*\{([^}]*)\}\s*;?\s*(\/\/[^\n]*\s*)*$/.exec(source);
  if (!match) return [];
  return match[1]!
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const as = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(part);
      return as ? as[1]! : part;
    });
}

/** The `.wasm` files a module imports by relative path. */
export function wasmImports(source: string): string[] {
  return [...new Set([...source.matchAll(/\bfrom\s*["']\.\/([^"'/]+\.wasm)["']/g)].map((m) => m[1]!))].sort();
}

/**
 * Checks that a Worker module is the product Worker the contract describes: it exports a default handler and every
 * Durable Object class the contract binds, and every WebAssembly module it imports is in the release. The rooms test
 * Worker (dist/rooms, which lets anyone in) exports DevArtifactObject instead and is refused here.
 */
export function checkWorkerModule(source: string, contract: WorkerContract, wasmModules: string[]): void {
  const exported = moduleExports(source);
  const missing = ['default', ...contract.durableObjects.map((d) => d.className)].filter((name) => !exported.includes(name));
  if (missing.length > 0) {
    throw new ReleaseError(`The Worker module does not export ${missing.join(', ')} (exports: ${exported.join(', ') || 'none'}). It is not the product Worker of this contract.`);
  }
  for (const wasm of wasmImports(source)) if (!wasmModules.includes(wasm)) throw new ReleaseError(`The Worker imports ./${wasm}, which is not in the release.`);
}

export function readRelease(dir: string): { manifest: ReleaseManifest; digest: string } {
  const path = join(dir, MANIFEST_FILE);
  if (!existsSync(path)) throw new ReleaseError(`No release at ${dir} (${MANIFEST_FILE} is missing). Run the prepare-release step first.`);
  const bytes = readFileSync(path);
  return { manifest: JSON.parse(bytes.toString('utf8')) as ReleaseManifest, digest: sha256(bytes) };
}

/**
 * Verifies a release folder: its digest when one is expected, its source against the deployment's pinned application,
 * every file's hash, no file missing or extra, and the Worker module. Returns the verified release.
 */
export function verifyRelease(dir: string, expected: { source: PinnedApplication; digest?: string }): Release {
  const { manifest, digest } = readRelease(dir);
  if (expected.digest !== undefined && expected.digest !== digest) {
    throw new ReleaseError(`Release digest mismatch: expected ${expected.digest}, found ${digest}. The release changed after it was built.`);
  }
  if (manifest.format !== RELEASE_FORMAT) throw new ReleaseError(`Unsupported release format ${JSON.stringify(manifest.format)}.`);
  if (typeof manifest.files !== 'object' || manifest.files === null || !Array.isArray(manifest.worker?.wasmModules) || typeof manifest.worker.mainModule !== 'string') {
    throw new ReleaseError('The release manifest is incomplete (files or worker).');
  }
  for (const key of ['repository', 'version', 'commit'] as const) {
    if (key === 'commit' && expected.source.commit === undefined) continue;
    if (manifest.source?.[key] !== expected.source[key]) {
      throw new ReleaseError(`The release was built from ${key} ${JSON.stringify(manifest.source?.[key])}, but deployment.yaml pins ${JSON.stringify(expected.source[key])}.`);
    }
  }
  if (!/^[0-9a-f]{40}$/.test(manifest.source.commit)) throw new ReleaseError('The release manifest names no source commit.');
  if (`v${manifest.applicationVersion}` !== manifest.source.version) {
    throw new ReleaseError(`The release reports application version ${manifest.applicationVersion}, which does not match tag ${manifest.source.version}.`);
  }

  const present = listFiles(dir).filter((f) => f !== MANIFEST_FILE);
  const listed = Object.keys(manifest.files).sort();
  const extra = present.filter((f) => !(f in manifest.files));
  const missing = listed.filter((f) => !present.includes(f));
  if (extra.length > 0 || missing.length > 0) {
    throw new ReleaseError(`Release files differ from its manifest (extra: ${extra.slice(0, 5).join(', ') || 'none'}; missing: ${missing.slice(0, 5).join(', ') || 'none'}).`);
  }
  for (const file of listed) {
    if (sha256(readFileSync(join(dir, file))) !== manifest.files[file]) throw new ReleaseError(`Release file ${file} does not match its SHA-256 in the manifest.`);
  }

  const workerFiles = present.filter((f) => f.startsWith(`${WORKER_DIR}/`)).map((f) => f.slice(WORKER_DIR.length + 1));
  const expectedWorkerFiles = [manifest.worker.mainModule, ...manifest.worker.wasmModules].sort();
  if (JSON.stringify(workerFiles.sort()) !== JSON.stringify(expectedWorkerFiles)) {
    throw new ReleaseError(`The Worker folder must hold exactly ${expectedWorkerFiles.join(', ')}; it holds ${workerFiles.join(', ')}.`);
  }
  if (!statSync(join(dir, ASSETS_DIR)).isDirectory()) throw new ReleaseError('The release has no assets folder.');

  const contract = JSON.parse(readFileSync(join(dir, CONTRACT_FILE), 'utf8')) as WorkerContract;
  if (contract.mainModule !== manifest.worker.mainModule) throw new ReleaseError('The contract and the manifest name different entry modules.');
  checkWorkerModule(readFileSync(join(dir, WORKER_DIR, manifest.worker.mainModule), 'utf8'), contract, manifest.worker.wasmModules);
  return { dir, digest, manifest, contract };
}

/**
 * Reads `git ls-remote --tags <url> refs/tags/<v> refs/tags/<v>^{}` output and returns the commit the tag points at.
 * When deployment.yaml pins a commit, the tag must point at it.
 */
export function resolveTagCommit(lsRemote: string, source: PinnedApplication): string {
  const refs = lsRemote
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t') as [string, string]);
  // An annotated tag lists the tag object and, with ^{}, the commit it points at.
  const tagged = refs.find(([, ref]) => ref === `refs/tags/${source.version}^{}`) ?? refs.find(([, ref]) => ref === `refs/tags/${source.version}`);
  if (!tagged) throw new ReleaseError(`Tag ${source.version} does not exist in ${source.repository}.`);
  const commit = tagged[0];
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new ReleaseError(`Tag ${source.version} resolves to ${JSON.stringify(commit)}, not a commit SHA.`);
  if (source.commit !== undefined && commit !== source.commit) throw new ReleaseError(`Tag ${source.version} points at ${commit}, but deployment.yaml pins ${source.commit}.`);
  return commit;
}

/** Upstream's `engines.node`, in the form `>=X.Y.Z` only: another form fails closed, so a changed requirement is not ignored. */
export function checkNodeVersion(range: string | undefined, current: string): void {
  if (range === undefined) return;
  const match = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range.trim());
  if (!match) throw new ReleaseError(`Upstream requires Node ${range}; this kit understands only ">=X.Y.Z". Check the requirement and update the kit.`);
  const want = [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
  const have = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i]! > want[i]!) return;
    if (have[i]! < want[i]!) throw new ReleaseError(`Upstream requires Node ${range}; this is Node ${current}.`);
  }
}
