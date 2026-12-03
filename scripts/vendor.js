// One-off: bundles browser libraries into public/vendor as plain ES modules, so the frontend
// runs without a build step. Re-run only after upgrading @vercel/blob or fflate: npm run vendor
import { build } from 'esbuild';

const common = { bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'inline' };
await build({ ...common, stdin: { contents: "export { upload } from '@vercel/blob/client';", resolveDir: process.cwd() }, outfile: 'public/vendor/blob-client.js' });
await build({ ...common, stdin: { contents: "export { zip, zipSync, strToU8 } from 'fflate';", resolveDir: process.cwd() }, outfile: 'public/vendor/fflate.js' });
console.log('public/vendor updated');
