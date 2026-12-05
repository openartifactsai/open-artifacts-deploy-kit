// Workflow security: the properties the workflows must keep, read from the YAML the way GitHub reads it.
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

describe('workflow security', () => {
  it('has the three workflows and the shared pipeline', () => {
    assert.deepEqual(files.sort(), ['deploy.yml', 'pipeline.yml', 'preview.yml', 'validate.yml']);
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

  it('deploys only by hand, never destroys, never shows secrets', () => {
    assert.deepEqual(triggers(workflow('deploy.yml')), ['workflow_dispatch']);
    assert.deepEqual(triggers(workflow('preview.yml')), ['workflow_dispatch']);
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
    assert.equal(workflow('preview.yml').jobs.preview.with.apply, false);
  });

  it('creates a stack only when asked to', () => {
    const select = (workflow('pipeline.yml').jobs.deploy.steps as { run?: string }[]).find((s) => /stack select/.test(s.run ?? ''))!.run!;
    assert.match(select, /elif \[ "\$INITIALIZE_STACK" = "true" \]; then\s+pulumi stack init/);
    assert.ok(!/stack select[^\n]*--create/.test(select));
    assert.equal(workflow('deploy.yml').on.workflow_dispatch.inputs.initialize_stack.default, false);
  });
});
