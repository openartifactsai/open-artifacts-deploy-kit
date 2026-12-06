// Workflow security: the properties the workflows must keep, read from the YAML the way GitHub reads it. pipeline.yml
// and config-check.yml are reusable workflows that deployment repositories call; validate.yml is the kit's own CI.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { REPO_ROOT } from '../src/config.ts';

const WORKFLOWS = join(REPO_ROOT, '.github/workflows');
const files = readdirSync(WORKFLOWS).filter((f) => f.endsWith('.yml'));
const text = (file: string) => readFileSync(join(WORKFLOWS, file), 'utf8');
const workflow = (file: string) => parse(text(file)) as Record<string, any>;
const ACTION = readFileSync(join(REPO_ROOT, '.github/actions/setup/action.yml'), 'utf8');

/** Every value under `node` whose key is `key`. */
function collect(node: unknown, key: string, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) node.forEach((n) => collect(n, key, out));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) (k === key ? out.push(v) : null, collect(v, key, out));
  return out;
}
const triggers = (wf: Record<string, any>) => Object.keys(typeof wf.on === 'string' ? { [wf.on]: null } : wf.on);
const REUSABLE = ['config-check.yml', 'pipeline.yml'];
type Step = { name?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string>; 'working-directory'?: string };
const stepsOf = (file: string, job: string) => workflow(file).jobs[job].steps as Step[];

