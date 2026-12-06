// The Pulumi program. Its inputs, all checked before any resource is declared:
//   deployment.yaml          the configuration (OA_DEPLOYMENT_FILE overrides the path)
//   .release/                the prepared, verified application release (OA_RELEASE_DIR; OA_RELEASE_DIGEST pins it)
//   .deploy/context.json     what preflight read from the Cloudflare account (OA_DEPLOY_CONTEXT)
//   OA_SIGNING_KEYS, OA_OWNER_KEY, OA_AUTH   the application secrets
// The Cloudflare provider reads CLOUDFLARE_API_TOKEN from the environment.
import { join } from 'node:path';
import { loadDeployment, REPO_ROOT } from '../src/config.ts';
import { readDeployContext } from '../src/context.ts';
import { verifyRelease } from '../src/release.ts';
import { readAppSecrets } from '../src/secrets.ts';
import { deployCloudflare } from './cloudflare.ts';

const config = loadDeployment(undefined, 'deploy');
const release = verifyRelease(process.env.OA_RELEASE_DIR || join(REPO_ROOT, '.release'), {
  source: config.application,
  ...(process.env.OA_RELEASE_DIGEST ? { digest: process.env.OA_RELEASE_DIGEST } : {}),
});
const context = readDeployContext(process.env.OA_DEPLOY_CONTEXT || undefined);
const outputs = deployCloudflare({ config, release, context, secrets: readAppSecrets() });

export const appUrl = outputs.appUrl;
export const contentOrigin = outputs.contentOrigin;
export const healthCheckUrl = outputs.healthCheckUrl;
export const disabledWorkersDevUrl = outputs.disabledWorkersDevUrl;
export const applicationVersion = outputs.applicationVersion;
export const sourceCommit = outputs.sourceCommit;
export const releaseDigest = outputs.releaseDigest;
export const provider = outputs.provider;
export const cloudflare = outputs.cloudflare;
