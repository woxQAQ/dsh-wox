/**
 * Provider-neutral ACP option and capability normalization.
 *
 * Projects heterogeneous ACP `configOptions`, legacy `models`, and legacy
 * `modes` into semantic `AcpOptionDescriptor` entries so the UI can render
 * model, reasoning, mode, and custom controls uniformly without hardcoding
 * agent names.
 */

import type {
  AcpAvailableModeWire,
  AcpAvailableModelWire,
  AcpConfigOptionWire,
  AcpDialect,
} from "./types.ts";
import type { AcpOptionChoice, AcpOptionDescriptor, AcpOptionRole } from "./shared.ts";

export const LEGACY_MODEL_OPTION_ID = "_acp/model";
export const LEGACY_MODE_OPTION_ID = "_acp/mode";

export interface RawSessionOptionsSource {
  readonly configOptions?: readonly AcpConfigOptionWire[] | undefined;
  readonly models?:
    | {
        readonly availableModels?: readonly AcpAvailableModelWire[] | undefined;
        readonly currentModelId?: string | undefined;
      }
    | undefined;
  readonly modes?:
    | {
        readonly availableModes?: readonly AcpAvailableModeWire[] | undefined;
        readonly currentModeId?: string | undefined;
      }
    | undefined;
}

const REASONING_ID_RE = /^(thought_level|reasoning_effort|reasoning|effort|thinking(_level)?)$/i;

export function inferOptionRole(option: AcpConfigOptionWire): AcpOptionRole {
  const category = option.category?.toLowerCase();
  if (category === "model" || option.id.toLowerCase() === "model") return "model";
  if (category === "mode" || option.id.toLowerCase() === "mode") return "mode";
  if (
    category === "thought_level" ||
    category === "reasoning" ||
    category === "effort" ||
    REASONING_ID_RE.test(option.id)
  ) {
    return "reasoning";
  }
  return "other";
}

function normalizeChoices(
  raw: readonly { value: string; name?: string; description?: string }[] | undefined,
): AcpOptionChoice[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AcpOptionChoice[] = [];
  for (const item of raw) {
    if (typeof item.value !== "string" || item.value.length === 0 || seen.has(item.value)) continue;
    seen.add(item.value);
    out.push({
      value: item.value,
      name: typeof item.name === "string" && item.name.length > 0 ? item.name : item.value,
      ...(typeof item.description === "string" && item.description.length > 0
        ? { description: item.description }
        : {}),
    });
  }
  return out;
}

export function normalizeSessionOptions(
  source: RawSessionOptionsSource,
  dialect?: AcpDialect,
): AcpOptionDescriptor[] {
  const descriptors: AcpOptionDescriptor[] = [];
  let hasModel = false;
  let hasMode = false;

  for (const raw of source.configOptions ?? []) {
    if (typeof raw.id !== "string" || raw.id.length === 0) continue;
    const choices = normalizeChoices(raw.options);
    if (choices.length === 0 && raw.currentValue === undefined) continue;
    const base: AcpOptionDescriptor = {
      id: raw.id,
      name: typeof raw.name === "string" && raw.name.length > 0 ? raw.name : raw.id,
      role: inferOptionRole(raw),
      ...(raw.category !== undefined ? { category: raw.category } : {}),
      ...(raw.currentValue !== undefined ? { currentValue: raw.currentValue } : {}),
      options: choices,
    };
    const finalOption = dialect?.normalizeOption ? dialect.normalizeOption(base) : base;
    if (finalOption === undefined) continue;
    if (finalOption.role === "model") hasModel = true;
    if (finalOption.role === "mode") hasMode = true;
    descriptors.push(finalOption);
  }

  // Synthesize legacy `models` block when the agent did not expose a `model` configOption.
  if (
    !hasModel &&
    Array.isArray(source.models?.availableModels) &&
    source.models.availableModels.length > 0
  ) {
    const base: AcpOptionDescriptor = {
      id: LEGACY_MODEL_OPTION_ID,
      name: "Model",
      role: "model",
      category: "model",
      ...(source.models.currentModelId !== undefined
        ? { currentValue: source.models.currentModelId }
        : {}),
      options: source.models.availableModels.map((m) => ({
        value: m.modelId,
        name: m.name && m.name.length > 0 ? m.name : m.modelId,
        ...(m.description ? { description: m.description } : {}),
      })),
    };
    const finalOption = dialect?.normalizeOption ? dialect.normalizeOption(base) : base;
    if (finalOption !== undefined) descriptors.unshift(finalOption);
  }

  // Synthesize legacy `modes` block when the agent did not expose a `mode` configOption.
  if (
    !hasMode &&
    Array.isArray(source.modes?.availableModes) &&
    source.modes.availableModes.length > 0
  ) {
    const base: AcpOptionDescriptor = {
      id: LEGACY_MODE_OPTION_ID,
      name: "Mode",
      role: "mode",
      category: "mode",
      ...(source.modes.currentModeId !== undefined
        ? { currentValue: source.modes.currentModeId }
        : {}),
      options: source.modes.availableModes.map((m) => ({
        value: m.id,
        name: m.name && m.name.length > 0 ? m.name : m.id,
        ...(m.description ? { description: m.description } : {}),
      })),
    };
    const finalOption = dialect?.normalizeOption ? dialect.normalizeOption(base) : base;
    if (finalOption !== undefined) descriptors.push(finalOption);
  }

  return descriptors;
}
