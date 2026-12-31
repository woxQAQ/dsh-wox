import type {
  LauncherItem,
  TabProvider,
  Workbench,
  WorkbenchResource as Resource,
  WorkspaceRef,
} from "../../../_shared/workbench.ts";

export const identity = ({ kind, key }: Resource) => JSON.stringify([kind, key]);
interface Group {
  tabs: Resource[];
  active: string | null;
  target: string | null;
  closed: Resource[];
  previews: Set<string>;
}
const empty = (): Group => ({
  tabs: [],
  active: null,
  target: null,
  closed: [],
  previews: new Set(),
});
function valid(value: unknown): value is Resource {
  if (!value || typeof value !== "object") return false;
  const r = value as Resource;
  return (
    typeof r.kind === "string" &&
    typeof r.key === "string" &&
    typeof r.title === "string" &&
    !!r.params &&
    typeof r.params === "object" &&
    !Array.isArray(r.params) &&
    Object.values(r.params).every((x) => typeof x === "string")
  );
}

export class WorkspaceTabs implements Workbench {
  private workspace: WorkspaceRef | null = null;
  private group = empty();
  private readonly groups = new Map<string, Group>();
  private readonly providers = new Map<string, TabProvider>();
  private readonly labels = new Set<(id: string) => string | undefined>();
  readonly launchers = new Map<string, LauncherItem>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private activation = 0;
  error = "";
  constructor(
    private readonly home: () => void,
    private readonly storage?: Pick<Storage, "getItem" | "setItem">,
    private readonly missing = "Unavailable",
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.revision;
  getWorkspace = () => this.workspace;
  getTargetSessionId = () => this.group.target;
  getTabs = (): readonly Resource[] => this.group.tabs;
  getActive = () => this.group.tabs.find((t) => identity(t) === this.group.active) ?? null;
  isPreview = (r: Resource) => this.group.previews.has(identity(r));
  get canReopen() {
    return this.group.closed.length > 0;
  }
  label(id: string) {
    for (const resolve of this.labels) {
      const name = resolve(id);
      if (name) return name;
    }
    return undefined;
  }
  private emit() {
    this.revision++;
    for (const fn of this.listeners) fn();
  }
  private key(w: WorkspaceRef) {
    return "dsh-workbench:v1:" + JSON.stringify([w.id, w.path]);
  }
  private load(w: WorkspaceRef) {
    const key = this.key(w);
    const cached = this.groups.get(key);
    if (cached) return cached;
    const g = empty();
    try {
      const data = JSON.parse(this.storage?.getItem(key) ?? "null");
      if (Array.isArray(data?.tabs)) {
        const seen = new Set<string>();
        for (const r of data.tabs) {
          if (!valid(r) || seen.has(identity(r))) continue;
          if (r.kind === "file" && (r.params.root !== w.path || !r.params.path)) continue;
          seen.add(identity(r));
          g.tabs.push(r);
          if (r.kind === "file" && r.params.pinned === "0") g.previews.add(identity(r));
        }
        g.active = seen.has(data.active) ? data.active : null;
        g.target = typeof data.target === "string" ? data.target : null;
      }
    } catch {
      /* Storage can be unavailable or left over from an interrupted upgrade. */
    }
    this.groups.set(key, g);
    return g;
  }
  private commit() {
    if (this.workspace) {
      const { tabs, active, target } = this.group;
      try {
        this.storage?.setItem(this.key(this.workspace), JSON.stringify({ tabs, active, target }));
      } catch {
        /* Keep the live workspace usable when storage is full. */
      }
    }
    this.emit();
  }
  savedTarget(w: WorkspaceRef) {
    return this.load(w).target;
  }
  browse(w: WorkspaceRef) {
    this.workspace = w;
    this.group = this.load(w);
    this.activation++;
    this.error = "";
    this.group.target = null;
    this.group.tabs = this.group.tabs.filter((t) => t.kind !== "session" && !t.params.sessionId);
    this.group.closed = this.group.closed.filter(
      (t) => t.kind !== "session" && !t.params.sessionId,
    );
    const selected = this.getActive() ?? this.group.tabs[0];
    if (selected) this.activate(selected);
    else {
      this.group.active = null;
      this.commit();
      this.home();
    }
  }
  reconcile(members: ReadonlySet<string>, navigating = false) {
    const allowed = (r: Resource) =>
      r.kind === "session"
        ? members.has(r.key)
        : !r.params.sessionId || members.has(r.params.sessionId);
    const g = this.group;
    g.closed = g.closed.filter(allowed);
    if (g.tabs.every(allowed) && (!g.target || members.has(g.target))) return;
    g.tabs = g.tabs.filter(allowed);
    if (g.target && !members.has(g.target)) g.target = null;
    if (g.active && !this.getActive()) {
      g.active = null;
      this.activation++;
      if (!navigating) this.home();
    }
    this.commit();
  }
  /** Mirror DSH navigation without reissuing openSession and resetting its navigation token. */
  follow(w: WorkspaceRef, session: Resource, restore: boolean, members: ReadonlySet<string>) {
    const changed = this.workspace?.id !== w.id || this.workspace.path !== w.path;
    if (changed) {
      this.workspace = w;
      this.group = this.load(w);
      this.activation++;
      this.error = "";
    }
    const g = this.group;
    this.reconcile(members, true);
    const saved = this.getActive();
    if (changed && restore && g.target === session.key) {
      this.emit();
      if (saved) {
        this.activate(saved, saved.kind === "session" && saved.key === session.key);
        return;
      }
      if (!g.tabs.length) {
        this.home();
        return;
      }
    }
    this.open(session, {}, true);
  }
  registerSessionLabel(resolve: (id: string) => string | undefined) {
    this.labels.add(resolve);
    this.emit();
    return () => {
      this.labels.delete(resolve);
      this.emit();
    };
  }
  registerLauncher(item: LauncherItem) {
    this.launchers.set(item.id, item);
    this.emit();
    return () => {
      if (this.launchers.get(item.id) === item) {
        this.launchers.delete(item.id);
        this.emit();
      }
    };
  }
  registerProvider(provider: TabProvider) {
    this.providers.set(provider.kind, provider);
    const active = this.getActive();
    if (active?.kind === provider.kind) this.activate(active);
    return () => {
      if (this.providers.get(provider.kind) === provider) {
        this.providers.delete(provider.kind);
        if (this.getActive()?.kind === provider.kind) {
          this.home();
          this.fail(this.missing);
        }
      }
    };
  }
  fail(reason: unknown) {
    this.error = reason instanceof Error ? reason.message : String(reason);
    this.emit();
  }
  open(r: Resource, opts: { preview?: boolean; background?: boolean } = {}, observed = false) {
    if (!this.workspace) return;
    const id = identity(r),
      g = this.group;
    const index = g.tabs.findIndex((t) => identity(t) === id);
    if (index < 0) {
      const slot = opts.preview
        ? g.tabs.findIndex(
            (t) =>
              t.kind === r.kind &&
              this.isPreview(t) &&
              (!opts.background || identity(t) !== g.active),
          )
        : -1;
      if (slot >= 0) {
        const old = g.tabs[slot]!;
        g.previews.delete(identity(old));
        g.tabs[slot] = r;
        this.providers.get(old.kind)?.close?.(old);
      } else g.tabs.push(r);
      if (opts.preview) g.previews.add(id);
    } else {
      g.tabs[index] = r;
      if (!opts.preview) g.previews.delete(id);
    }
    if (!opts.background) this.activate(r, observed);
    else this.commit();
  }
  activate(r: Resource, observed = false) {
    const token = ++this.activation;
    this.error = "";
    this.group.active = identity(r);
    if (r.kind === "session") this.group.target = r.key;
    this.commit();
    if (observed) return;
    const provider = this.providers.get(r.kind);
    if (!provider) {
      this.home();
      this.fail(this.missing);
      return;
    }
    const failed = (error: unknown) => {
      if (this.activation === token) {
        this.home();
        this.fail(error);
      }
    };
    try {
      const result = provider.activate(r);
      if (result) void result.catch(failed);
    } catch (error) {
      failed(error);
    }
  }
  pin(r: Resource) {
    if (!this.group.previews.delete(identity(r))) return;
    if (r.kind === "file") r.params.pinned = "1";
    this.providers.get(r.kind)?.pin?.(r);
    this.commit();
  }
  move(from: string, to: string) {
    const { tabs } = this.group;
    const a = tabs.findIndex((r) => identity(r) === from),
      b = tabs.findIndex((r) => identity(r) === to);
    if (a < 0 || b < 0 || a === b) return;
    tabs.splice(b, 0, ...tabs.splice(a, 1));
    this.commit();
  }
  close(r: Resource) {
    const id = identity(r),
      g = this.group,
      index = g.tabs.findIndex((t) => identity(t) === id);
    if (index < 0) return;
    g.tabs.splice(index, 1);
    g.previews.delete(id);
    g.closed.unshift(r);
    g.closed.length = Math.min(20, g.closed.length);
    this.providers.get(r.kind)?.close?.(r);
    if (g.active !== id) {
      this.commit();
      return;
    }
    const next = g.tabs[index] ?? g.tabs[index - 1];
    if (next) this.activate(next);
    else {
      this.activation++;
      g.active = null;
      this.error = "";
      this.commit();
      this.home();
    }
  }
  reopen() {
    const r = this.group.closed.shift();
    if (r) this.open(r, { preview: r.kind === "file" && r.params.pinned === "0" });
  }
}
