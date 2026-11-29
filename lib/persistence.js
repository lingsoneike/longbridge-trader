// Small persistence helpers shared by tool handlers and panel mutations.
// They do not touch the filesystem themselves: callers pass a save function so
// the same rollback shape works for state, pipelines, crews and pools.

/** A persistence failure must not be reported as success. */
export function saveOrThrow(what, result) {
  if (result) return true
  throw new Error(`[PERSIST_FAILED] ${what}写不进磁盘：磁盘满/权限/文件被占用。内存里的改动重启后会丢失。`)
}

/** Snapshot objects before a panel mutation so a failed write can be undone. */
export function stateSnapshot(...objects) {
  return objects.map((object) => ({ object, snapshot: JSON.parse(JSON.stringify(object)) }))
}

export function restoreSnapshot(list) {
  for (const { object, snapshot } of list) {
    for (const key of Object.keys(object)) delete object[key]
    Object.assign(object, snapshot)
  }
}

export function commitPanelState(what, before, save) {
  try {
    saveOrThrow(what, save())
  } catch (error) {
    restoreSnapshot(before)
    throw error
  }
}
