import assert from 'node:assert/strict';
import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ContractError, parseWranglerContract } from '../src/contract.ts';
import { MigrationError, migrationsInput, pendingMigrations } from '../src/migrations.ts';
import { moduleExports, ReleaseError, verifyRelease } from '../src/release.ts';
import { makeRelease, ROOMS_WORKER, SOURCE, UPSTREAM_ROOMS_WRANGLER, UPSTREAM_WRANGLER } from './helpers.ts';

/** The upstream wrangler.jsonc with a top-level change (comments are kept, as upstream has them). */
function upstreamWith(insert: string): string {
  return UPSTREAM_WRANGLER.replace(/\{/, `{\n  ${insert},`);
}

describe('upstream contract', () => {
  it('maps the real v0.23.0 wrangler.jsonc', () => {
    const contract = parseWranglerContract(UPSTREAM_WRANGLER);
    assert.equal(contract.compatibilityDate, '2026-11-01');
    assert.deepEqual(contract.compatibilityFlags, ['nodejs_compat', 'enable_request_signal', 'request_signal_passthrough']);
    assert.equal(contract.mainModule, 'worker.js');
    assert.equal(contract.workerDir, 'dist/site');
    assert.equal(contract.assetsDir, 'dist/assets');
    assert.deepEqual(contract.assets, { binding: 'ASSETS', htmlHandling: 'none', notFoundHandling: 'none', runWorkerFirst: ['/_open-artifacts/shell/index.html'] });
    assert.deepEqual(contract.d1, { binding: 'DB' });
    assert.deepEqual(contract.durableObjects, [
      { binding: 'ROOMS', className: 'ArtifactObject' },
      { binding: 'HUB', className: 'SiteHubObject' },
    ]);
    assert.deepEqual(contract.migrations, [{ tag: 'v1', newSqliteClasses: ['ArtifactObject', 'SiteHubObject'] }]);
    assert.deepEqual(contract.crons, ['17 * * * *']);
  });

  it('refuses the rooms test Worker configuration', () => {
    assert.throws(() => parseWranglerContract(UPSTREAM_ROOMS_WRANGLER), (e: unknown) => e instanceof ContractError && /base_dir|d1_databases/.test(e.message));
  });

  it('fails closed on fields it does not map', () => {
    for (const [insert, pattern] of [
      ['"kv_namespaces": []', /kv_namespaces is not supported/],
      ['"routes": []', /routes is not supported/],
      ['"placement": { "mode": "smart" }', /placement is not supported/],
    ] as const) {
      assert.throws(() => parseWranglerContract(upstreamWith(insert)), pattern);
    }
    assert.throws(() => parseWranglerContract(UPSTREAM_WRANGLER.replace('"OA_CONTENT_ORIGIN"', '"OA_NEW_REQUIREMENT": "x", "OA_CONTENT_ORIGIN"')), /vars.OA_NEW_REQUIREMENT/);
  });

  it('refuses destructive or data-moving Durable Object migrations', () => {
    const deleted = UPSTREAM_WRANGLER.replace('"migrations": [', '"migrations": [{ "tag": "v0", "deleted_classes": ["Old"] }, ');
    assert.throws(() => parseWranglerContract(deleted), /deleted_classes is not supported/);
    const renamed = UPSTREAM_WRANGLER.replace('"new_sqlite_classes": ["ArtifactObject", "SiteHubObject"] }]', '"new_sqlite_classes": ["ArtifactObject", "SiteHubObject"] }, { "tag": "v2", "renamed_classes": [{ "from": "SiteHubObject", "to": "Hub" }] }]');
    assert.throws(() => parseWranglerContract(renamed), /renamed_classes is not supported/);
  });

  it('refuses a bound Durable Object class that no migration creates', () => {
    const unbound = UPSTREAM_WRANGLER.replace('{ "name": "HUB", "class_name": "SiteHubObject" }', '{ "name": "HUB", "class_name": "OtherHub" }');
    assert.throws(() => parseWranglerContract(unbound), /OtherHub \(binding HUB\) is created by no migration/);
  });
});

describe('Durable Object migrations', () => {
  const v1 = [{ tag: 'v1', newSqliteClasses: ['ArtifactObject', 'SiteHubObject'] }];
  const v2 = [...v1, { tag: 'v2', newSqliteClasses: ['Extra'] }];

  it('sends every migration to a new Worker', () => {
    assert.deepEqual(migrationsInput(pendingMigrations(v1, null)), { newTag: 'v1', newSqliteClasses: ['ArtifactObject', 'SiteHubObject'] });
  });

  it('sends nothing when the live tag is current (the provider would re-send v1 and fail with 412)', () => {
    assert.equal(pendingMigrations(v1, 'v1'), undefined);
    assert.equal(migrationsInput(pendingMigrations(v1, 'v1')), undefined);
  });

  it('sends only the pending steps after the live tag, with old_tag', () => {
    assert.deepEqual(migrationsInput(pendingMigrations(v2, 'v1')), { oldTag: 'v1', newTag: 'v2', newSqliteClasses: ['Extra'] });
    assert.deepEqual(migrationsInput(pendingMigrations(v2, null)), { newTag: 'v2', steps: [{ newSqliteClasses: ['ArtifactObject', 'SiteHubObject'] }, { newSqliteClasses: ['Extra'] }] });
  });

  it('refuses a live tag the release does not know (downgrade or foreign Worker)', () => {
    assert.throws(() => pendingMigrations(v1, 'v2'), MigrationError);
    assert.throws(() => pendingMigrations([], 'v1'), MigrationError);
  });
});

describe('release integrity', () => {
  it('verifies a complete release and pins its digest', () => {
    const dir = makeRelease();
    const release = verifyRelease(dir, { source: SOURCE });
    assert.match(release.digest, /^[0-9a-f]{64}$/);
    assert.equal(verifyRelease(dir, { source: SOURCE, digest: release.digest }).digest, release.digest);
  });

  it('refuses a digest mismatch', () => {
    assert.throws(() => verifyRelease(makeRelease(), { source: SOURCE, digest: '0'.repeat(64) }), /digest mismatch/);
  });

  it('refuses a release built from another version or commit than deployment.yaml pins', () => {
    const dir = makeRelease();
    assert.throws(() => verifyRelease(dir, { source: { ...SOURCE, version: 'v0.22.0' } }), /pins "v0.22.0"/);
    assert.throws(() => verifyRelease(dir, { source: { ...SOURCE, commit: 'f'.repeat(40) } }), /commit/);
    assert.throws(() => verifyRelease(makeRelease({ applicationVersion: '0.22.0' }), { source: SOURCE }), /does not match tag/);
  });

  it('accepts any built commit when deployment.yaml pins none, but still requires the manifest to name it', () => {
    const { commit: _unpinned, ...tagOnly } = SOURCE;
    const built = { ...SOURCE, commit: 'a'.repeat(40) };
    assert.equal(verifyRelease(makeRelease({ source: built }), { source: tagOnly }).manifest.source.commit, 'a'.repeat(40));
    assert.throws(() => verifyRelease(makeRelease({ source: { ...SOURCE, version: 'v0.22.0' } }), { source: tagOnly }), /pins "v0.23.0"/);
    assert.throws(() => verifyRelease(makeRelease({ source: { ...SOURCE, commit: 'main' } }), { source: tagOnly }), /names no source commit/);
  });

  it('refuses tampered, missing and extra files', () => {
    const tampered = makeRelease();
    appendFileSync(join(tampered, 'assets/_open-artifacts/support.js'), '// changed\n');
    assert.throws(() => verifyRelease(tampered, { source: SOURCE }), /support.js does not match/);
    const missing = makeRelease();
    rmSync(join(missing, 'worker/sheets.wasm'));
    assert.throws(() => verifyRelease(missing, { source: SOURCE }), /missing: worker\/sheets.wasm/);
    const extra = makeRelease();
    writeFileSync(join(extra, 'assets/_headers'), '/*\n  X: y\n');
    assert.throws(() => verifyRelease(extra, { source: SOURCE }), /extra: assets\/_headers/);
  });

  it('refuses the rooms test Worker in place of the product Worker', () => {
    assert.throws(() => verifyRelease(makeRelease({ worker: ROOMS_WORKER }), { source: SOURCE }), (e: unknown) => e instanceof ReleaseError && /does not export ArtifactObject, SiteHubObject/.test(e.message));
  });

  it('refuses a Worker importing a WebAssembly module the release lacks', () => {
    const worker = 'import other from "./other.wasm";\nexport { ArtifactObject, SiteHubObject, x as default };\n';
    assert.throws(() => verifyRelease(makeRelease({ worker }), { source: SOURCE }), /imports \.\/other\.wasm/);
  });

  it('reads the export clause esbuild writes', () => {
    assert.deepEqual(moduleExports('var a;\nexport {\n  ArtifactObject,\n  SiteHubObject,\n  worker_default as default\n};\n'), ['ArtifactObject', 'SiteHubObject', 'default']);
    assert.deepEqual(moduleExports('export default {}'), []);
  });
});
