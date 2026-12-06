// The destructive change gate, against plans in the shape `pulumi preview --json` writes. The base plan
// (tests/fixtures/preview-create.json) is real output of this program and the Cloudflare provider for a first deploy
// (see tests/fixtures/README.md); the dangerous plans change it the way a real one would.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { CloudflareInventory } from '../src/context.ts';
import { checkPlan, formatGate, TYPES, type PreviewJson, type PreviewStep } from '../src/plan.ts';
import { FIXTURES, upstreamContract } from './helpers.ts';

const CREATE_PLAN = JSON.parse(readFileSync(`${FIXTURES}preview-create.json`, 'utf8')) as PreviewJson;
const EMPTY: CloudflareInventory = { workerExists: false, databaseExists: false, dnsRecords: [], routes: [], appRecords: [], appCustomDomains: [] };
const contract = upstreamContract();

function plan(change: (steps: PreviewStep[]) => void): PreviewJson {
  const copy = structuredClone(CREATE_PLAN);
  change(copy.steps!);
  return copy;
}
const stepOf = (steps: PreviewStep[], type: string): PreviewStep => steps.find((s) => s.newState?.type === type)!;

/** The plan of a second deploy with nothing to change: every step `same`, the old state equal to the new. */
function samePlan(): PreviewJson {
  return plan((steps) => steps.forEach((s) => ((s.op = 'same'), (s.oldState = structuredClone(s.newState)))));
}

