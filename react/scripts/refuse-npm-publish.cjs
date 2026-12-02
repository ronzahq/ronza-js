/**
 * Runs before a publish (prepublishOnly). In this repository @ronza.ai/react depends on `@ronza.ai/web` as
 * `workspace:^`. pnpm rewrites that to `^0.1.0` when it packs or publishes; npm does not, and would publish a
 * package nobody can install. So a plain `npm publish` of this folder is refused, with the way that works.
 */
const path = require('node:path');

const manifest = require(path.join(__dirname, '..', 'package.json'));
const userAgent = process.env.npm_config_user_agent || '';
const fields = ['dependencies', 'peerDependencies', 'optionalDependencies'];
const workspaceRanges = fields.flatMap((field) => Object.entries(manifest[field] || {})
    .filter(([, range]) => String(range).startsWith('workspace:'))
    .map(([name, range]) => `${name}@${range}`));

if (!userAgent.startsWith('pnpm/') && workspaceRanges.length > 0) {
    console.error(`[ronza] refused: npm would publish ${workspaceRanges.join(', ')} as it is. Run \`pnpm pack\` here and publish that file (npm publish ./${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz --access public), or run \`pnpm publish --access public\`.`);
    process.exit(1);
}
