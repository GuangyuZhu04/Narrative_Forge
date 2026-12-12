/** Keep drafts and preferences independent of the runtime's random loopback port. */
export interface DeviceStorageBridge {
  storageGet(key: string): string | null
  storageSet(key: string, value: string): void
  storageRemove(key: string): void
  storageKeys(): string
}

export function createDeviceStorage(bridge: DeviceStorageBridge): Storage {
  const keys = (): string[] => JSON.parse(bridge.storageKeys())
  return {
    get length() { return keys().length },
    getItem(key: string) { return bridge.storageGet(String(key)) },
    setItem(key: string, value: string) { bridge.storageSet(String(key), String(value)) },
    removeItem(key: string) { bridge.storageRemove(String(key)) },
    clear() { for (const key of keys()) bridge.storageRemove(key) },
    key(index: number) { return keys()[index] ?? null },
  }
}

if (typeof window !== 'undefined') {
  const bridge = (window as unknown as { AndroidBridge?: DeviceStorageBridge }).AndroidBridge
  if (bridge) {
    Object.defineProperty(window, 'localStorage', { value: createDeviceStorage(bridge), configurable: true })
  }
}
