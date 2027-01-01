export interface WorkspaceRef {
  /** DSH project registration. A checkout is identified by id and path together. */
  id: string;
  path: string;
  projectPath?: string;
  sessionIds?: readonly string[];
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
  renderPane?(resource: WorkbenchResource, runtime: unknown, paneId?: string): unknown;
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
  resolveWorkspaceId?(workspace: WorkspaceRef): Promise<string>;
  getWorkspace(): WorkspaceRef | null;
  getTargetSessionId(): string | null;
  getTabs(): readonly WorkbenchResource[];
  getSideIds?(): readonly string[];
  getSideTabs?(paneId?: string): readonly WorkbenchResource[];
  getSideActive?(paneId?: string): WorkbenchResource | null;
  openSide?(resource: WorkbenchResource, paneId?: string): void;
  getActive(): WorkbenchResource | null;
  subscribe(listener: () => void): () => void;
  open(resource: WorkbenchResource, options?: { preview?: boolean; background?: boolean }): void;
  close(resource: WorkbenchResource): void;
  registerProvider(provider: TabProvider): () => void;
  registerLauncher(item: LauncherItem): () => void;
  registerSessionLabel(resolve: (sessionId: string) => string | undefined): () => void;
}
