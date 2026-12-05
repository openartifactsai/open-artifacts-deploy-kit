import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { ConfigError, EXAMPLE_DEPLOYMENT_FILE, loadDeployment, validateDeployment } from '../src/config.ts';
import { validConfig, writeYaml } from './helpers.ts';

function problemsOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ConfigError, `expected ConfigError, got ${String(error)}`);
    return error.problems;
  }
  assert.fail('expected the configuration to be refused');
}

function withChange(change: (c: Record<string, any>) => void): Record<string, any> {
  const config = structuredClone(validConfig()) as Record<string, any>;
  change(config);
  return config;
}

describe('deployment.yaml', () => {
  it('the committed template passes static validation but is refused for a deploy until its placeholder is replaced', () => {
    const config = loadDeployment(EXAMPLE_DEPLOYMENT_FILE, 'template');
    assert.equal(config.provider, 'cloudflare');
    assert.equal(config.settings.publicAccess, false);
    const problems = problemsOf(() => loadDeployment(EXAMPLE_DEPLOYMENT_FILE, 'deploy'));
    assert.deepEqual(problems, ['domains.content.zone: replace the placeholder before deploying']);
  });

  it('the committed template pins the release tag to a full commit SHA', () => {
    const document = parse(readFileSync(EXAMPLE_DEPLOYMENT_FILE, 'utf8'));
    assert.match(document.application.commit, /^[0-9a-f]{40}$/);
    assert.match(document.application.version, /^v\d+\.\d+\.\d+$/);
  });

  it('accepts a complete configuration for a deploy', () => {
    assert.equal(validateDeployment(validConfig(), 'deploy').domains.content.zone, 'example-content.net');
  });

  it('refuses missing required fields', () => {
    const problems = problemsOf(() => validateDeployment(withChange((c) => delete c.settings.publicAccess), 'deploy'));
    assert.ok(problems.some((p) => p.includes("must have required property 'publicAccess'")), problems.join('\n'));
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => delete c.cloudflare), 'deploy')).length > 0);
  });

  it('refuses unknown fields, including an attempt to put a secret in the file', () => {
    const problems = problemsOf(() => validateDeployment(withChange((c) => (c.settings.signingKeys = 'x'.repeat(40))), 'template'));
    assert.ok(problems.some((p) => p.includes('additional properties') && p.includes('signingKeys')), problems.join('\n'));
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.extra = true)), 'template')).length > 0);
  });

  it('accepts a release tag without a commit: the build then resolves the tag', () => {
    const config = validateDeployment(withChange((c) => delete c.application.commit), 'deploy');
    assert.equal(config.application.commit, undefined);
    assert.equal(config.application.version, 'v0.23.0');
  });

  it('refuses floating versions and malformed commits', () => {
    for (const [field, value] of [
      ['version', 'latest'],
      ['version', 'main'],
      ['version', '0.23.0'],
      ['commit', 'main'],
      ['commit', '985c551b'],
      ['commit', 'HEAD'],
    ] as const) {
      const problems = problemsOf(() => validateDeployment(withChange((c) => (c.application[field] = value)), 'template'));
      assert.ok(problems.some((p) => p.startsWith(`application.${field}`)), `${field}=${value}: ${problems.join('; ')}`);
    }
  });

  it('refuses an unsupported provider or app mode', () => {
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.provider = 'aws')), 'template')).some((p) => p.startsWith('provider')));
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.domains.app.mode = 'custom-domain')), 'template')).some((p) => p.startsWith('domains.app.mode')));
  });

  it('refuses invalid settings values', () => {
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.signup = 'everyone')), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.linkMaxRole = 'owner')), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.publicAccess = 'false')), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.owners = ['not-an-email'])), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.cloudflare.workerName = 'Open_Artifacts')), 'template')).length > 0);
  });

  it('refuses placeholders anywhere for a deploy', () => {
    const problems = problemsOf(() => validateDeployment(withChange((c) => (c.settings.ownerName = '<your name>')), 'deploy'));
    assert.deepEqual(problems, ['settings.ownerName: replace the placeholder before deploying']);
  });

  it('refuses invalid content zones', () => {
    for (const zone of ['https://example.net', 'Example.net', '*.example.net', 'example', 'co.uk', 'github.io', '192.0.2.1', 'example.net/']) {
      assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.domains.content.zone = zone)), 'template')).some((p) => p.startsWith('domains.content.zone')), zone);
    }
    assert.doesNotThrow(() => validateDeployment(withChange((c) => (c.domains.content.zone = 'example-content.co.uk')), 'deploy'));
  });

  it('reports YAML errors and duplicate keys instead of guessing', () => {
    const file = writeYaml('apiVersion: deploy.open-artifacts.ai/v1alpha1\nprovider: cloudflare\nprovider: cloudflare\n');
    assert.ok(problemsOf(() => loadDeployment(file, 'template'))[0]!.startsWith('cannot read'));
  });
});
