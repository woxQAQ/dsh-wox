# dsh-fonts

System font picker and independent UI font configuration plugin bundle for DeepSeek Harness (`dsh`).

## Features

1. **Host system font enumeration (`GET /api/fonts.system`)**:
   - **Linux**: asynchronously queries `fc-list` and verifies monospace faces via bounded SFNT header inspection (`post.isFixedPitch`, `OS/2.panose`, and `cmap`+`hmtx` advance width checks for variable/CJK monospace fonts), excluding color emoji, pure symbol/icon fonts, and proportional Nerd Font variants (`Propo`) from monospace results.
   - **macOS**: queries AppKit `NSFontManager` via JXA (`osascript -l JavaScript`) for native localized names and `isFixedPitch` traits, falling back to `fc-list` when available.
   - Cached in memory on the Host with single-flight deduplication and `?refresh=1` manual rescan.
2. **Monospace-only filtering for Code & Terminal**:
   - Code font (`code`) and Terminal font (`terminal`) pickers exclusively present verified system monospace families (while still allowing custom comma-separated fallback stacks via Enter).
3. **Independent UI chrome font (`uiFontFamily`)**:
   - Separates UI chrome typography (`--dsh-font-family-ui` → `--dsw-font-family`) from conversation/Markdown prose typography (`--dsh-font-family-text` → `--dsw-font-markdown-*` and user message bubbles).
   - Persisted under the `fonts` settings namespace and injected pre-paint via `webserver/index-inject` (zero FOUC).
   - Fully reversible: disabling or uninstalling the bundle removes `data-dsh-fonts-active` and restores stock `@deepseek-ai/dsh-client-ui-theme` font rows immediately.
