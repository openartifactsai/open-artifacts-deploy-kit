// The runtime contract of the upstream Worker, read from the upstream deploy/cloudflare/wrangler.jsonc of the pinned
// commit, so compatibility settings, bindings, Durable Object migrations, asset rules and cron schedules are maintained
// in one place (upstream). Anything this kit does not know how to map is refused rather than ignored: a new upstream
// field may carry a runtime requirement, and deploying without it could break the site or its data.
import { parse as parseJsonc, printParseErrorCode, type ParseError } from 'jsonc-parser';

export interface MigrationStep {
  tag: string;
  newSqliteClasses: string[];
}

export interface WorkerContract {
  compatibilityDate: string;
  compatibilityFlags: string[];
  /** The entry module's file name inside the Worker folder, such as worker.js. */
  mainModule: string;
  /** The Worker folder of the upstream build, relative to deploy/cloudflare (dist/site). */
  workerDir: string;
  /** The static assets folder of the upstream build, relative to deploy/cloudflare (dist/assets). */
  assetsDir: string;
  assets: {
    binding: string;
    htmlHandling: string;
    notFoundHandling: string;
    runWorkerFirst: string[] | boolean;
    /** The contents of the build's _headers file; set when the release is prepared. */
    headers?: string;
  };
  d1: { binding: string };
  durableObjects: { binding: string; className: string }[];
  migrations: MigrationStep[];
  crons: string[];
  /** Variables upstream declares; the kit sets each itself. */
  vars: string[];
}

