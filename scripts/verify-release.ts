// Verifies a prepared release against deployment.yaml and, when given, the digest the build job printed.
//
//   node scripts/verify-release.ts [--dir .release] [--digest <sha256>] [--deployment deployment.yaml]
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadDeployment, REPO_ROOT } from '../src/config.ts';
import { verifyRelease } from '../src/release.ts';

const { values } = parseArgs({ options: { dir: { type: 'string' }, digest: { type: 'string' }, deployment: { type: 'string' } } });
if (values.digest !== undefined && !/^[0-9a-f]{64}$/.test(values.digest)) {
  console.error('--digest must be a SHA-256 in hex (the build job did not produce one?).');
  process.exit(1);
}
const config = loadDeployment(values.deployment, 'deploy');
const release = verifyRelease(values.dir ?? join(REPO_ROOT, '.release'), { source: config.application, ...(values.digest ? { digest: values.digest } : {}) });
console.log(`Release verified: ${release.manifest.source.repository} ${release.manifest.source.version} (${release.manifest.source.commit}), ${Object.keys(release.manifest.files).length} files, digest ${release.digest}.`);
