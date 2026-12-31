import type {
  LauncherItem,
  TabProvider,
  Workbench,
  WorkbenchResource as Resource,
  WorkspaceRef,
} from "../../../_shared/workbench.ts";

export const identity = ({ kind, key }: Resource) => JSON.stringify([kind, key]);
export type Direction = "right" | "down";
export const clampRatio = (value: number) =>
  Number.isFinite(value) ? Math.min(0.75, Math.max(0.25, value)) : 0.5;
interface Group {
  side: Set<string>;
  sideActive: string | null;
  direction: Direction;
  ratio: number;
  tabs: Resource[];
  active: string | null;
  target: string | null;
  closed: Resource[];
  previews: Set<string>;
}
const empty = (): Group => ({
  side: new Set(),
  sideActive: null,
  direction: "right",
  ratio: 0.5,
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
  getMainTabs = () => this.group.tabs.filter((t) => !this.group.side.has(identity(t)));
  getSideTabs = () => this.group.tabs.filter((t) => this.group.side.has(identity(t)));
  getSideActive = () =>
    this.getSideTabs().find((t) => identity(t) === this.group.sideActive) ?? null;
  get direction() {
    return this.group.direction;
  }
  get ratio() {
    return this.group.ratio;
  }
  rendererFor(r: Resource) {
    return this.providers.get(r.kind)?.renderPane;
  }
  openSide(r: Resource) {
    if (!this.workspace || !this.rendererFor(r) || !this.getMainTabs().length) return;
    const existing = this.group.tabs.find((t) => identity(t) === identity(r));
    if (existing) {
      if (this.group.side.has(identity(r))) this.selectSide(existing);
      else if (existing !== this.getActive()) this.activate(existing);
      return;
    }
    if (r.kind === "file") r.params.pinned = "1";
    this.group.tabs.push(r);
    this.split(r);
  }
  private cleanSide() {
    const g = this.group,
      side = this.getSideTabs();
    g.side = new Set(side.map(identity));
    if (!g.sideActive || !g.side.has(g.sideActive))
      g.sideActive = side.length ? identity(side[0]!) : null;
  }
  selectSide(r: Resource) {
    if (!this.group.side.has(identity(r))) return;
    this.group.sideActive = identity(r);
    this.commit();
  }
  split(r: Resource, direction = this.direction) {
    const main = this.getMainTabs();
    if (!this.rendererFor(r) || main.length < 2 || !main.includes(r)) return;
    this.pin(r);
    const g = this.group;
    g.side.add(identity(r));
    g.sideActive = identity(r);
    g.direction = direction;
    if (g.active === g.sideActive) {
      const remaining = this.getMainTabs();
      this.activate(
        remaining.find((t) => t.kind === "session" && t.key === g.target) ?? remaining[0]!,
      );
    } else this.commit();
  }
  resize(ratio: number, direction = this.direction) {
    this.group.ratio = clampRatio(ratio);
    this.group.direction = direction;
    this.commit();
  }
  merge() {
    this.group.side.clear();
    this.group.sideActive = null;
    this.commit();
  }
  swapSessionAndTerminal() {
    const chat = this.getActive(),
      terminal = this.getSideActive();
    if (
      chat?.kind !== "session" ||
      terminal?.kind !== "terminal" ||
      terminal.params.sessionId !== chat.key ||
      !this.rendererFor(chat)
    )
      return;
    this.group.side.add(identity(chat));
    this.group.sideActive = identity(chat);
    this.activate(terminal);
  }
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
        g.direction = data.direction === "down" ? "down" : "right";
        g.ratio = clampRatio(data.ratio);
        if (Array.isArray(data.side)) {
          g.side = new Set<string>(
            data.side.filter(
              (id: unknown) =>
                typeof id === "string" && seen.has(id) && id !== g.active && !g.previews.has(id),
            ),
          );
          if (g.side.size === g.tabs.length) g.side.clear();
          g.sideActive = g.side.has(data.sideActive)
            ? data.sideActive
            : (g.side.values().next().value ?? null);
        }
      }
    } catch {
      /* Storage can be unavailable or left over from an interrupted upgrade. */
    }
    this.groups.set(key, g);
    return g;
  }
  private commit() {
    if (this.workspace) {
      const { tabs, active, target, side, sideActive, direction, ratio } = this.group;
      try {
        this.storage?.setItem(
          this.key(this.workspace),
          JSON.stringify({ tabs, active, target, side: [...side], sideActive, direction, ratio }),
        );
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
    this.cleanSide();
    const selected = this.getActive() ?? this.getMainTabs()[0] ?? this.getSideActive();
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
    this.cleanSide();
    if (g.target && !members.has(g.target)) g.target = null;
    if (g.active && !this.getActive()) {
      g.active = null;
      this.activation++;
      if (!navigating) {
        const next = this.getMainTabs()[0] ?? this.getSideActive();
        if (next) return this.activate(next);
        this.home();
      }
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
    else this.emit();
    return () => {
      if (this.providers.get(provider.kind) === provider) {
        this.providers.delete(provider.kind);
        if (this.getActive()?.kind === provider.kind) {
          this.home();
          this.fail(this.missing);
        } else this.emit();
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
    if (this.group.side.delete(identity(r))) this.cleanSide();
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
    if (this.group.side.has(from) !== this.group.side.has(to)) {
      if (this.group.side.has(to)) this.split(tabs[a]!);
      else this.activate(tabs[a]!);
      if (this.group.side.has(from) !== this.group.side.has(to)) return;
    }
    tabs.splice(b, 0, ...tabs.splice(a, 1));
    this.commit();
  }
  close(r: Resource) {
    const id = identity(r),
      g = this.group,
      index = g.tabs.findIndex((t) => identity(t) === id);
    if (index < 0) return;
    g.tabs.splice(index, 1);
    this.cleanSide();
    g.previews.delete(id);
    g.closed.unshift(r);
    g.closed.length = Math.min(20, g.closed.length);
    this.providers.get(r.kind)?.close?.(r);
    if (g.active !== id) {
      this.commit();
      return;
    }
    const next =
      g.tabs.slice(index).find((t) => !g.side.has(identity(t))) ??
      this.getMainTabs().at(-1) ??
      this.getSideActive();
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