export class ContractError extends Error {
  constructor(problems: string[]) {
    super(`The upstream Cloudflare contract (wrangler.jsonc) cannot be deployed by this kit:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ContractError';
  }
}

/** Variables the kit sets from deployment.yaml; upstream may declare them with local-development values. */
export const KIT_MANAGED_VARS = ['OA_APP_ORIGIN', 'OA_CONTENT_ORIGIN'] as const;

const TOP_LEVEL = new Set(['name', 'main', 'compatibility_date', 'compatibility_flags', 'no_bundle', 'base_dir', 'rules', 'assets', 'd1_databases', 'durable_objects', 'migrations', 'triggers', 'vars']);
const ASSET_KEYS = new Set(['directory', 'binding', 'html_handling', 'not_found_handling', 'run_worker_first']);
const D1_KEYS = new Set(['binding', 'database_name', 'database_id']);
const DO_BINDING_KEYS = new Set(['name', 'class_name']);
const MIGRATION_KEYS = new Set(['tag', 'new_sqlite_classes']);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const MIGRATION_TAG = /^[A-Za-z0-9_.-]{1,64}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

function unknownKeys(value: Obj, allowed: Set<string>, where: string, problems: string[]): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) problems.push(`${where}.${key} is not supported by this kit`);
}

/** Maps the text of wrangler.jsonc to a contract, or throws ContractError naming every unsupported part. */
export function parseWranglerContract(text: string): WorkerContract {
  const errors: ParseError[] = [];
  const doc: unknown = parseJsonc(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0) throw new ContractError(errors.map((e) => `JSONC ${printParseErrorCode(e.error)} at offset ${e.offset}`));
  if (!isObj(doc)) throw new ContractError(['the document is not an object']);
  const problems: string[] = [];
  unknownKeys(doc, TOP_LEVEL, '', problems);

  const main = doc.main;
  const baseDir = doc.base_dir;
  let mainModule = '';
  if (typeof main !== 'string' || typeof baseDir !== 'string') problems.push('main and base_dir must be set');
  else if (!main.startsWith(`${baseDir}/`) || main.slice(baseDir.length + 1).includes('/')) problems.push(`main (${main}) must be a file directly in base_dir (${baseDir})`);
  else mainModule = main.slice(baseDir.length + 1);
  if (doc.no_bundle !== true) problems.push('no_bundle must be true (the upstream build bundles the Worker)');

  const rules = doc.rules;
  const wasmRule = Array.isArray(rules) && rules.length === 1 && isObj(rules[0]) && rules[0].type === 'CompiledWasm' && rules[0].fallthrough === false && isStrings(rules[0].globs) && rules[0].globs.length === 1 && rules[0].globs[0] === '**/*.wasm' && Object.keys(rules[0]).length === 3;
  if (!wasmRule) problems.push('rules must be exactly [{ type: CompiledWasm, globs: ["**/*.wasm"], fallthrough: false }]');

  if (typeof doc.compatibility_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(doc.compatibility_date)) problems.push('compatibility_date must be YYYY-MM-DD');
  if (!isStrings(doc.compatibility_flags)) problems.push('compatibility_flags must be a list of strings');

  const assets = doc.assets;
  let assetsOut: WorkerContract['assets'] | undefined;
  let assetsDir = '';
  if (!isObj(assets)) problems.push('assets must be set');
  else {
    unknownKeys(assets, ASSET_KEYS, 'assets', problems);
    const rwf = assets.run_worker_first;
    if (typeof assets.directory !== 'string' || typeof assets.binding !== 'string' || typeof assets.html_handling !== 'string' || typeof assets.not_found_handling !== 'string') {
      problems.push('assets needs directory, binding, html_handling and not_found_handling');
    } else if (rwf !== undefined && typeof rwf !== 'boolean' && !isStrings(rwf)) problems.push('assets.run_worker_first must be a boolean or a list of path rules');
    else {
      assetsDir = assets.directory;
      assetsOut = { binding: assets.binding, htmlHandling: assets.html_handling, notFoundHandling: assets.not_found_handling, runWorkerFirst: rwf ?? false };
    }
  }

  const d1 = doc.d1_databases;
  let d1Out: WorkerContract['d1'] | undefined;
  if (!Array.isArray(d1) || d1.length !== 1 || !isObj(d1[0])) problems.push('d1_databases must hold exactly one database');
  else {
    unknownKeys(d1[0], D1_KEYS, 'd1_databases[0]', problems);
    if (typeof d1[0].binding !== 'string' || !IDENTIFIER.test(d1[0].binding)) problems.push('d1_databases[0].binding must be a binding name');
    else d1Out = { binding: d1[0].binding };
  }

  const durable = doc.durable_objects;
  const doBindings: WorkerContract['durableObjects'] = [];
  if (!isObj(durable) || !Array.isArray(durable.bindings) || Object.keys(durable).length !== 1) problems.push('durable_objects must hold only bindings');
  else {
    durable.bindings.forEach((b: unknown, i) => {
      if (!isObj(b)) return problems.push(`durable_objects.bindings[${i}] is not an object`);
      unknownKeys(b, DO_BINDING_KEYS, `durable_objects.bindings[${i}]`, problems);
      if (typeof b.name !== 'string' || typeof b.class_name !== 'string' || !IDENTIFIER.test(b.name) || !IDENTIFIER.test(b.class_name)) {
        return problems.push(`durable_objects.bindings[${i}] needs name and class_name (a class of this Worker; script_name is not supported)`);
      }
      doBindings.push({ binding: b.name, className: b.class_name });
    });
  }

  const migrations: MigrationStep[] = [];
  if (!Array.isArray(doc.migrations)) problems.push('migrations must be a list');
  else {
    doc.migrations.forEach((m: unknown, i) => {
      if (!isObj(m)) return problems.push(`migrations[${i}] is not an object`);
      // Only additive SQLite classes are supported. deleted_classes destroys every object of a class with its storage;
      // renamed/transferred classes move data. Those need a deliberate, reviewed kit change, never an automatic deploy.
      unknownKeys(m, MIGRATION_KEYS, `migrations[${i}]`, problems);
      if (typeof m.tag !== 'string' || !MIGRATION_TAG.test(m.tag) || !isStrings(m.new_sqlite_classes) || m.new_sqlite_classes.length === 0) {
        return problems.push(`migrations[${i}] needs a tag and a non-empty new_sqlite_classes`);
      }
      migrations.push({ tag: m.tag, newSqliteClasses: m.new_sqlite_classes });
    });
    const tags = migrations.map((m) => m.tag);
    if (new Set(tags).size !== tags.length) problems.push('migration tags must be unique');
  }
  const created = migrations.flatMap((m) => m.newSqliteClasses);
  if (new Set(created).size !== created.length) problems.push('a Durable Object class is created by more than one migration');
  for (const b of doBindings) if (!created.includes(b.className)) problems.push(`Durable Object class ${b.className} (binding ${b.binding}) is created by no migration`);

  const triggers = doc.triggers;
  let crons: string[] = [];
  if (triggers !== undefined) {
    if (!isObj(triggers) || Object.keys(triggers).some((k) => k !== 'crons') || !isStrings(triggers.crons)) problems.push('triggers may hold only crons, a list of strings');
    else crons = triggers.crons;
  }

  const vars = doc.vars;
  let varNames: string[] = [];
  if (vars !== undefined) {
    if (!isObj(vars)) problems.push('vars must be an object');
    else {
      varNames = Object.keys(vars);
      for (const name of varNames) if (!(KIT_MANAGED_VARS as readonly string[]).includes(name)) problems.push(`vars.${name} is not set by this kit; it may be a new runtime requirement`);
    }
  }

  if (problems.length > 0) throw new ContractError(problems);
  return {
    compatibilityDate: doc.compatibility_date as string,
    compatibilityFlags: doc.compatibility_flags as string[],
    mainModule,
    workerDir: baseDir as string,
    assetsDir,
    assets: assetsOut!,
    d1: d1Out!,
    durableObjects: doBindings,
    migrations,
    crons,
    vars: varNames,
  };
}
