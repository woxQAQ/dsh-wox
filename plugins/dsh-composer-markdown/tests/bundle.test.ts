import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import manifest from '../package.json'

test('client entry registers both composer slots and localized UI', async () => {
  const bundle = await Bun.file(new URL('../lib/client.js', import.meta.url)).text()
  let loaded
  runInNewContext(bundle, { window: { __ModuleLoader__: { load(entry) { loaded = entry } } } })
  expect(loaded.id).toBe(manifest.name)
  expect(loaded.meta().stylesheets['src/client/composer-markdown.css'].text()).not.toContain('.dsh-md-preview')
  expect(bundle).not.toContain('MarkdownText')
  const client = loaded.factory(id => {
    expect(['react', 'react/jsx-runtime']).toContain(id)
    return {} // Slot registration must not depend on a mounted renderer.
  })
  const names = []
  client.apply({
    effect: fn => fn(),
    locale: { register(ns, dict) {
      expect(ns).toBe('composerMarkdown')
      expect(Object.keys(dict.en)).toEqual(Object.keys(dict.zh))
    } },
    slots: {
      inject(name, fn) { names.push(name); return fn() },
      register({ name, locale }, view) {
        expect(name).toBe(names.at(-1))
        expect(locale).toBe('composerMarkdown')
        expect(typeof view).toBe('function')
      },
    },
  })
  expect(names).toEqual(['conversation.input.right', 'conversation.input.dock'])
})
