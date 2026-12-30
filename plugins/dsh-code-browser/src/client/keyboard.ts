export function panelShortcutKey(event: KeyboardEvent): string | null {
  const element = event.target as HTMLElement | null;
  if (
    event.defaultPrevented ||
    event.isComposing ||
    element?.tagName === "INPUT" ||
    element?.tagName === "TEXTAREA" ||
    element?.tagName === "SELECT" ||
    element?.isContentEditable === true
  )
    return null;
  return event.key.toLowerCase();
}

const pickerLimits = { files: 80, "doc-symbols": 120, "ws-symbols": 100 };

export function visiblePickerItems<T>(mode: keyof typeof pickerLimits, items: readonly T[]) {
  return items.slice(0, pickerLimits[mode]);
}

export function movePickerSelection(index: number, count: number, step: 1 | -1): number {
  return count === 0 ? 0 : (index + step + count) % count;
}
