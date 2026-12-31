export interface WorkspaceRef {
  id: string;
  path: string;
}
export interface WorkbenchResource {
  kind: string;
  key: string;
  title: string;
  params: Record<string, string>;
}
export interface TabProvider {
  kind: string;
  activate(resource: WorkbenchResource): void | Promise<void>;
  /** Return an independent React view for this resource without activating the main panel. */
  renderPane?(resource: WorkbenchResource, runtime: unknown): unknown;
  close?(resource: WorkbenchResource): void;
  pin?(resource: WorkbenchResource): void;
}
export interface LauncherItem {
  id: string;
  title: string;
  group: "agents" | "tools";
  create(workspace: WorkspaceRef): Promise<void> | void;
}
export interface Workbench {
  getWorkspace(): WorkspaceRef | null;
  getTargetSessionId(): string | null;
  getTabs(): readonly WorkbenchResource[];
  getSideTabs?(): readonly WorkbenchResource[];
  getSideActive?(): WorkbenchResource | null;
  openSide?(resource: WorkbenchResource): void;
  getActive(): WorkbenchResource | null;
  subscribe(listener: () => void): () => void;
  open(resource: WorkbenchResource, options?: { preview?: boolean; background?: boolean }): void;
  close(resource: WorkbenchResource): void;
  registerProvider(provider: TabProvider): () => void;
  registerLauncher(item: LauncherItem): () => void;
  registerSessionLabel(resolve: (sessionId: string) => string | undefined): () => void;
}
