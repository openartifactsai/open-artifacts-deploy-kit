// Checks a deployed site from outside, then writes the deployment summary (stdout and the GitHub step summary).
// Reads the stack's outputs (`pulumi stack output --json`); none of them is secret.
//
//   node scripts/smoke-test.ts --outputs .deploy/stack-outputs.json [--timeout 900]
//
// Checks, each retried until the timeout (a new workers.dev name, DNS record or route can take a while to answer, and a
// new Custom Domain's certificate took five minutes on a live account):
//   1. the app's health check answers 200 with the deployed version (the Worker runs, its settings parse, D1 answers);
//   2. the same health check through a content host (the wildcard DNS record, the route and the certificate work);
//   3. a content host does not serve the app (origin isolation: the Worker refuses app routes there);
//   4. the sign-in page answers 200 on the app origin;
//   5. with an app host name of its own (domains.app), the turned-off workers.dev address no longer serves the app.
import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { outputs: { type: 'string' }, timeout: { type: 'string', default: '900' } } });
if (!values.outputs) {
  console.error('--outputs is required.');
  process.exit(1);
}
const outputs = JSON.parse(readFileSync(values.outputs, 'utf8')) as Record<string, unknown>;
const str = (key: string): string => {
  const value = outputs[key];
  if (typeof value !== 'string' || value === '') throw new Error(`The stack has no "${key}" output.`);
  return value;
};
const appUrl = str('appUrl');
const contentOrigin = str('contentOrigin');
const version = str('applicationVersion');
const commit = str('sourceCommit');
const probeHost = new URL(contentOrigin.replace('{id}', 'oa-smoke-check')).origin;
const disabledWorkersDev = typeof outputs.disabledWorkersDevUrl === 'string' && outputs.disabledWorkersDevUrl !== '' ? outputs.disabledWorkersDevUrl : null;
const deadline = Date.now() + Number(values.timeout) * 1000;

interface Check {
  name: string;
  run: () => Promise<string | null>; // null: passed; otherwise why not (yet)
}

async function healthAt(origin: string): Promise<string | null> {
  const response = await fetch(`${origin}/__open-artifacts/health`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  if (response.status !== 200) return `HTTP ${response.status}`;
  const body = (await response.json()) as { openArtifacts?: number; version?: string };
  if (body.openArtifacts !== 1) return 'not an Open Artifacts health answer';
  if (body.version !== version) return `version ${body.version}, expected ${version}`;
  return null;
}

const checks: Check[] = [
  { name: 'App health check', run: () => healthAt(appUrl) },
  { name: 'Content origin reaches the Worker', run: () => healthAt(probeHost) },
  {
    name: 'Content origin does not serve the app',
    run: async () => {
      const response = await fetch(`${probeHost}/`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
      return response.status >= 200 && response.status < 400 ? `HTTP ${response.status} on ${probeHost}/` : null;
    },
  },
  {
    name: 'Sign-in page',
    run: async () => {
      const response = await fetch(`${appUrl}/auth/sign-in`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
      return response.status === 200 ? null : `HTTP ${response.status}`;
    },
  },
  ...(disabledWorkersDev
    ? [
        {
          name: 'workers.dev address is turned off',
          run: async () => (await healthAt(disabledWorkersDev).catch(() => 'unreachable')) === null ? `the app still answers on ${disabledWorkersDev}` : null,
        },
      ]
    : []),
];

const results: { name: string; problem: string | null }[] = [];
for (const check of checks) {
  let problem: string | null = 'not run';
  for (;;) {
    try {
      problem = await check.run();
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (problem === null || Date.now() > deadline) break;
    console.log(`${check.name}: ${problem}; retrying`);
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  console.log(`${check.name}: ${problem === null ? 'passed' : `FAILED (${problem})`}`);
  results.push({ name: check.name, problem });
}

const passed = results.every((r) => r.problem === null);
const summary = [
  `## Open Artifacts deployment: ${passed ? 'deployed and healthy' : 'deployed, smoke test FAILED'}`,
  '',
  '| | |',
  '| --- | --- |',
  `| Application version | ${version} |`,
  `| Source commit | \`${commit}\` |`,
  `| App URL | ${appUrl} |`,
  `| Content origin | ${contentOrigin} |`,
  `| Pulumi stack | ${process.env.PULUMI_STACK ?? '(unknown)'} |`,
  `| Health check | ${results[0]?.problem === null ? 'passed' : `failed: ${results[0]?.problem}`} |`,
  '',
  ...results.map((r) => `- ${r.problem === null ? 'Passed' : 'Failed'}: ${r.name}${r.problem ? ` (${r.problem})` : ''}`),
  '',
].join('\n');
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
process.exit(passed ? 0 : 1);
