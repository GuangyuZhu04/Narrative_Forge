const labels = new Map([
  ['none', '关闭'], ['minimal', '极低'], ['low', '低'], ['medium', '中'],
  ['high', '高'], ['xhigh', '极高'], ['max', '最高'],
  ['0', '关闭'], ['-1', '动态预算'],
])

export function thinkingLevelLabel(level: string): string {
  return labels.get(level.toLowerCase()) ?? (/^\d+$/.test(level) ? level + ' tokens' : level)
}

export function thinkingHeaders(depth?: string): Record<string, string> {
  return depth ? { 'X-Thinking-Depth': depth } : {}
}
