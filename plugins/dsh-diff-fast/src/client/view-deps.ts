import { useSyncExternalStore } from "react";
import type { DiffFastConfig } from "../types.ts";
import type { DiffTranslate } from "./engine/VirtualDiffView.tsx";

export interface DiffViewDeps {
  readonly getConfig: () => DiffFastConfig;
  readonly subscribeConfig: (listener: () => void) => () => void;
  readonly translate: DiffTranslate;
}

export function useDiffConfig({ subscribeConfig, getConfig }: DiffViewDeps): DiffFastConfig {
  return useSyncExternalStore(subscribeConfig, getConfig, getConfig);
}
