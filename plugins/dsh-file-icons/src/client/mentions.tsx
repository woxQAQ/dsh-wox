import { useSyncExternalStore } from "react";
import type {
  InputTriggerCandidate,
  InputTriggerServiceContract,
  InputTriggerSource,
} from "@deepseek-ai/dsh-client-ui-input-trigger/client";
import { ReferenceIconRegular, type IconProps } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { LobeFileIconView } from "./bridge.tsx";
import type { FileIconRegistry } from "./registry.ts";

function decorate(items: readonly InputTriggerCandidate[], registry: FileIconRegistry) {
  const folders: InputTriggerCandidate[] = [];
  const files: InputTriggerCandidate[] = [];
  for (const item of items) {
    if (item.icon !== "folder" && item.icon !== "file") continue;
    const folder = item.icon === "folder";
    const name = folder ? item.name.replace(/[/]$/, "") : item.name;
    function MentionIcon({ size = 14, className }: IconProps) {
      useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);
      if (folder && !registry.isFolderIconsEnabled()) {
        return <ReferenceIconRegular kind="folder" size={size} />;
      }
      const visual = folder
        ? { kind: "src" as const, src: registry.resolveFolderUrl(name, false) }
        : registry.resolveFileVisual(name);
      return <LobeFileIconView visual={visual} size={size} className={className} />;
    }
    const group = folder ? folders : files;
    group.push({ ...item, icon: MentionIcon });
  }
  // Only replace file slots. Keep search rank within each kind and preserve session rows.
  const ordered = folders.concat(files);
  let index = 0;
  return items.map((item) =>
    item.icon === "folder" || item.icon === "file" ? ordered[index++]! : item,
  );
}

// DSH rc.4 exposes registration but no source lookup. Guard its internal roster
// so an incompatible service leaves the native menu intact.
export function installMentionIcons(
  service: InputTriggerServiceContract,
  registry: FileIconRegistry,
) {
  const { live } = service as InputTriggerServiceContract & {
    live?: { sources?: InputTriggerSource[] };
  };
  if (!Array.isArray(live?.sources) || !Object.isExtensible(service)) return () => {};
  const restores = new Map<InputTriggerSource, () => void>();
  function attach(source: InputTriggerSource) {
    if (source.trigger !== "@" || source.name !== "reference" || restores.has(source)) return;
    const original = source.candidates;
    if (typeof original !== "function") return;
    const wrapped: typeof original = async (session, request) => {
      const items = await original.call(source, session, request);
      return request.signal.aborted || source.candidates !== wrapped
        ? items
        : decorate(items, registry);
    };
    if (!Reflect.set(source, "candidates", wrapped)) return;
    restores.set(source, () => {
      if (source.candidates === wrapped) source.candidates = original;
      restores.delete(source);
    });
  }

  const descriptor = Object.getOwnPropertyDescriptor(service, "registerSource");
  if (descriptor && !descriptor.configurable) return () => {};
  const register = service.registerSource;
  function registerSource(this: InputTriggerServiceContract, source: InputTriggerSource) {
    const unregister = register.call(this, source);
    attach(source);
    if (!restores.has(source)) return unregister;
    return () => {
      restores.get(source)?.();
      unregister();
    };
  }
  Object.defineProperty(service, "registerSource", {
    configurable: true,
    writable: true,
    value: registerSource,
  });
  for (const source of live.sources) attach(source);
  return () => {
    for (const restore of restores.values()) restore();
    if (Object.getOwnPropertyDescriptor(service, "registerSource")?.value !== registerSource)
      return;
    if (descriptor) Object.defineProperty(service, "registerSource", descriptor);
    else Reflect.deleteProperty(service, "registerSource");
  };
}
