// A mode switch is only real once it is on disk: memory first would let the
// panel show paper while the process keeps the live credentials, and a restart
// would restore the new mode even though the switch was never durable.

export function commitMode({ persisted, next, from, persistState }) {
  persisted.mode = next
  if (!persistState()) {
    persisted.mode = from
    return {
      ok: false,
      error: {
        status: 500,
        code: 'PERSIST_FAILED',
        message: '模式切换没有写入 state.json，已保持原模式；请检查磁盘/权限后重试。',
      },
    }
  }
  return { ok: true }
}
