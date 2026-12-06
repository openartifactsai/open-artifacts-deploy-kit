// Provider contract tests: the real Pulumi engine and Cloudflare provider plan this program, offline. They use a local
// file backend in a temporary folder and fake account, zone and token values. A preview of resources that do not
// exist yet calls no Cloudflare API, so this checks the program against the provider's real schema, validators and
// replacement rules without an account. It cannot show what the Cloudflare API does on apply: that is the live
// acceptance runbook's job (docs/development.md).
//
// Needs the Pulumi CLI on PATH; the provider plugin is downloaded on first use. Run with `npm run test:provider`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { REPO_ROOT } from '../../src/config.ts';
import { checkPlan, TYPES, type PreviewJson } from '../../src/plan.ts';
import { makeRelease, SECRETS_ENV, tempDir, upstreamContract, validContext } from '../helpers.ts';

const work = tempDir('oa-provider-');
const stack = 'contract';
const deploymentFile = join(work, 'deployment.yaml');
const contextFile = join(work, 'context.json');
const release = makeRelease();
const context = validContext();

// Only what the test needs: no real credentials or backend from the caller's environment reach the CLI.
const inherited = Object.fromEntries(['PATH', 'HOME', 'PULUMI_HOME', 'TMPDIR'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
const env: NodeJS.ProcessEnv = {
  ...inherited,
  PULUMI_BACKEND_URL: `file://${join(work, 'state')}`,
  PULUMI_CONFIG_PASSPHRASE: 'provider-contract-test',
  PULUMI_SKIP_UPDATE_CHECK: '1',
  CLOUDFLARE_API_TOKEN: '0'.repeat(40),
  OA_DEPLOYMENT_FILE: deploymentFile,
  OA_RELEASE_DIR: release,
  OA_DEPLOY_CONTEXT: contextFile,
  ...SECRETS_ENV,
};

function pulumi(args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  const result = spawnSync('pulumi', [...args, '--non-interactive'], { cwd: join(REPO_ROOT, 'infra'), env: { ...env, ...extraEnv }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(`Cannot run the Pulumi CLI (${result.error.message}). Install it: https://www.pulumi.com/docs/install/`);
  return result;
}

function preview(extraEnv: NodeJS.ProcessEnv = {}): { status: number | null; plan: PreviewJson; stderr: string; raw: string } {
  const result = pulumi(['preview', '--json', '--stack', stack], extraEnv);
  return { status: result.status, plan: JSON.parse(result.stdout) as PreviewJson, stderr: result.stderr, raw: result.stdout };
}

const deploymentYaml = readFileSync(join(REPO_ROOT, 'examples/deployment.yaml'), 'utf8').replace('"<your-content-zone>"', 'example-content.net');

before(() => {
  mkdirSync(join(work, 'state'));
  writeFileSync(deploymentFile, deploymentYaml);
  writeFileSync(contextFile, JSON.stringify(context));
  const init = pulumi(['stack', 'init', stack]);
  assert.equal(init.status, 0, init.stderr);
});

// `pulumi stack init` with a passphrase backend writes infra/Pulumi.<stack>.yaml (its encryption salt).
after(() => rmSync(join(REPO_ROOT, 'infra', `Pulumi.${stack}.yaml`), { force: true }));

describe('Cloudflare provider contract (offline)', () => {
  it('plans a first deploy the provider accepts, with protection and no secret in the plan', () => {
    const { status, plan, stderr, raw } = preview();
    assert.equal(status, 0, stderr + raw.slice(0, 2000));
    const types = plan.steps!.map((s) => `${s.op} ${s.newState?.type}`).sort();
    assert.deepEqual(types, [
      `create ${TYPES.cron}`,
      `create ${TYPES.database}`,
      `create ${TYPES.dns}`,
      `create ${TYPES.worker}`,
      `create ${TYPES.workersDev}`,
      `create ${TYPES.route}`,
      `create ${TYPES.stack}`,
    ].sort());
    for (const type of [TYPES.database, TYPES.worker]) assert.equal(plan.steps!.find((s) => s.newState?.type === type)!.newState!.protect, true, type);
    const worker = plan.steps!.find((s) => s.newState?.type === TYPES.worker)!.newState!.inputs!;
    assert.deepEqual(worker.migrations, { newTag: 'v1', newSqliteClasses: ['ArtifactObject', 'SiteHubObject'] });
    assert.equal(worker.bindings, '[secret]');
    assert.ok(!raw.includes(SECRETS_ENV.OA_SIGNING_KEYS) && !raw.includes(SECRETS_ENV.OA_OWNER_KEY), 'a secret is in the preview output');
    assert.deepEqual(checkPlan(plan, context.inventory, upstreamContract()).violations, []);
  });

  it('plans an app on a Custom Domain of its own zone, with workers.dev turned off', () => {
    const withApp = join(work, 'with-app.yaml');
    writeFileSync(withApp, deploymentYaml.replace('  # app: artifacts.example.com', '  app: artifacts.example.com'));
    const appContext = { ...context, appZone: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'example.com' } };
    const appContextFile = join(work, 'context-app.json');
    writeFileSync(appContextFile, JSON.stringify(appContext));
    const { status, plan, stderr, raw } = preview({ OA_DEPLOYMENT_FILE: withApp, OA_DEPLOY_CONTEXT: appContextFile });
    assert.equal(status, 0, stderr + raw.slice(0, 2000));
    const domain = plan.steps!.find((s) => s.newState?.type === TYPES.customDomain);
    assert.equal(domain?.op, 'create');
    assert.equal(domain!.newState!.inputs!.hostname, 'artifacts.example.com');
    assert.equal(domain!.newState!.inputs!.zoneId, appContext.appZone.id);
    assert.equal(plan.steps!.find((s) => s.newState?.type === TYPES.workersDev)!.newState!.inputs!.enabled, false);
    assert.deepEqual(checkPlan(plan, appContext.inventory, upstreamContract()).violations, []);
  });

  it('refuses to rename the database: the provider replaces it, protect stops the preview, the gate refuses the plan', () => {
    // A stack that already manages the database, as after a first deploy.
    const exported = JSON.parse(pulumi(['stack', 'export', '--stack', stack]).stdout);
    const stackUrn = `urn:pulumi:${stack}::open-artifacts::pulumi:pulumi:Stack::open-artifacts-${stack}`;
    const providerUrn = `urn:pulumi:${stack}::open-artifacts::pulumi:providers:cloudflare::default_6_24_0`;
    const providerId = '00000000-0000-0000-0000-000000000001';
    const dbId = '11111111-2222-3333-4444-555555555555';
    const dbInputs = { accountId: context.accountId, name: 'open-artifacts' };
    exported.deployment.resources = [
      { urn: stackUrn, custom: false, type: TYPES.stack },
      { urn: providerUrn, custom: true, id: providerId, type: TYPES.provider, inputs: { version: '6.24.0' }, outputs: { version: '6.24.0' }, parent: stackUrn },
      {
        urn: `urn:pulumi:${stack}::open-artifacts::${TYPES.database}::database`,
        custom: true,
        id: dbId,
        type: TYPES.database,
        inputs: dbInputs,
        outputs: { ...dbInputs, id: dbId, uuid: dbId },
        parent: stackUrn,
        provider: `${providerUrn}::${providerId}`,
        protect: true,
      },
    ];
    const stateFile = join(work, 'state.json');
    writeFileSync(stateFile, JSON.stringify(exported));
    assert.equal(pulumi(['stack', 'import', '--stack', stack, '--file', stateFile]).status, 0);

    const renamed = join(work, 'renamed.yaml');
    writeFileSync(renamed, deploymentYaml.replace('databaseName: open-artifacts', 'databaseName: renamed-database'));
    const { status, plan, raw } = preview({ OA_DEPLOYMENT_FILE: renamed });
    assert.notEqual(status, 0, 'the engine must refuse to replace a protected resource');
    assert.match(raw, /currently marked for protection/);
    const database = plan.steps!.find((s) => s.urn.endsWith('::database'))!;
    assert.equal(database.op, 'replace');
    assert.deepEqual(database.replaceReasons, ['name']);
    const { violations } = checkPlan(plan, context.inventory, upstreamContract());
    assert.ok(violations.some((v) => /database.*"replace" \(because of name\) would destroy application data/.test(v)), violations.join('\n'));
  });
});
