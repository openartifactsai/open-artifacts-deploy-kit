// Builds the pinned upstream commit and writes the release folder (.release/ by default): see docs/architecture.md,
// "Application distribution". Runs in a job without cloud credentials; it also strips credential-like variables from
// the environment of every upstream command it runs.
//
//   node scripts/prepare-release.ts [--work .deploy/upstream] [--out .release]
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadDeployment, REPO_ROOT } from '../src/config.ts';
import { parseWranglerContract, type WorkerContract } from '../src/contract.ts';
import {
  ASSETS_DIR,
  checkNodeVersion,
  resolveTagCommit,
  checkWorkerModule,
  CONTRACT_FILE,
  listFiles,
  MANIFEST_FILE,
  RELEASE_FORMAT,
  ReleaseError,
  sha256,
  verifyRelease,
  WORKER_DIR,
  type ReleaseManifest,
} from '../src/release.ts';

const { values } = parseArgs({ options: { work: { type: 'string' }, out: { type: 'string' }, deployment: { type: 'string' } } });
const work = resolve(values.work ?? join(REPO_ROOT, '.deploy/upstream'));
const out = resolve(values.out ?? join(REPO_ROOT, '.release'));
const { application } = loadDeployment(values.deployment, 'template');

/**
 * The environment for upstream commands: no credentials, no OA_* build overrides (OA_BUILD_DIST, OA_PLUGINS_MODULE),
 * and none of the files through which a step changes later steps (GITHUB_ENV, GITHUB_PATH, GITHUB_OUTPUT, …).
 */
function buildEnv(): NodeJS.ProcessEnv {
  const blocked = /^(CLOUDFLARE_|PULUMI_|OA_|ACTIONS_|GH_|GITHUB_TOKEN$|GITHUB_(ENV|PATH|OUTPUT|STATE|STEP_SUMMARY)$|NODE_AUTH_TOKEN$|NPM_TOKEN$)/;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !blocked.test(name)));
}

function run(command: string, args: string[], cwd: string): string {
  console.log(`$ ${command} ${args.join(' ')}   (in ${cwd})`);
  return execFileSync(command, args, { cwd, env: buildEnv(), stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 }).toString();
}

const url = `https://github.com/${application.repository}.git`;

// 1. The commit the tag points at (checked against application.commit when set), then the source at that commit.
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
run('git', ['init', '--quiet'], work);
const lsRemote = run('git', ['ls-remote', '--tags', url, `refs/tags/${application.version}`, `refs/tags/${application.version}^{}`], work);
const commit = resolveTagCommit(lsRemote, application);
if (application.commit === undefined) {
  const notice = `deployment.yaml does not pin application.commit: building ${application.version} at ${commit}, the commit the tag points at now. Set application.commit so that a moved tag cannot change what you deploy.`;
  console.log(process.env.GITHUB_ACTIONS === 'true' ? `::warning title=Unpinned application commit::${notice}` : `Warning: ${notice}`);
}
run('git', ['fetch', '--quiet', '--depth=1', '--no-tags', url, commit], work);
run('git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', 'FETCH_HEAD'], work);
const head = run('git', ['rev-parse', 'HEAD'], work).trim();
if (head !== commit) throw new ReleaseError(`Fetched ${head}, expected ${commit}.`);

// 2. The upstream build, with the upstream lockfiles.
const rootPackage = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8')) as { engines?: { node?: string } };
checkNodeVersion(rootPackage.engines?.node, process.versions.node);
run('npm', ['ci', '--no-audit', '--no-fund'], work);
run('npm', ['run', 'build'], work);
const cloudflareDir = join(work, 'deploy/cloudflare');
run('npm', ['ci', '--no-audit', '--no-fund'], cloudflareDir);
run('npm', ['run', 'build'], cloudflareDir);

// 3. The contract, and the files it names.
const contract: WorkerContract = parseWranglerContract(readFileSync(join(cloudflareDir, 'wrangler.jsonc'), 'utf8'));
const workerSource = join(cloudflareDir, contract.workerDir);
const assetsSource = join(cloudflareDir, contract.assetsDir);
const workerFiles = listFiles(workerSource);
const wasmModules = workerFiles.filter((f) => f.endsWith('.wasm'));
const unexpected = workerFiles.filter((f) => f !== contract.mainModule && !wasmModules.includes(f));
if (!workerFiles.includes(contract.mainModule)) throw new ReleaseError(`The build wrote no ${contract.workerDir}/${contract.mainModule}.`);
if (unexpected.length > 0 || wasmModules.some((f) => f.includes('/'))) {
  throw new ReleaseError(`${contract.workerDir} must hold only ${contract.mainModule} and top-level .wasm modules; it holds ${workerFiles.join(', ')}.`);
}
checkWorkerModule(readFileSync(join(workerSource, contract.mainModule), 'utf8'), contract, wasmModules);

for (const special of ['_redirects', '.assetsignore', '_worker.js']) {
  if (existsSync(join(assetsSource, special))) throw new ReleaseError(`The build's assets hold ${special}, which this kit does not map.`);
}
const headersFile = join(assetsSource, '_headers');
if (existsSync(headersFile)) contract.assets.headers = readFileSync(headersFile, 'utf8');

const applicationVersion = (JSON.parse(readFileSync(join(work, 'packages/host-cloudflare/package.json'), 'utf8')) as { version: string }).version;

// 4. The release folder. _headers goes into the contract: the Cloudflare provider uploads every file of the assets
// folder as an asset, so it must not be in it.
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, WORKER_DIR), { recursive: true });
for (const file of workerFiles) cpSync(join(workerSource, file), join(out, WORKER_DIR, file));
cpSync(assetsSource, join(out, ASSETS_DIR), { recursive: true, filter: (src) => src !== headersFile });
writeFileSync(join(out, CONTRACT_FILE), `${JSON.stringify(contract, null, 2)}\n`);

const files = Object.fromEntries(listFiles(out).map((f) => [f, sha256(readFileSync(join(out, f)))]));
const manifest: ReleaseManifest = {
  format: RELEASE_FORMAT,
  source: { repository: application.repository, version: application.version, commit },
  applicationVersion,
  worker: { mainModule: contract.mainModule, wasmModules },
  files,
};
writeFileSync(join(out, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);

const release = verifyRelease(out, { source: manifest.source });
console.log(`Release ${application.version} (${commit}) prepared in ${out}: ${Object.keys(files).length} files, digest ${release.digest}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `digest=${release.digest}\n`);
