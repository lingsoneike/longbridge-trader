// api — core/api
define('core/api', ['core/constants'], (constants) => {
const { BASE } = constants
  async function api(path, init, timeoutMs = 20000) {
    // Every call gets a deadline: without one a hung request leaves the panel
    // spinning forever and the dialog unclosable.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(`${BASE}${path}`, {
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        ...init,
        signal: init?.signal || controller.signal,
      })
      let payload = null
      try {
        payload = await response.json()
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw Object.assign(new Error(`HTTP ${response.status}：返回不是 JSON`), { status: response.status, code: 'NON_JSON' })
      }
      if (!response.ok || !payload?.ok) {
        const error = new Error(payload?.error?.message || `HTTP ${response.status}`)
        error.code = payload?.error?.code || 'HTTP_ERROR'
        error.status = response.status
        throw error
      }
      return payload.data
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw Object.assign(new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒没有回应）：服务可能卡住了，稍后再试。`), { code: 'REQUEST_TIMEOUT' })
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  return { api }
})
