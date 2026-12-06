// Preflight and build failure handling: wrong stack, bad credentials, unready accounts, a tag that moved, an
// unsupported Node.js requirement. The Cloudflare API is a fake that answers like the real envelope.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CloudflareApi, type Fetch } from '../src/cloudflare-api.ts';
import { checkStackIdentity, checkStackName, PreflightError, runPreflight } from '../src/preflight.ts';
import { checkNodeVersion, ReleaseError, resolveTagCommit } from '../src/release.ts';
import { SOURCE, validConfig } from './helpers.ts';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const ZONE_ID = 'fedcba9876543210fedcba9876543210';
type Routes = Record<string, { status?: number; body: unknown }>;

function ok(result: unknown) {
  return { body: { success: true, errors: [], result, result_info: { page: 1, per_page: 100, count: Array.isArray(result) ? result.length : 1 } } };
}

function fakeApi(overrides: Routes = {}): { api: CloudflareApi; calls: { url: string; auth: string }[] } {
  const routes: Routes = {
    [`/accounts/${ACCOUNT}/workers/subdomain`]: ok({ subdomain: 'acme' }),
    '/zones': ok([{ id: ZONE_ID, name: 'example-content.net', status: 'active' }]),
    [`/accounts/${ACCOUNT}/workers/scripts`]: ok([{ id: 'unrelated' }]),
    [`/accounts/${ACCOUNT}/d1/database`]: ok([]),
    [`/zones/${ZONE_ID}/dns_records`]: ok([{ id: 'mx', name: 'example-content.net', type: 'MX' }]),
    [`/zones/${ZONE_ID}/workers/routes`]: ok([]),
    ...overrides,
  };
  const calls: { url: string; auth: string }[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization! });
    const parsed = new URL(url);
    const path = parsed.pathname.replace('/client/v4', '');
    // A route keyed with its query (`/zones?name=…`) wins over the bare path.
    const name = parsed.searchParams.get('name') ?? parsed.searchParams.get('hostname');
    const route = (name !== null ? routes[`${path}?${name}`] : undefined) ?? routes[path];
    if (!route) return new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: 'No route' }] }), { status: 404 });
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200 });
  };
  return { api: new CloudflareApi('test-token-value', fetchImpl), calls };
}

const denied = { status: 403, body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }], result: null } };

