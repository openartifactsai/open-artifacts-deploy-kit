import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readAppSecrets, SecretsError } from '../src/secrets.ts';
import { SECRETS_ENV } from './helpers.ts';

describe('application secrets', () => {
  it('reads the required secrets', () => {
    assert.deepEqual(readAppSecrets({ ...SECRETS_ENV }), SECRETS_ENV);
  });

  it('refuses to continue without them: there is no generated default', () => {
    assert.throws(() => readAppSecrets({}), (e: unknown) => e instanceof SecretsError && /OA_SIGNING_KEYS is not set/.test(e.message) && /OA_OWNER_KEY is not set/.test(e.message));
    assert.throws(() => readAppSecrets({ OA_SIGNING_KEYS: '   ', OA_OWNER_KEY: SECRETS_ENV.OA_OWNER_KEY }), /OA_SIGNING_KEYS is not set/);
  });

  it('refuses keys shorter than upstream accepts, without printing them', () => {
    const shortKey = 'short-signing-key-value';
    assert.throws(
      () => readAppSecrets({ OA_SIGNING_KEYS: `${'k'.repeat(40)},${shortKey}`, OA_OWNER_KEY: 'tiny-owner-key' }),
      (e: unknown) => e instanceof SecretsError && !e.message.includes(shortKey) && !e.message.includes('tiny-owner-key') && /at least 32/.test(e.message) && /at least 24/.test(e.message),
    );
  });

  it('requires the owner key only while the owner-key sign-in is on', () => {
    const github = JSON.stringify([{ kind: 'github', clientId: 'id', clientSecret: 'secret' }]);
    assert.deepEqual(readAppSecrets({ OA_SIGNING_KEYS: SECRETS_ENV.OA_SIGNING_KEYS, OA_AUTH: github }), { OA_SIGNING_KEYS: SECRETS_ENV.OA_SIGNING_KEYS, OA_AUTH: github });
    assert.throws(() => readAppSecrets({ OA_SIGNING_KEYS: SECRETS_ENV.OA_SIGNING_KEYS, OA_AUTH: '[{"kind":"owner-key"}]' }), /OA_OWNER_KEY is not set/);
  });

  it('refuses malformed OA_AUTH without echoing it', () => {
    for (const auth of ['{not json', '[]', '{"kind":"owner-key"}', '[{"clientSecret":"hunter2"}]']) {
      assert.throws(() => readAppSecrets({ ...SECRETS_ENV, OA_AUTH: auth }), (e: unknown) => e instanceof SecretsError && !e.message.includes('hunter2'), auth);
    }
  });
});
