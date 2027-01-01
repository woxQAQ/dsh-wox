import type { WorkbenchResource } from "../../../_shared/workbench.ts";

export function address(input: string, origin: string) {
  const value = input.trim();
  if (!value || /[\s\\\p{Cc}]/u.test(value)) return;
  const local = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\])(?=[:/?#]|$)/i.test(value);
  const explicit = /^https?:\/\/[^/]/i.test(value);
  if (!explicit && !local && !/^[\w-]+(?:\.[\w-]+)+(?=[:/?#]|$)/.test(value)) return;
  try {
    const url = new URL(explicit ? value : `${local ? "http" : "https"}://${value}`);
    if (url.username || url.password || url.origin === origin) return;
    return url.href;
  } catch {
    return;
  }
}

// Resource objects survive moves and reopen, but their serialized copies get fresh pages.
const pages = new WeakMap<WorkbenchResource, PreviewHistory>();
export function pageFor(tab: WorkbenchResource) {
  let page = pages.get(tab);
  if (!page) {
    page = new PreviewHistory();
    pages.set(tab, page);
  }
  return page;
}
class PreviewHistory {
  draft: string | undefined;
  private entries: string[] = [];
  private cursor = -1;
  get current() {
    return this.entries[this.cursor];
  }
  get back() {
    return this.cursor > 0;
  }
  get forward() {
    return this.cursor + 1 < this.entries.length;
  }
  move(step: -1 | 1) {
    this.draft = undefined;
    if (step === -1 ? this.back : this.forward) this.cursor += step;
  }
  // A submitted address already owns a history slot. Redirects update that
  // slot, so going back won't keep resubmitting a redirecting URL.
  observe(input: string, origin: string, submitted: boolean) {
    const url = address(input, origin);
    if (!url) return false;
    if (submitted && this.cursor >= 0) this.entries[this.cursor] = url;
    else this.record(url);
    return true;
  }
  visit(input: string, origin: string) {
    const url = address(input, origin);
    if (!url) return false;
    this.draft = undefined;
    this.record(url);
    return true;
  }
  private record(url: string) {
    if (url !== this.current) {
      this.entries.splice(this.cursor + 1, Infinity, url);
      if (this.entries.length > 50) this.entries.shift();
      this.cursor = this.entries.length - 1;
    }
  }
}