describe('preflight', () => {
  it('builds the deploy context from a ready account', async () => {
    const { api, calls } = fakeApi();
    const context = await runPreflight(api, validConfig(), ACCOUNT);
    assert.deepEqual(context, {
      accountId: ACCOUNT,
      accountSubdomain: 'acme',
      contentZoneId: ZONE_ID,
      appZone: null,
      liveMigrationTag: null,
      inventory: { workerExists: false, databaseExists: false, dnsRecords: [], routes: [], appRecords: [], appCustomDomains: [] },
    });
    assert.ok(calls.every((c) => c.auth === 'Bearer test-token-value' && c.url.startsWith('https://api.cloudflare.com/client/v4/')));
  });

  it('reports an existing Worker with its live migration tag, and existing records and routes', async () => {
    const { api } = fakeApi({
      [`/accounts/${ACCOUNT}/workers/scripts`]: ok([{ id: 'open-artifacts', migration_tag: 'v1' }]),
      [`/accounts/${ACCOUNT}/d1/database`]: ok([{ uuid: 'u', name: 'open-artifacts' }]),
      [`/zones/${ZONE_ID}/dns_records`]: ok([{ id: 'w', name: 'www.example-content.net', type: 'CNAME' }]),
      [`/zones/${ZONE_ID}/workers/routes`]: ok([{ id: 'r', pattern: '*.example-content.net/*', script: 'open-artifacts' }]),
    });
    const context = await runPreflight(api, validConfig(), ACCOUNT);
    assert.equal(context.liveMigrationTag, 'v1');
    assert.deepEqual(context.inventory, {
      workerExists: true,
      databaseExists: true,
      dnsRecords: [{ id: 'w', name: 'www.example-content.net', type: 'CNAME' }],
      routes: [{ id: 'r', pattern: '*.example-content.net/*', script: 'open-artifacts' }],
      appRecords: [],
      appCustomDomains: [],
    });
  });

  const APP_ZONE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const withApp = (app: string) => ({ ...validConfig(), domains: { content: 'example-content.net', app } });
  const appZoneRoutes = {
    '/zones?artifacts.example.com': ok([]),
    '/zones?example.com': ok([{ id: APP_ZONE, name: 'example.com', status: 'active' }]),
    [`/zones/${APP_ZONE}/dns_records`]: ok([{ id: 'mx', name: 'example.com', type: 'MX' }]),
    [`/accounts/${ACCOUNT}/workers/domains`]: ok([]),
  };

  it('finds the zone that holds the app host name, its parent or its apex', async () => {
    const sub = await runPreflight(fakeApi(appZoneRoutes).api, withApp('artifacts.example.com'), ACCOUNT);
    assert.deepEqual(sub.appZone, { id: APP_ZONE, name: 'example.com' });
    assert.deepEqual([sub.inventory.appRecords, sub.inventory.appCustomDomains], [[], []]);
    const apex = await runPreflight(fakeApi(appZoneRoutes).api, withApp('example.com'), ACCOUNT);
    assert.deepEqual(apex.appZone, { id: APP_ZONE, name: 'example.com' });
  });

  it('reports A, AAAA and CNAME records and Custom Domains on the app host name, not its MX or TXT', async () => {
    const { api } = fakeApi({
      ...appZoneRoutes,
      [`/zones/${APP_ZONE}/dns_records`]: ok([
        { id: 'a', name: 'example.com', type: 'A' },
        { id: 'mx', name: 'example.com', type: 'MX' },
        { id: 'txt', name: 'example.com', type: 'TXT' },
      ]),
      [`/accounts/${ACCOUNT}/workers/domains`]: ok([{ id: 'd', hostname: 'example.com', service: 'blog' }]),
    });
    const context = await runPreflight(api, withApp('example.com'), ACCOUNT);
    assert.deepEqual(context.inventory.appRecords, [{ id: 'a', name: 'example.com', type: 'A' }]);
    assert.deepEqual(context.inventory.appCustomDomains, [{ id: 'd', hostname: 'example.com', service: 'blog' }]);
  });

  it('refuses an app host name no zone of the account holds, or a pending one', async () => {
    await assert.rejects(runPreflight(fakeApi({ ...appZoneRoutes, '/zones?example.com': ok([]) }).api, withApp('artifacts.example.com'), ACCOUNT), /No zone on this Cloudflare account holds artifacts.example.com \(looked for artifacts.example.com, example.com\)/);
    await assert.rejects(runPreflight(fakeApi({ ...appZoneRoutes, '/zones?example.com': ok([{ id: APP_ZONE, name: 'example.com', status: 'pending' }]) }).api, withApp('artifacts.example.com'), ACCOUNT), /example.com is pending/);
  });

  it('needs no workers.dev subdomain when the app has a host name of its own', async () => {
    const context = await runPreflight(fakeApi({ ...appZoneRoutes, [`/accounts/${ACCOUNT}/workers/subdomain`]: { status: 404, body: { success: false, errors: [{ code: 10007, message: 'not found' }] } } }).api, withApp('artifacts.example.com'), ACCOUNT);
    assert.equal(context.accountSubdomain, null);
  });

  it('names the missing token permission on a refusal, without the token', async () => {
    const { api } = fakeApi({ [`/zones/${ZONE_ID}/dns_records`]: denied });
    await assert.rejects(runPreflight(api, validConfig(), ACCOUNT), (e: Error) => /lacks "Zone > DNS > Read"/.test(e.message) && !e.message.includes('test-token-value'));
  });

  it('explains an account without a workers.dev subdomain, a missing zone and a pending zone', async () => {
    await assert.rejects(runPreflight(fakeApi({ [`/accounts/${ACCOUNT}/workers/subdomain`]: { status: 404, body: { success: false, errors: [{ code: 10007, message: 'not found' }] } } }).api, validConfig(), ACCOUNT), /no workers.dev subdomain/);
    await assert.rejects(runPreflight(fakeApi({ '/zones': ok([]) }).api, validConfig(), ACCOUNT), /is not on this Cloudflare account/);
    await assert.rejects(runPreflight(fakeApi({ '/zones': ok([{ id: ZONE_ID, name: 'example-content.net', status: 'pending' }]) }).api, validConfig(), ACCOUNT), /is pending, not active/);
  });

  it('refuses a malformed account ID before calling the API', async () => {
    const { api, calls } = fakeApi();
    await assert.rejects(runPreflight(api, validConfig(), 'my-account'), PreflightError);
    assert.equal(calls.length, 0);
  });
});

