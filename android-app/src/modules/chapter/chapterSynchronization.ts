/** Coordinate reads across the two cached chapter editors during navigation. */
const writes = new Map<string, Set<Promise<unknown>>>()
const chapterKey = (projectId: string, chapterId: string) => `${projectId}:${chapterId}`

export function trackChapterWrite<T>(projectId: string, chapterId: string, write: Promise<T>): Promise<T> {
  const key = chapterKey(projectId, chapterId)
  const pending = writes.get(key) || new Set<Promise<unknown>>()
  pending.add(write)
  writes.set(key, pending)
  const release = () => {
    pending.delete(write)
    if (pending.size === 0 && writes.get(key) === pending) writes.delete(key)
  }
  // Register both handlers so failed background writes never create an unhandled rejection.
  void write.then(release, release)
  return write
}

export async function waitForChapterWrites(projectId: string, chapterId?: string): Promise<void> {
  // Route cleanup effects enqueue their final save before this microtask resumes.
  await Promise.resolve()
  while (true) {
    const pending = chapterId ? [...(writes.get(chapterKey(projectId, chapterId)) ?? [])]
      : [...writes].filter(([key]) => key.startsWith(projectId + ':')).flatMap(([, tasks]) => [...tasks])
    if (!pending.length) return
    await Promise.allSettled(pending)
  }
}
