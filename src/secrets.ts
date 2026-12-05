// The application secrets, read from the environment (GitHub Secrets in the workflows). They are checked for presence
// and shape only; their values never appear in a message, an output or a file this kit writes.
export interface AppSecrets {
  OA_SIGNING_KEYS: string;
  OA_OWNER_KEY?: string;
  OA_AUTH?: string;
}

/** Upstream minimums (packages/host/src/core/config.ts). */
const MIN_SIGNING_KEY_LENGTH = 32;
const MIN_OWNER_KEY_LENGTH = 24;

export class SecretsError extends Error {
  constructor(problems: string[]) {
    super(`Application secrets are missing or invalid (values are never printed):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'SecretsError';
  }
}

function present(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value.trim() === '' ? undefined : value.trim();
}

/** Whether the sign-in methods include the owner key: the upstream default when OA_AUTH is unset. */
function usesOwnerKey(auth: unknown[] | undefined): boolean {
  return auth === undefined || auth.some((entry) => (entry as { kind?: unknown }).kind === 'owner-key');
}

export function readAppSecrets(env: NodeJS.ProcessEnv = process.env): AppSecrets {
  const problems: string[] = [];
  const signingKeys = present(env, 'OA_SIGNING_KEYS');
  if (!signingKeys) problems.push('OA_SIGNING_KEYS is not set: one or more random keys of at least 32 characters, comma-separated');
  else {
    const keys = signingKeys.split(',').map((k) => k.trim()).filter(Boolean);
    if (keys.length === 0 || keys.some((k) => k.length < MIN_SIGNING_KEY_LENGTH)) problems.push(`OA_SIGNING_KEYS: every key must be at least ${MIN_SIGNING_KEY_LENGTH} characters`);
  }

  const authText = present(env, 'OA_AUTH');
  let auth: unknown[] | undefined;
  if (authText !== undefined) {
    try {
      const parsed: unknown = JSON.parse(authText);
      if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((e) => typeof e !== 'object' || e === null || typeof (e as { kind?: unknown }).kind !== 'string')) {
        problems.push('OA_AUTH must be a non-empty JSON array of objects, each with a "kind"');
      } else auth = parsed;
    } catch {
      problems.push('OA_AUTH is not valid JSON');
    }
  }

  const ownerKey = present(env, 'OA_OWNER_KEY');
  if (usesOwnerKey(auth)) {
    if (!ownerKey) problems.push('OA_OWNER_KEY is not set: the owner-key sign-in is on (the default), and a Worker cannot generate and show one');
    else if (ownerKey.length < MIN_OWNER_KEY_LENGTH) problems.push(`OA_OWNER_KEY must be at least ${MIN_OWNER_KEY_LENGTH} characters`);
  }

  if (problems.length > 0) throw new SecretsError(problems);
  return {
    OA_SIGNING_KEYS: signingKeys!,
    ...(ownerKey ? { OA_OWNER_KEY: ownerKey } : {}),
    ...(authText ? { OA_AUTH: authText } : {}),
  };
}
