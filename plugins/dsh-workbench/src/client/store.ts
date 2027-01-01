import type {
  LauncherItem,
  TabProvider,
  Workbench,
  WorkbenchResource as Resource,
  WorkspaceRef,
} from "../../../_shared/workbench.ts";

export const identity = ({ kind, key }: Resource) => JSON.stringify([kind, key]);
import { Navigation, Panes, type Direction } from "./layout.ts";
export { clampRatio, type Direction, type LayoutNode } from "./layout.ts";
interface Group {
  panes: Panes;
  history: Navigation;
  tabs: Resource[];
  active: string | null;
  target: string | null;
  closed: Resource[];
  previews: Set<string>;
}
const empty = (): Group => ({
  panes: new Panes(),
  history: new Navigation(),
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
  resolveWorkspaceId?: (workspace: WorkspaceRef) => Promise<string>;
  updateWorkspace(w: WorkspaceRef) {
    if (
      this.workspace &&
      this.key(this.workspace) === this.key(w) &&
      JSON.stringify(this.workspace) !== JSON.stringify(w)
    ) {
      this.workspace = w;
      this.emit();
    }
  }
  getTargetSessionId = () => this.group.target;
  getTabs = (): readonly Resource[] => this.group.tabs;
  get layout() {
    return this.group.panes.root;
  }
  getSideIds = () => this.group.panes.ids();
  getMainTabs = () => this.group.tabs.filter((t) => !this.group.panes.owners.has(identity(t)));
  getSideTabs = (pane?: string) =>
    this.group.tabs.filter((t) => {
      const owner = this.group.panes.owners.get(identity(t));
      return owner !== undefined && (!pane || pane === owner);
    });
  getSideActive = (pane = this.getSideIds()[0]) =>
    pane
      ? (this.group.tabs.find((t) => identity(t) === this.group.panes.selected.get(pane)) ?? null)
      : null;
  parent(id: string) {
    return this.group.panes.parent(id);
  }
  get direction() {
    return this.layout.kind === "split" ? this.layout.direction : "right";
  }
  get ratio() {
    return this.layout.kind === "split" ? this.layout.ratio : 0.5;
  }
  rendererFor(r: Resource) {
    return this.providers.get(r.kind)?.renderPane;
  }
  openSide(r: Resource, pane = this.getSideIds()[0]) {
    if (pane && !this.getSideIds().includes(pane)) return;
    if (!this.workspace || !this.rendererFor(r) || !this.getMainTabs().length) return;
    const existing = this.group.tabs.find((t) => identity(t) === identity(r));
    if (existing) {
      if (this.group.panes.owners.has(identity(r))) this.selectSide(existing);
      else if (existing !== this.getActive()) this.activate(existing);
      return;
    }
    if (r.kind === "file") r.params.pinned = "1";
    this.group.tabs.push(r);
    this.place(r, pane ?? this.group.panes.add("main", "right")!);
  }
  private cleanSide() {
    this.group.panes.clean(new Set(this.group.tabs.map(identity)));
  }
  selectSide(r: Resource) {
    const owner = this.group.panes.owners.get(identity(r));
    if (!owner) return;
    this.group.panes.put(identity(r), owner);
    this.group.history.visit(identity(r));
    this.commit();
  }
  split(r: Resource, direction: Direction = this.direction, at = "main") {
    const source = this.group.panes.owners.get(identity(r)) ?? "main";
    if (
      !this.rendererFor(r) ||
      !this.group.tabs.includes(r) ||
      (source === "main"
        ? this.getMainTabs().length < 2
        : source === at && this.getSideTabs(source).length < 2)
    )
      return;
    const pane = this.group.panes.add(at, direction);
    if (pane) this.place(r, pane);
  }
  private place(r: Resource, pane: string) {
    this.pin(r);
    const g = this.group;
    g.panes.put(identity(r), pane);
    this.cleanSide();
    if (g.active === identity(r)) {
      const remaining = this.getMainTabs();
      this.activate(
        remaining.find((t) => t.kind === "session" && t.key === g.target) ?? remaining[0]!,
      );
    } else this.selectSide(r);
  }
  resize(ratio: number, direction: Direction = this.direction) {
    this.resizeNode(this.layout.id, ratio, direction);
  }
  resizeNode(id: string, ratio: number, direction?: Direction) {
    this.group.panes.resize(id, ratio, direction);
    this.commit();
  }
  merge(pane?: string) {
    if (!pane) this.group.panes = new Panes();
    else {
      for (const r of this.getSideTabs(pane)) this.group.panes.owners.delete(identity(r));
      this.cleanSide();
    }
    const active = this.getActive();
    if (active) this.group.history.visit(identity(active));
    this.commit();
  }
  swapSessionAndTerminal(pane = this.getSideIds()[0]) {
    const chat = this.getActive(),
      terminal = this.getSideActive(pane);
    if (
      chat?.kind !== "session" ||
      terminal?.kind !== "terminal" ||
      terminal.params.sessionId !== chat.key ||
      !this.rendererFor(chat)
    )
      return;
    this.group.panes.put(identity(chat), pane!);
    this.activate(terminal);
  }
  getActive = () => this.group.tabs.find((t) => identity(t) === this.group.active) ?? null;
  isPreview = (r: Resource) => this.group.previews.has(identity(r));
  get canReopen() {
    return this.group.closed.length > 0;
  }
  hasTabTitle(title: string) {
    return (
      this.group.tabs.some((tab) => tab.title === title) ||
      this.group.closed.some((tab) => tab.title === title)
    );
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
        g.panes = Panes.restore(
          data,
          new Set([...seen].filter((k) => k !== g.active && !g.previews.has(k))),
        );
        if (g.panes.owners.size === g.tabs.length) g.panes = new Panes();
      }
    } catch {
      /* Storage can be unavailable or left over from an interrupted upgrade. */
    }
    this.groups.set(key, g);
    return g;
  }
  private commit() {
    if (this.workspace) {
      const { tabs, active, target, panes } = this.group;
      try {
        this.storage?.setItem(
          this.key(this.workspace),
          JSON.stringify({ tabs, active, target, panes }),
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
  detach() {
    this.activation++;
    this.group = empty();
    this.workspace = null;
    this.error = "";
    this.emit();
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
    if (this.group.panes.owners.delete(identity(r))) this.cleanSide();
    this.group.history.visit(identity(r));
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
    if (!this.group.previews.delete(identity(r)) && !(r.kind === "file" && r.params.pinned === "0"))
      return;
    if (r.kind === "file") r.params.pinned = "1";
    this.providers.get(r.kind)?.pin?.(r);
    this.commit();
  }
  move(from: string, to: string) {
    const { tabs } = this.group;
    const a = tabs.findIndex((r) => identity(r) === from),
      b = tabs.findIndex((r) => identity(r) === to);
    if (a < 0 || b < 0 || a === b) return;
    const owners = this.group.panes.owners,
      source = owners.get(from),
      dest = owners.get(to),
      tab = tabs[a]!;
    if (
      source !== dest &&
      dest &&
      (!this.rendererFor(tab) || (!source && this.getMainTabs().length < 2))
    )
      return;
    tabs.splice(b, 0, ...tabs.splice(a, 1));
    if (source !== dest) return dest ? this.place(tab, dest) : this.activate(tab);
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
      g.tabs.slice(index).find((t) => !g.panes.owners.has(identity(t))) ??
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
  navigate(delta: 1 | -1, apply = true) {
    const g = this.group;
    const key = g.history.step(
      delta,
      (k) => g.tabs.some((t) => identity(t) === k && this.providers.has(t.kind)),
      apply,
    );
    const tab = g.tabs.find((t) => identity(t) === key);
    if (tab && apply) {
      if (g.panes.owners.has(key!)) this.selectSide(tab);
      else this.activate(tab);
    }
    return tab;
  }
}
