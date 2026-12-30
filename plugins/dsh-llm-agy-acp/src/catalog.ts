/**
 * Dynamic model and reasoning-effort catalog populated directly from `agy acp`
 * `session/new` (`configOptions` + `models.availableModels`) and subsequent
 * `config_option_update` notifications.
 */

import type { AcpAvailableModel, AcpConfigOption } from "./acp-client.ts";
import { EFFORTS, type Effort } from "./config.ts";

export interface CatalogModel {
  id: string;
  name: string;
}

export const EFFORT_NAMES: Record<Effort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

/** Pick the offered effort closest to `wanted` along the `EFFORTS` scale. */
export function nearestEffort(wanted: Effort, offered: readonly Effort[]): Effort {
  if (offered.includes(wanted)) return wanted;
  const distance = (effort: Effort): number =>
    Math.abs(EFFORTS.indexOf(effort) - EFFORTS.indexOf(wanted));
  let best: Effort | undefined;
  for (const effort of offered) {
    if (best === undefined || distance(effort) < distance(best)) best = effort;
  }
  return best ?? wanted;
}

export class ModelCatalog {
  private models: CatalogModel[] = [];
  private defaultEfforts: Effort[] = ["low", "medium", "high"];
  private readonly effortsByModel = new Map<string, Effort[]>();
  private availableModels: readonly AcpAvailableModel[] | undefined;
  observed = false;

  list(): readonly CatalogModel[] {
    return this.models;
  }

  find(id: string): CatalogModel | undefined {
    return this.models.find((model) => model.id === id);
  }

  /**
   * Reasoning efforts supported by `modelId`.
   * An empty array indicates a fixed-effort model (such as an orchestrator
   * variant) that should not advertise a reasoning selector.
   */
  effortsFor(modelId: string): readonly Effort[] {
    const known = this.effortsByModel.get(modelId);
    if (known !== undefined) return known;
    return this.defaultEfforts;
  }

  /**
   * Absorb `configOptions` and `models.availableModels` from ACP responses.
   * Returns true whenever the advertised catalog or effort metadata changed.
   */
  observe(
    options: readonly AcpConfigOption[] | undefined,
    available?: readonly AcpAvailableModel[] | undefined,
  ): boolean {
    if (available !== undefined && available.length > 0) {
      this.availableModels = available;
    }
    if (options === undefined) return false;

    let changed = false;
    const levelOption = options.find(
      (o) => o.id === "thought_level" || o.category === "thought_level",
    );
    if (levelOption?.options !== undefined) {
      const offered = levelOption.options
        .map((o) => o.value)
        .filter((v): v is Effort => (EFFORTS as readonly string[]).includes(v));
      if (offered.length > 0) {
        const ordered = EFFORTS.filter((e) => offered.includes(e));
        if (!arraysEqual(ordered, this.defaultEfforts)) {
          this.defaultEfforts = ordered;
          changed = true;
        }
      }
    }

    const modelOption = options.find((o) => o.id === "model" || o.category === "model");
    if (modelOption?.options !== undefined && modelOption.options.length > 0) {
      const next: CatalogModel[] = modelOption.options.map((o) => ({
        id: o.value,
        name: o.name ?? o.value,
      }));
      this.observed = true;
      if (!modelsEqual(next, this.models)) {
        this.models = next;
        changed = true;
      }
      if (this.derivePerModelEfforts()) changed = true;
    }

    return changed;
  }

  private derivePerModelEfforts(): boolean {
    if (this.availableModels === undefined) return false;
    let changed = false;
    for (const model of this.models) {
      const matched = EFFORTS.filter((effort) =>
        this.availableModels!.some((entry) => entry.modelId === `${model.id}-${effort}`),
      );
      if (matched.length > 0) {
        if (!arraysEqual(matched, this.effortsByModel.get(model.id))) {
          this.effortsByModel.set(model.id, matched);
          changed = true;
        }
        continue;
      }
      const present = this.availableModels.some(
        (entry) => entry.modelId === model.id || entry.modelId.startsWith(`${model.id}-`),
      );
      if (present && !arraysEqual([], this.effortsByModel.get(model.id))) {
        this.effortsByModel.set(model.id, []);
        changed = true;
      }
    }
    return changed;
  }
}

function arraysEqual(a: readonly string[], b: readonly string[] | undefined): boolean {
  return b !== undefined && a.length === b.length && a.every((item, idx) => item === b[idx]);
}

function modelsEqual(a: readonly CatalogModel[], b: readonly CatalogModel[]): boolean {
  return (
    a.length === b.length && a.every((m, idx) => m.id === b[idx]?.id && m.name === b[idx]?.name)
  );
}
