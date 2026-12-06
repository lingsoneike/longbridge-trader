import { stableDigest } from './ledger-integrity.js'
import { evaluateCohort } from './episodes.js'

const invalid = message => Object.assign(new Error(`[TEAM_EXPERIMENT] ${message}`), {
  code: 'TEAM_EXPERIMENT', definitive: true,
})

function iso(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw invalid('Explicit timezone required')
  }
  return Date.parse(value)
}

export function installExperiments(db, { tx, get, event, hasResults, hasStrategies, hasJobs }) {
  const fields = hasStrategies ? ',s.version AS strategyVersion,s.digest AS strategyDigest' : ''
  const join = hasStrategies ? 'LEFT JOIN team_experiment_strategies s ON e.id=s.id' : ''
  const automatic = hasJobs ? ',j.nextAt AS nextEvaluationAt,j.lastReason AS evaluationBlocker' : ''
  const jobs = hasJobs ? 'LEFT JOIN team_experiment_jobs j ON e.id=j.id' : ''
  const projection = `SELECT e.*${fields}${automatic} FROM team_experiments e ${join} ${jobs}`
  const select = `${projection} WHERE e.pipeline=?`
  const find = (pipeline, id) => db.prepare(`${select} AND e.id=?`).get(pipeline, id)
  const result = (pipeline, id) => {
    if (!hasResults) return null
    const row = db.prepare(
      'SELECT r.result FROM team_experiment_results r JOIN team_experiments e ON e.id=r.id WHERE e.pipeline=? AND e.id=?',
    ).get(pipeline, id)
    return row ? JSON.parse(row.result) : null
  }
  function freeze(experiment, evaluation, now, automatic = false) {
    return tx(() => {
      const { pipeline, id } = experiment
      const existing = result(pipeline, id)
      if (existing) return existing
      const snapshot = { ...evaluation, frozen: true, frozenAt: now, autoFrozen: automatic }
      db.prepare('INSERT INTO team_experiment_results VALUES(?,?)').run(id, JSON.stringify(snapshot))
      if (hasJobs) db.prepare('DELETE FROM team_experiment_jobs WHERE id=?').run(id)
      event(pipeline, 'experiment.frozen', now, { id, dataHash: evaluation.dataHash, status: evaluation.status, autoFrozen: automatic })
      return snapshot
    })
  }

  return {
    find, result,
    list: pipeline => db.prepare(`${select} ORDER BY e.registeredAt DESC,e.id`).all(pipeline),
    register(pipeline, input, now, strategy) { return tx(() => {
      const { label, digest, cutoff, endAt, autoFreeze = false } = input
      const config = get(pipeline)
      if (!config || config.digest !== digest || !/^[a-f0-9]{64}$/.test(digest) ||
          typeof label !== 'string' || !label.trim() || label.length > 120 || /[\r\n\x00-\x1f]/.test(label) ||
          typeof autoFreeze !== 'boolean') {
        throw invalid('Valid label and current configuration digest required')
      }
      const start = iso(cutoff), end = iso(endAt)
      if (start <= now || end <= start + 24 * 3600000 || end > now + 366 * 86400000) {
        throw invalid('Future cutoff and observation end (after 24h embargo, within one year) required')
      }
      const data = { pipeline, digest, label: label.trim(), registeredAt: now, cutoff: start, endAt: end }
      const id = stableDigest(data)
      db.prepare('INSERT INTO team_experiments(id,pipeline,digest,label,registeredAt,cutoff,endAt) VALUES(?,?,?,?,?,?,?)')
        .run(id, pipeline, digest, data.label, now, start, end)
      if (strategy) db.prepare('INSERT INTO team_experiment_strategies VALUES(?,?,?)').run(id, strategy.version, strategy.digest)
      if (autoFreeze) db.prepare('INSERT INTO team_experiment_jobs(id,nextAt) VALUES(?,?)').run(id, end)
      event(pipeline, 'experiment.registered', now, { id, digest, cutoff: start, endAt: end, strategy, autoFreeze })
      return { id, ...data, ...(strategy ? { strategy } : {}), autoFreeze, status: 'observation-only', promotionAllowed: false }
    }) },
    freeze(pipeline, id, expectedDigest, now, evaluate) {
      const confirmed = report => {
        if (expectedDigest !== report.snapshotDigest) throw invalid('Evaluation changed; preview it again')
        return report
      }
      const previous = result(pipeline, id)
      if (previous) return confirmed(previous)
      const experiment = find(pipeline, id)
      const evaluation = confirmed(evaluate(experiment))
      if (evaluation.status === 'data-quality-blocked') return evaluation
      return confirmed(freeze(experiment, evaluation, now))
    },
    runDue(now, evaluate) {
      if (!hasJobs) return []
      const due = db.prepare(`${projection} WHERE j.nextAt<=? ORDER BY j.nextAt,e.id LIMIT 2`).all(now)
      const outcomes = []
      for (const experiment of due) {
        let reason = 'data-quality-blocked'
        try {
          const evaluation = evaluate(experiment)
          if (evaluation.status !== 'data-quality-blocked') {
            outcomes.push(freeze(experiment, evaluation, now, true))
            continue
          }
        } catch (error) {
          reason = error.code || 'TEAM_EXPERIMENT_EVALUATION'
        }
        tx(() => {
          db.prepare('UPDATE team_experiment_jobs SET nextAt=?,lastReason=? WHERE id=?').run(now + 15 * 60000, reason, experiment.id)
          if (experiment.evaluationBlocker !== reason) event(experiment.pipeline, 'experiment.deferred', now, { id: experiment.id, reason })
        })
      }
      return outcomes
    },
  }
}

export function evaluateRegistered(report, experiment, now) {
  if (!experiment || experiment.pipeline !== report.pipeline) throw invalid('Unknown experiment')
  if (now < experiment.endAt) throw invalid('Observation window not finished')
  const strategy = experiment.strategy ?? (experiment.strategyVersion && experiment.strategyDigest
    ? { version: experiment.strategyVersion, digest: experiment.strategyDigest }
    : null)
  const result = evaluateCohort(report, {
    digest: experiment.digest, cutoff: new Date(experiment.cutoff).toISOString(),
    trainBefore: experiment.registeredAt, endAt: experiment.endAt, strategy,
  })
  const evaluation = {
    ...result, experimentId: experiment.id, registeredAt: experiment.registeredAt, endAt: experiment.endAt,
    strategy, registered: true, frozen: false, promotionAllowed: false,
    note: '前瞻观察使用登记的窗口和策略声明。估计结果仅供探索，发布权限关闭。',
  }
  return { ...evaluation, snapshotDigest: stableDigest(evaluation) }
}
