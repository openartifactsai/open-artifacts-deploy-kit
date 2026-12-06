// Validates deployment.yaml. `--deploy` also refuses placeholders, as a deploy does; without it, the template as
// committed (with its placeholders) passes.
//
//   node scripts/validate-config.ts [--deploy] [--file deployment.yaml]
import { parseArgs } from 'node:util';
import { ConfigError, loadDeployment } from '../src/config.ts';

const { values } = parseArgs({ options: { deploy: { type: 'boolean', default: false }, file: { type: 'string' } } });
try {
  const config = loadDeployment(values.file, values.deploy ? 'deploy' : 'template');
  console.log(`deployment.yaml is valid${values.deploy ? ' for a deploy' : ''}: ${config.application.repository} ${config.application.version} (${config.application.commit ?? 'commit not pinned: the tag is resolved at build time'}) on ${config.provider}; app on ${config.domains.app ?? 'workers.dev'}, content on *.${config.domains.content}.`);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
}