describe('stack selection', () => {
  it('requires a fully qualified stack of this project', () => {
    assert.equal(checkStackName('acme/open-artifacts/production'), 'acme/open-artifacts/production');
    assert.throws(() => checkStackName(undefined), /PULUMI_STACK is not set/);
    assert.throws(() => checkStackName('production'), /fully qualified/);
    assert.throws(() => checkStackName('acme/other-project/production'), /names project "other-project"/);
  });

  it("refuses another deployment's stack, and accepts a new one", () => {
    const config = validConfig();
    const mine = { cloudflare: { accountId: ACCOUNT, workerName: 'open-artifacts', databaseName: 'open-artifacts', contentZone: 'example-content.net' } };
    assert.doesNotThrow(() => checkStackIdentity({}, config, ACCOUNT));
    assert.doesNotThrow(() => checkStackIdentity(mine, config, ACCOUNT));
    assert.throws(() => checkStackIdentity({ cloudflare: { ...mine.cloudflare, workerName: 'other-site' } }, config, ACCOUNT), /belongs to another deployment: its workerName is "other-site"/);
    assert.throws(() => checkStackIdentity(mine, config, 'f'.repeat(32)), /accountId/);
  });
});

describe('build checks', () => {
  const annotated = `1111111111111111111111111111111111111111\trefs/tags/v0.23.0\n${SOURCE.commit}\trefs/tags/v0.23.0^{}\n`;

  const { commit: _unpinned, ...tagOnly } = SOURCE;

  it('resolves a tag to its commit (annotated or lightweight), and checks it against a pinned commit', () => {
    assert.equal(resolveTagCommit(annotated, SOURCE), SOURCE.commit);
    assert.equal(resolveTagCommit(`${SOURCE.commit}\trefs/tags/v0.23.0\n`, SOURCE), SOURCE.commit);
  });

  it('without a pinned commit, builds whatever the tag points at, never the annotated tag object', () => {
    assert.equal(resolveTagCommit(annotated, tagOnly), SOURCE.commit);
    assert.equal(resolveTagCommit(`${'2'.repeat(40)}\trefs/tags/v0.23.0\n`, tagOnly), '2'.repeat(40));
  });

  it('refuses a tag that moved away from the pinned commit, or does not exist', () => {
    assert.throws(() => resolveTagCommit(`${'2'.repeat(40)}\trefs/tags/v0.23.0\n`, SOURCE), (e: unknown) => e instanceof ReleaseError && /points at 2{40}/.test(e.message));
    assert.throws(() => resolveTagCommit('', SOURCE), /does not exist/);
    assert.throws(() => resolveTagCommit('', tagOnly), /does not exist/);
  });

  it('checks the upstream Node.js requirement, and fails closed on forms it does not parse', () => {
    assert.doesNotThrow(() => checkNodeVersion('>=22.18', '24.23.0'));
    assert.doesNotThrow(() => checkNodeVersion(undefined, '24.23.0'));
    assert.throws(() => checkNodeVersion('>=22.18', '22.17.1'), /requires Node >=22.18/);
    assert.throws(() => checkNodeVersion('^24', '24.23.0'), /understands only/);
  });
});
