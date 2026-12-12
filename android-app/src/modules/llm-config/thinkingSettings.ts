export type ThinkingSettings = {
  thinking_depth: string | null
  thinking_levels?: string[] | null
}

// null follows the model's built-in capabilities. An empty list explicitly disables selection.
export function thinkingSettings(
  customText: string | null,
  modelLevels: string[],
  selected: string,
) {
  const custom = customText === null
    ? null
    : [...new Set(customText.split(/[,，\s]+/).filter(Boolean))]
  const levels = custom ?? modelLevels
  const invalid = levels.length > 32 || levels.some(level => !/^[a-zA-Z0-9_-]{1,32}$/.test(level))
  return {
    invalid,
    levels: invalid ? [] : levels,
    thinking_levels: custom,
    thinking_depth: !invalid && levels.includes(selected) ? selected : null,
  }
}