describe('destructive change gate', () => {
  it('passes the real first-deploy plan on an empty account', () => {
    const result = checkPlan(CREATE_PLAN, EMPTY, contract);
    assert.deepEqual(result.violations, []);
    assert.equal(result.summary.create?.[TYPES.worker], 1);
    assert.equal(result.summary.create?.[TYPES.database], 1);
  });

  it('passes a no-change redeploy and a code update', () => {
    assert.deepEqual(checkPlan(samePlan(), { ...EMPTY, workerExists: true, databaseExists: true }, contract).violations, []);
    const update = plan((steps) => {
      const worker = stepOf(steps, TYPES.worker);
      worker.op = 'update';
      delete worker.newState!.inputs!.migrations;
    });
    assert.deepEqual(checkPlan(update, EMPTY, contract).violations, []);
  });

  it('refuses replacing or deleting the database', () => {
    for (const op of ['replace', 'create-replacement', 'delete-replaced', 'delete']) {
      const result = checkPlan(plan((steps) => ((stepOf(steps, TYPES.database).op = op), (stepOf(steps, TYPES.database).replaceReasons = ['name']))), EMPTY, contract);
      assert.equal(result.violations.length, 1, op);
      assert.match(result.violations[0]!, /would destroy application data/);
    }
  });

  it('refuses replacing or deleting the Worker, and any other deletion', () => {
    assert.match(checkPlan(plan((steps) => (stepOf(steps, TYPES.worker).op = 'replace')), EMPTY, contract).violations[0]!, /would destroy application data/);
    assert.match(checkPlan(plan((steps) => (stepOf(steps, TYPES.dns).op = 'delete')), EMPTY, contract).violations[0]!, /not allowed in a deploy/);
    assert.match(checkPlan(plan((steps) => (stepOf(steps, TYPES.route).op = 'discard')), EMPTY, contract).violations[0]!, /not allowed in a deploy/);
  });

  it('refuses unprotecting a stateful resource', () => {
    const result = checkPlan(plan((steps) => (stepOf(steps, TYPES.database).newState!.protect = false)), EMPTY, contract);
    assert.match(result.violations[0]!, /must stay protected/);
  });

  it('refuses Durable Object class deletion, rename or transfer, and foreign classes', () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ newTag: 'v1', deletedClasses: ['ArtifactObject'] }, /"deletedClasses" is not allowed/],
      [{ newTag: 'v1', renamedClasses: [{ from: 'SiteHubObject', to: 'Hub' }] }, /"renamedClasses" is not allowed/],
      [{ newTag: 'v1', steps: [{ transferredClasses: [{ from: 'A', to: 'B' }] }] }, /step "transferredClasses" is not allowed/],
      [{ newTag: 'v1', newSqliteClasses: ['Intruder'] }, /outside this release's contract/],
      [{ newTag: 'v9', newSqliteClasses: ['ArtifactObject'] }, /not the release's last tag/],
      [{ oldTag: 'v0', newTag: 'v1', newSqliteClasses: ['ArtifactObject'] }, /oldTag "v0" is not a tag/],
    ];
    for (const [migrations, pattern] of cases) {
      const result = checkPlan(plan((steps) => (stepOf(steps, TYPES.worker).newState!.inputs!.migrations = migrations)), EMPTY, contract);
      assert.ok(result.violations.some((v) => pattern.test(v)), `${JSON.stringify(migrations)}: ${result.violations.join('; ')}`);
    }
  });

  it('refuses taking over existing resources on a first deploy', () => {
    const occupied: CloudflareInventory = {
      workerExists: true,
      databaseExists: true,
      dnsRecords: [{ id: 'r1', name: 'www.example-content.net', type: 'CNAME' }],
      routes: [{ id: 'x1', pattern: 'shop.example-content.net/*', script: 'shop' }],
      appRecords: [],
      appCustomDomains: [],
    };
    const { violations } = checkPlan(CREATE_PLAN, occupied, contract);
    assert.equal(violations.length, 4, violations.join('\n'));
    assert.ok(violations.some((v) => /Worker with this name already exists/.test(v)));
    assert.ok(violations.some((v) => /D1 database with this name already exists/.test(v)));
    assert.ok(violations.some((v) => /CNAME www.example-content.net/.test(v)));
    assert.ok(violations.some((v) => /shop.example-content.net/.test(v)));
  });

  it('refuses a Custom Domain over records or a Custom Domain already on the app host name', () => {
    const custom = plan((steps) => {
      steps.push({ op: 'create', urn: 'urn:pulumi:test::open-artifacts::cloudflare:index/workersCustomDomain:WorkersCustomDomain::app-domain', newState: { type: TYPES.customDomain, inputs: { hostname: 'artifacts.example.com' } } });
    });
    assert.deepEqual(checkPlan(custom, EMPTY, contract).violations, []);
    const taken = { ...EMPTY, appRecords: [{ id: 'a', name: 'artifacts.example.com', type: 'CNAME' }], appCustomDomains: [{ id: 'd', hostname: 'artifacts.example.com', service: 'blog' }] };
    const { violations } = checkPlan(custom, taken, contract);
    assert.equal(violations.length, 2, violations.join('\n'));
    assert.ok(violations.some((v) => /already has DNS records \(CNAME artifacts.example.com\)/.test(v)));
    assert.ok(violations.some((v) => /already a Custom Domain of Worker blog/.test(v)));
  });

  it('refuses removing the app host name: deleting the Custom Domain needs a manual operation', () => {
    const removed = plan((steps) => {
      steps.push({ op: 'delete', urn: 'urn:pulumi:test::open-artifacts::cloudflare:index/workersCustomDomain:WorkersCustomDomain::app-domain', oldState: { type: TYPES.customDomain } });
    });
    assert.ok(checkPlan(removed, EMPTY, contract).violations.some((v) => /app-domain .*"delete" is not allowed/.test(v)));
  });

  it('does not count resources this stack already manages as a takeover', () => {
    const managed: CloudflareInventory = { workerExists: true, databaseExists: true, dnsRecords: [{ id: 'ours', name: '*.example-content.net', type: 'AAAA' }], routes: [{ id: 'ours', pattern: '*.example-content.net/*' }], appRecords: [], appCustomDomains: [] };
    assert.deepEqual(checkPlan(samePlan(), managed, contract).violations, []);
  });

  it('refuses resource types the kit does not manage, unknown operations and empty plans', () => {
    const foreign = plan((steps) => steps.push({ op: 'create', urn: 'urn:pulumi:s::open-artifacts::cloudflare:index/r2Bucket:R2Bucket::b', newState: { type: 'cloudflare:index/r2Bucket:R2Bucket' } }));
    assert.match(checkPlan(foreign, EMPTY, contract).violations[0]!, /does not manage/);
    assert.match(checkPlan(plan((steps) => (stepOf(steps, TYPES.cron).op = 'import')), EMPTY, contract).violations[0]!, /"import"/);
    assert.match(checkPlan({}, EMPTY, contract).violations[0]!, /no steps/);
  });

  it('summarises without values', () => {
    const text = formatGate(checkPlan(CREATE_PLAN, EMPTY, contract));
    assert.match(text, /\| create \| `cloudflare:index\/workersScript:WorkersScript` \| 1 \|/);
    assert.ok(!text.includes('100::') && !text.includes('example-content.net') && !text.includes('[secret]'));
  });
});
