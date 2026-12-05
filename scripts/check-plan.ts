// The destructive change gate (src/plan.ts) over a saved `pulumi preview --json`. Exits 1 when the plan is refused.
// Prints, and appends to the GitHub step summary, operation counts by resource type: never resource values.
//
//   node scripts/check-plan.ts --preview .deploy/preview.json [--context .deploy/context.json] [--release .release]
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { REPO_ROOT } from '../src/config.ts';
import { readDeployContext } from '../src/context.ts';
import { checkPlan, formatGate, type PreviewJson } from '../src/plan.ts';
import type { WorkerContract } from '../src/contract.ts';

const { values } = parseArgs({ options: { preview: { type: 'string' }, context: { type: 'string' }, release: { type: 'string' } } });
if (!values.preview) {
  console.error('--preview is required.');
  process.exit(1);
}
let preview: PreviewJson;
try {
  preview = JSON.parse(readFileSync(values.preview, 'utf8')) as PreviewJson;
} catch (error) {
  console.error(`Cannot read the preview ${values.preview}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
// A failed preview still writes JSON: show its errors (Pulumi masks secret values in them).
for (const d of (preview as { diagnostics?: { severity?: string; message?: string }[] }).diagnostics ?? []) {
  if (d.severity === 'error') console.error(d.message?.trim());
}
const context = readDeployContext(values.context);
const contract = JSON.parse(readFileSync(join(values.release ?? join(REPO_ROOT, '.release'), 'contract.json'), 'utf8')) as WorkerContract;
const result = checkPlan(preview, context.inventory, contract);
const text = formatGate(result);
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
process.exit(result.violations.length === 0 ? 0 : 1);
