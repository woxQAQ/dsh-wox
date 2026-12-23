# dsh-plugin-manager-fast

Drop-in replacement for `@deepseek-ai/dsh-plugin-manager` derived from upstream `deepseek-harness` (`dsh-v0.3.0-rc.4`).

## What it fixes

Stock `listBundles()` executes the entire bundle inventory synchronously inside a single microtask:

- Re-parses every bundle's `cordis.patch.yml` twice (`protectsManager()` + `declaredRows()`) on every call with no cache.
- Rebuilds the live Cordis entry map inside every bundle iteration.
- Invokes Node's synchronous ESM `loader.resolveSync` for every locale `.json` file in every plugin row.

`dsh-plugin-manager-fast` eliminates the stall while preserving the exact `PluginManager` service and `@Remote` contract:

- **`OverlayPatchCache`**: caches parsed overlay patches and composed rows/overrides per file `(mtimeMs, size)` and shares one read between protection checks and `declaredRows()`.
- **`FastPluginMetaReader`**: resolves `locale/en.json` once and reads sibling locale dictionaries directly when the owning package's `exports` declares the standard `./locale/*.json` wildcard (falling back to `resolvePluginResource` for non-standard export maps).
- **Time-sliced async `readBundles()`**: yields to the event loop when a synchronous slice exceeds 8 ms so even a cold scan stays responsive.