describe('workflow security', () => {
  it('has the two reusable workflows and the kit CI', () => {
    assert.deepEqual(files.sort(), ['config-check.yml', 'pipeline.yml', 'validate.yml']);
    for (const file of REUSABLE) assert.deepEqual(triggers(workflow(file)), ['workflow_call'], file);
  });

  it('runs the kit at the commit the caller pinned, never the caller\'s copy', () => {
    for (const file of REUSABLE) {
      for (const [name, job] of Object.entries(workflow(file).jobs as Record<string, { steps: Step[] }>)) {
        const kit = job.steps.find((s) => s.uses?.startsWith('actions/checkout@') && s.with?.path === 'kit');
        assert.ok(kit, `${file}/${name}: checks out the kit`);
        assert.equal(kit.with?.repository, '${{ job.workflow_repository }}', `${file}/${name}`);
        assert.equal(kit.with?.ref, '${{ job.workflow_sha }}', `${file}/${name}`);
        // A local action resolves against the caller's workspace: it must name the kit's checkout.
        for (const step of job.steps) if (step.uses?.startsWith('./')) assert.match(step.uses, /^\.\/kit\//, `${file}/${name}: ${step.uses}`);
        assert.ok(job.steps.indexOf(kit) < job.steps.findIndex((s) => s.uses?.startsWith('./kit/')), `${file}/${name}: kit checked out before use`);
      }
    }
  });

  it('refuses events other than a manual run or a push, before anything with secrets', () => {
    const guard = stepsOf('pipeline.yml', 'build')[0]!;
    assert.equal(guard.env?.EVENT, '${{ github.event_name }}');
    assert.match(guard.run!, /workflow_dispatch\|push\)/);
    assert.match(guard.run!, /\*\) .*exit 1/);
    assert.deepEqual(workflow('pipeline.yml').jobs.deploy.needs, 'build');
  });

  it('never runs untrusted pull request code with secrets', () => {
    for (const file of files) {
      for (const trigger of triggers(workflow(file))) assert.ok(!['pull_request_target', 'workflow_run'].includes(trigger), `${file}: ${trigger}`);
    }
    const validate = text('validate.yml');
    assert.ok(!/secrets\./.test(validate) && !/environment:/.test(validate), 'validate.yml must need no secrets');
  });

  it('pins every third-party action to a full commit SHA', () => {
    for (const [name, source] of [...files.map((f) => [f, text(f)] as const), ['setup/action.yml', ACTION] as const]) {
      for (const uses of collect(parse(source), 'uses') as string[]) {
        if (uses.startsWith('./')) continue;
        assert.match(uses, /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/, `${name}: ${uses}`);
      }
    }
  });

  it('grants the GitHub token read access at most', () => {
    for (const file of files) {
      const wf = workflow(file);
      assert.ok('permissions' in wf, `${file}: top-level permissions`);
      for (const permissions of collect(wf, 'permissions')) {
        assert.ok(typeof permissions === 'object' && permissions !== null, `${file}: permissions must be a map, not ${JSON.stringify(permissions)}`);
        for (const [scope, level] of Object.entries(permissions)) assert.ok(level === 'read' || level === 'none', `${file}: ${scope}: ${String(level)}`);
      }
    }
  });

  it('does not persist the checkout token', () => {
    for (const file of files) {
      for (const step of collect(workflow(file), 'steps').flat() as Record<string, any>[]) {
        if (typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@')) assert.equal(step.with?.['persist-credentials'], false, file);
      }
    }
  });

  it('never destroys, never shows secrets', () => {
    for (const file of files) {
      const source = text(file);
      for (const forbidden of [/pulumi\s+destroy/, /--show-secrets/, /stack\s+export/, /pulumi\s+(stack\s+)?rm\b/, /--target-dependents/]) assert.ok(!forbidden.test(source), `${file}: ${forbidden}`);
    }
  });

  it('builds the release without secrets, and deploys it only after verifying its digest', () => {
    const { jobs } = workflow('pipeline.yml');
    assert.ok(!JSON.stringify(jobs.build).includes('secrets.'), 'the build job must not see secrets');
    assert.equal(jobs.build.environment, undefined);
    assert.deepEqual(jobs.build.permissions, { contents: 'read' });
    const steps = jobs.deploy.steps as { name?: string; run?: string }[];
    const at = (pattern: RegExp) => steps.findIndex((s) => pattern.test(s.run ?? ''));
    assert.ok(at(/verify-release\.ts .*--digest/) !== -1);
    assert.ok(at(/verify-release\.ts/) < at(/preflight\.ts/) && at(/preflight\.ts/) < at(/pulumi preview/) && at(/check-plan\.ts/) < at(/pulumi up/), 'order: verify, preflight, preview, plan check, apply');
    assert.ok(at(/pulumi up/) < at(/smoke-test\.ts/));
  });

  it('gives secrets to steps, never to a whole job or workflow', () => {
    for (const file of files) {
      const wf = workflow(file);
      assert.ok(!JSON.stringify(wf.env ?? {}).includes('secrets.'), `${file}: workflow env`);
      for (const [name, job] of Object.entries((wf.jobs ?? {}) as Record<string, any>)) assert.ok(!JSON.stringify(job.env ?? {}).includes('secrets.'), `${file}: job ${name} env`);
    }
  });

  it('runs one deploy per stack at a time and never cancels a running one', () => {
    const { deploy } = workflow('pipeline.yml').jobs;
    assert.equal(deploy.concurrency['cancel-in-progress'], false);
    assert.match(deploy.concurrency.group, /vars\.PULUMI_STACK/);
    const up = (deploy.steps as { if?: string; run?: string }[]).find((s) => /pulumi up/.test(s.run ?? ''))!;
    assert.equal(up.if, 'inputs.apply', 'preview must not apply');
  });

  it('creates a stack only when a person asks for it on a manual run', () => {
    const select = stepsOf('pipeline.yml', 'deploy').find((s) => /stack select/.test(s.run ?? ''))!;
    assert.match(select.run!, /elif \[ "\$INITIALIZE_STACK" = "true" \]; then\s+pulumi stack init/);
    assert.ok(!/stack select[^\n]*--create/.test(select.run!));
    assert.equal(select.env?.INITIALIZE_STACK, "${{ inputs.initialize_stack && github.event_name == 'workflow_dispatch' }}");
  });

  it('declares every secret it reads, so a caller can pass each by name (secrets: inherit stops at the organization)', () => {
    const declared = workflow('pipeline.yml').on.workflow_call.secrets as Record<string, { required: boolean }>;
    const used = [...new Set([...JSON.stringify(workflow('pipeline.yml').jobs).matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]!))].sort();
    assert.deepEqual(Object.keys(declared).sort(), used);
    assert.deepEqual(Object.keys(declared).filter((k) => declared[k]!.required).sort(), ['CLOUDFLARE_API_TOKEN', 'OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'PULUMI_ACCESS_TOKEN']);
  });

  it('stops first in the deploy job when a required secret arrives empty, without exposing any value', () => {
    const [check] = stepsOf('pipeline.yml', 'deploy');
    assert.match(check!.name ?? '', /secrets arrived/);
    for (const name of ['CLOUDFLARE_API_TOKEN', 'PULUMI_ACCESS_TOKEN', 'OA_SIGNING_KEYS', 'OA_OWNER_KEY']) {
      assert.equal(check!.env?.[`HAS_${name}`], `\${{ secrets.${name} != '' }}`);
      assert.match(check!.run!, new RegExp(name));
    }
    for (const value of Object.values(check!.env ?? {})) assert.match(value, /^\$\{\{ secrets\.[A-Z_]+ != '' \}\}$/, 'only emptiness, never a value');
  });

  it('reads the caller\'s deployment.yaml, not the kit\'s example', () => {
    for (const job of ['build', 'deploy']) assert.equal(workflow('pipeline.yml').jobs[job].env.OA_DEPLOYMENT_FILE, '${{ github.workspace }}/site/deployment.yaml');
  });
});
