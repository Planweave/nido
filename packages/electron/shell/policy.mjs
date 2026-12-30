// Native frame events, application menu, tray and shortcuts share one transition guard.
export function lifecycle(ui) {
  let pending = false, stopping = false, acknowledged = false
  function background() {
    acknowledged = true
    ui.background(ui.canHide())
  }
  async function request(kind) {
    if (pending || stopping) return
    pending = true
    try {
      if (kind === 'close') {
        if (!ui.canHide() || acknowledged) return background()
        const choice = await ui.prompt('close')
        if (choice === 'background') return background()
        if (choice !== 'quit') return
      }
      let warn = true
      try { warn = (await ui.needsWarning()) !== false } catch { /* unavailable: confirm */ }
      if (warn) {
        const choice = await ui.prompt('quit')
        if (choice === 'background') return background()
        if (choice !== 'quit') return
      }
      stopping = true
      await ui.stop()
    } finally { pending = false }
  }
  return {
    open() { if (!stopping) ui.show() },
    close: () => request('close'), quit: () => request('quit'),
  }
}

export function fitBounds(saved, [primary, ...others]) {
  const valid = saved && ['x','y','width','height'].every(k => Number.isSafeInteger(saved[k]))
  const area = (valid && [primary,...others].find(d => saved.x >= d.x && saved.x < d.x+d.width &&
    saved.y >= d.y && saved.y < d.y+d.height)) || primary
  const width = Math.min(area.width, Math.max(900, valid ? saved.width : 1340))
  const height = Math.min(area.height, Math.max(600, valid ? saved.height : 900))
  const position = (start, room, old) => valid ? Math.max(start, Math.min(old, start+room)) : start+Math.floor(room/2)
  return {x:position(area.x,area.width-width,saved?.x), y:position(area.y,area.height-height,saved?.y),width,height}
}

export function isBoard(raw, origin) {
  try {
    const u = new URL(raw)
    return u.origin === origin && u.protocol === 'http:' && !u.username && !u.password && u.pathname === '/' && !u.search
  } catch { return false }
}

export function parseAction(req) {
  const count = Object.keys(req ?? {}).length
  if (req?.type === 'folder' && count === 1) return req
  if (req?.type === 'save' && count === 3 && typeof req.name === 'string' &&
    /^[^/\\:\x00-\x1f]{1,240}$/u.test(req.name) && !/^\.+$/.test(req.name) && typeof req.text === 'string' && req.text.length <= 16*1024*1024) return req
  if (req?.type === 'credential' && count === 3 && typeof req.id === 'string' && /^[\w.-]{1,160}$/.test(req.id) &&
      typeof req.endpoint === 'string' && req.endpoint.length <= 2048 && !/[\x00-\x20]/.test(req.endpoint)) {
    const url = new URL(req.endpoint)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) return req
  }
  throw Error('不支持的桌面请求')
}

export function storageReady(api, platform) {
  if (!api.isEncryptionAvailable()) return false
  return platform !== 'linux' || ['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(api.getSelectedStorageBackend())
}
