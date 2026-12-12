let requests = 0
let running = false
const audiobookProjects = new Set<string>()
let jobTimer: ReturnType<typeof setTimeout> | undefined

function scheduleJobCheck() {
  if (jobTimer || !audiobookProjects.size || typeof window === 'undefined' || !window.AndroidBridge) return
  jobTimer = setTimeout(async () => {
    await Promise.allSettled([...audiobookProjects].map(async project => {
      const url = `/api/v1/projects/${encodeURIComponent(project)}/audiobook/jobs`
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
      if (response.status === 404) {
        audiobookProjects.delete(project)
        updateNative()
      } else if (response.ok) updateAudiobookJobs(url, await response.json())
    }))
    jobTimer = undefined
    scheduleJobCheck()
  }, 15_000)
}

function updateNative() {
  const needed = requests > 0 || audiobookProjects.size > 0
  if (needed === running) return
  try {
    window.AndroidBridge?.setKeepAlive(needed)
    running = needed
  } catch {
    // A system background-start restriction must never stop foreground writing.
  }
}

export function beginTask(): () => void {
  requests += 1
  updateNative()
  let finished = false
  return () => {
    if (finished) return
    finished = true
    requests = Math.max(0, requests - 1)
    updateNative()
  }
}

export function isGenerationRequest(url: string, method: string): boolean {
  return method.toUpperCase() !== 'GET' && /(?:novel-agent|ai-assist|ai-stream|novel-write|novel-polish|consistency|generate|expand|optimize|structure|reply|\/messages|\/import|\/test|audiobook\/(?:jobs|preview|voices\/design|config\/parse-docs))/.test(url)
}

export function updateAudiobookJobs(url: string, data: unknown) {
  const match = url.match(/\/projects\/([^/]+)\/audiobook\/jobs\/?$/)
  if (!match) return
  const result = data as { data?: { status: string }[]; status?: string }
  const jobs = Array.isArray(result.data) ? result.data : result.status ? [result] : []
  if (jobs.some(job => ['pending', 'queued', 'running', 'processing'].includes(job.status || ''))) audiobookProjects.add(match[1])
  else audiobookProjects.delete(match[1])
  updateNative()
  scheduleJobCheck()
}

/** Release a foreground-service lease after SSE consumption, cancellation or failure. */
export function trackResponse(response: Response, finish: () => void): Response {
  if (!response.body || !response.ok) { finish(); return response }
  const reader = response.body.getReader()
  let released = false
  const release = () => {
    if (released) return
    released = true
    reader.releaseLock()
    finish()
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const item = await reader.read()
        if (item.done) { release(); controller.close() }
        else controller.enqueue(item.value)
      } catch (error) { release(); controller.error(error) }
    },
    async cancel(reason) { try { await reader.cancel(reason) } finally { release() } },
  })
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

if (typeof window !== 'undefined' && window.AndroidBridge) {
  const originalFetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    const method = init?.method || (input instanceof Request ? input.method : 'GET')
    if (!isGenerationRequest(url, method)) return originalFetch(input, init)
    const finish = beginTask()
    try { return trackResponse(await originalFetch(input, init), finish) }
    catch (error) { finish(); throw error }
  }
}
