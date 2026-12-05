import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deriveOrigins, siteOf } from '../src/origins.ts';
import { applicationVars } from '../src/settings.ts';
import { validConfig } from './helpers.ts';

describe('origin security', () => {
  it('derives a workers.dev app origin and a wildcard content origin on different sites', () => {
    const origins = deriveOrigins({ workerName: 'open-artifacts', accountSubdomain: 'acme', contentZone: 'acme-content.net' });
    assert.deepEqual(origins, { app: 'https://open-artifacts.acme.workers.dev', content: 'https://{id}.acme-content.net' });
    assert.notEqual(siteOf('open-artifacts.acme.workers.dev'), siteOf('art-1.acme-content.net'));
  });

  it('uses the Public Suffix List, private section included, not string suffixes', () => {
    // workers.dev is a private public suffix: each account subdomain is its own site.
    assert.equal(siteOf('open-artifacts.acme.workers.dev'), 'acme.workers.dev');
    assert.equal(siteOf('art-1.example.co.uk'), 'example.co.uk');
    assert.equal(siteOf('art-1.someone.github.io'), 'someone.github.io');
  });

  it('refuses a content zone on the same site as the app', () => {
    assert.throws(() => deriveOrigins({ workerName: 'oa', accountSubdomain: 'acme', contentZone: 'acme.workers.dev' }), /same site/);
  });

  it('refuses invalid zones and app host names', () => {
    assert.throws(() => deriveOrigins({ workerName: 'oa', accountSubdomain: 'acme', contentZone: 'workers.dev' }), /public suffix/);
    assert.throws(() => deriveOrigins({ workerName: 'oa', accountSubdomain: 'acme', contentZone: '*.example.net' }), /not a domain name/);
    assert.throws(() => deriveOrigins({ workerName: 'oa', accountSubdomain: 'bad_name', contentZone: 'example.net' }), /not valid/);
  });

  it('puts {id} exactly once, at the start of the content host', () => {
    const { content } = deriveOrigins({ workerName: 'oa', accountSubdomain: 'acme', contentZone: 'example-content.net' });
    assert.equal(content.split('{id}').length - 1, 1);
    assert.match(content, /^https:\/\/\{id\}\.[a-z0-9.-]+$/);
  });

  it('never sets OA_CONTENT_SAME_SITE, and maps settings to the upstream variables', () => {
    const origins = deriveOrigins({ workerName: 'oa', accountSubdomain: 'acme', contentZone: 'example-content.net' });
    const settings = { ...validConfig().settings, owners: ['a@example.com', 'b@example.com'], linkMaxRole: 'viewer' as const, trashDays: 0 };
    const vars = applicationVars(settings, origins);
    assert.deepEqual(vars, {
      OA_APP_ORIGIN: 'https://oa.acme.workers.dev',
      OA_CONTENT_ORIGIN: 'https://{id}.example-content.net',
      OA_PUBLIC_ACCESS: 'false',
      OA_OWNER_NAME: 'Owner',
      OA_OWNERS: 'a@example.com,b@example.com',
      OA_SIGNUP: 'invite',
      OA_LINK_MAX_ROLE: 'viewer',
      OA_TRASH_DAYS: '0',
    });
    assert.ok(!('OA_CONTENT_SAME_SITE' in vars) && !('OA_ALLOW_HTTP' in vars));
  });
});
