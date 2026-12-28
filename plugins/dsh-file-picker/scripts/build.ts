/**
 * Build & typecheck driver for `dsh-file-picker`.
 *
 * Produces:
 * - `lib/index.js` (+ sourcemap): Host ESM entry
 * - `lib/client.js`: DSH browser ModuleLoader bundle with `meta().stylesheets`
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const checkOnly = process.argv.includes('--check')

ensurePeerSymlinks()

if (checkOnly) {
  // Host and Client augment Cordis Context.connection with different services.
  for (const project of ['tsconfig.host.json', 'tsconfig.json']) {
    const tsc = spawnSync('tsc', ['-p', join(root, project), '--noEmit'], { stdio: 'inherit' })
    if (tsc.error) {
      console.error('tsc not found on PATH; run inside `nix develop` or install typescript')
      process.exit(1)
    }
    if (tsc.status !== 0) process.exit(tsc.status ?? 1)
  }
  process.exit(0)
}

rmSync(join(root, 'lib'), { recursive: true, force: true })
mkdirSync(join(root, 'lib'), { recursive: true })

// 1. Build Host half (Node ESM).
const hostResult = await Bun.build({
  entrypoints: [join(root, 'src', 'index.ts')],
  outdir: join(root, 'lib'),
  target: 'node',
  format: 'esm',
  packages: 'external',
  sourcemap: 'linked',
})

if (!hostResult.success) {
  for (const log of hostResult.logs) console.error(log)
  process.exit(1)
}

// 2. Build Client half (CJS body wrapped for DSH's `window.__ModuleLoader__`).
const clientResult = await Bun.build({
  entrypoints: [join(root, 'src', 'client', 'index.ts')],
  target: 'browser',
  format: 'cjs',
  minify: false,
  external: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/dsh-client-ui-primitives/client',
  ],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
})

if (!clientResult.success || clientResult.outputs.length === 0) {
  for (const log of clientResult.logs) console.error(log)
  process.exit(1)
}

const clientBody = await clientResult.outputs[0]!.text()
const { FILE_PICKER_CSS } = await import(join(root, 'src', 'client', 'styles.ts'))

const wrappedClient = [
  '/* Built by dsh-file-picker scripts/build.ts */',
  ';(() => {',
  '  window.__ModuleLoader__.load({',
  '    id: "dsh-file-picker",',
  '    factory: (require) => {',
  '      var module = { exports: {} };',
  '      var exports = module.exports;',
  clientBody,
  '      return module.exports;',
  '    },',
  '    meta: () => ({',
  '      stylesheets: {',
  '        "src/client/file-picker.css": {',
  `          text: () => ${JSON.stringify(FILE_PICKER_CSS)},`,
  '        },',
  '      },',
  '    }),',
  '  });',
  '})();',
  '',
].join('\n')

writeFileSync(join(root, 'lib', 'client.js'), wrappedClient, 'utf8')
console.log('dsh-file-picker: built lib/index.js + lib/client.js')
