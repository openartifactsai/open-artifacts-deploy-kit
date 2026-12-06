// Read-only checks before a preview or a deploy; writes .deploy/context.json for the Pulumi program and the plan gate.
// Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and PULUMI_STACK in the environment (not the application secrets:
// the Pulumi program checks those), and
// the stack's current outputs (`pulumi stack output --json`, `{}` for a new stack) in --stack-outputs.
//
//   node scripts/preflight.ts --stack-outputs .deploy/stack-outputs.json
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { CloudflareApi } from '../src/cloudflare-api.ts';
import { loadDeployment } from '../src/config.ts';
import { DEFAULT_CONTEXT_FILE } from '../src/context.ts';
import { deriveOrigins } from '../src/origins.ts';
import { checkStackIdentity, checkStackName, runPreflight } from '../src/preflight.ts';

const { values } = parseArgs({ options: { 'stack-outputs': { type: 'string' }, out: { type: 'string' } } });
try {
  const config = loadDeployment(undefined, 'deploy');
  const stack = checkStackName(process.env.PULUMI_STACK);
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is not set.');
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID ?? '').trim();
  if (!values['stack-outputs']) throw new Error('--stack-outputs is required (the JSON of `pulumi stack output --json`).');
  checkStackIdentity(JSON.parse(readFileSync(values['stack-outputs'], 'utf8')) as Record<string, unknown>, config, accountId);

  const context = await runPreflight(new CloudflareApi(token), config, accountId);
  const out = values.out ?? DEFAULT_CONTEXT_FILE;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(context, null, 2)}\n`);
  const origins = deriveOrigins({ workerName: config.cloudflare.workerName, accountSubdomain: context.accountSubdomain, contentZone: config.domains.content, appHostname: config.domains.app });
  console.log(`Preflight passed for stack ${stack}.`);
  console.log(`  App origin:      ${origins.app}${context.appZone ? ` (Custom Domain on zone ${context.appZone.name}; workers.dev turned off)` : ''}`);
  console.log(`  Content origin:  ${origins.content}`);
  console.log(`  Worker:          ${context.inventory.workerExists ? `exists (migration tag ${context.liveMigrationTag ?? 'none'})` : 'not created yet'}`);
  console.log(`  Database:        ${context.inventory.databaseExists ? 'exists' : 'not created yet'}`);
  console.log(`  Content zone records under the apex: ${context.inventory.dnsRecords.length}; Worker routes: ${context.inventory.routes.length}`);
  if (context.appZone) console.log(`  App host name: ${context.inventory.appRecords.length} conflicting DNS records, ${context.inventory.appCustomDomains.length} Custom Domains`);
} catch (error) {
  console.error(`Preflight failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
