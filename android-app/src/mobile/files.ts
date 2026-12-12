export async function saveBlob(blob: Blob, filename: string): Promise<void> {
  if (window.AndroidBridge) {
    if (blob.size > 32 * 1024 * 1024) throw new Error('文件超过 32 MB，请按章节分批导出。')
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = () => reject(new Error('未能读取导出文件，请重试。'))
      reader.readAsDataURL(blob)
    })
    window.AndroidBridge.saveBase64(filename, blob.type || 'application/octet-stream', base64)
    return
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function openExternal(address: string): boolean {
  let url: URL
  try { url = new URL(address) } catch { return false }
  if (url.protocol !== 'https:') return false
  if (window.AndroidBridge) { window.AndroidBridge.openExternal(url.href); return true }
  // noopener intentionally yields no Window reference; it does not signal failure.
  window.open(url.href, '_blank', 'noopener,noreferrer')
  return true
}
