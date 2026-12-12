const DATABASE_NAME = 'nwa_appearance'
const DATABASE_VERSION = 1
const STORE_NAME = 'wallpapers'
const CUSTOM_WALLPAPER_KEY = 'custom'

const openDatabase = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)

    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

export const loadCustomWallpaper = async (): Promise<Blob | null> => {
  if (window.AndroidBridge) {
    const response = await fetch('/api/mobile/wallpaper')
    if (response.status === 404 || response.status === 204) return null
    if (!response.ok) throw new Error('无法读取本机壁纸')
    return response.blob()
  }
  const database = await openDatabase()
  try {
    return await new Promise<Blob | null>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).get(CUSTOM_WALLPAPER_KEY)
      request.onsuccess = () => {
        resolve(request.result instanceof Blob ? request.result : null)
      }
      request.onerror = () => reject(request.error)
    })
  } finally {
    database.close()
  }
}

export const saveCustomWallpaper = async (image: Blob): Promise<void> => {
  if (window.AndroidBridge) {
    if (image.size > 5 * 1024 * 1024) throw new Error('壁纸不能超过 5 MB')
    const response = await fetch('/api/mobile/wallpaper', { method: 'PUT', body: image, headers: { 'Content-Type': image.type } })
    if (!response.ok) throw new Error('保存壁纸失败，请使用 5 MB 以内的 JPG、PNG、WebP 或 GIF 图片')
    return
  }
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).put(image, CUSTOM_WALLPAPER_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

export const deleteCustomWallpaper = async (): Promise<void> => {
  if (window.AndroidBridge) {
    const response = await fetch('/api/mobile/wallpaper', { method: 'DELETE' })
    if (!response.ok) throw new Error('删除壁纸失败')
    return
  }
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).delete(CUSTOM_WALLPAPER_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}
