define('components/GoalPlanner', ['core/locale'], ({ t }) => {
  function GoalPlanner({ mode, readOnly, onDraft, onChat, onCancel, draft, save }) {
    const {scene=null, notes={}, review=false} = draft || {}
    const change = patch => save({ mode, scene, notes, review, ...patch })
    const [status, report] = React.useState('')
    const scenes = [
      [t('panel.plan.practice', '体验模拟交易'), t('panel.plan.learn', '想先练习什么？')],
      [t('panel.plan.analyze', '分析一个机会'), t('panel.plan.target', '关注哪家公司或行业？想弄清什么？')],
      [t('panel.plan.budget', '根据资金做计划'), t('panel.plan.amount', '可用多少钱？请注明币种和用途。')],
      [t('panel.plan.custom', '自己的想法'), t('panel.plan.idea', '你希望解决什么问题？')],
    ]
    const selected = scenes[scene]
    const answers = notes[scene] || []
    const questions = [selected?.[1], t('panel.plan.time', '打算观察或投入多久？'), t('panel.plan.risk', '能接受多少亏损？有什么要避开？')]
    const pending = status === 'pending'
    const steps = [t('panel.plan.start', '你想做什么？'), t('panel.plan.details', '补充目标'), t('panel.plan.check', '核对需求')]
    const step = !selected ? 0 : review ? 2 : 1
    const prompt = selected && [selected[0], ...questions.map((q, i) => `${q}\n${answers[i]?.trim() || t('panel.plan.unsure', '待确认')}`), '',
      t('panel.plan.policy', '请只做分析，先用通俗的话问清缺失信息，等我确认目标后再比较策略、依据、可能的亏损和何时应放弃。不要编造账户数据，不授权交易，不要下单、切换账户、修改设置或启动任何任务。')].join('\n')
    async function stage() {
      if (!onDraft || pending || !review) return
      report('pending')
      try {
        await onDraft({ prompt, whenDraftExists: 'keep' })
        report('done')
      } catch { report('error') }
    }
    function button(text, action, primary = false) {
      return h('button', { type: 'button', className: primary ? 'lbw-btn lbw-primary' : 'lbw-btn', onClick: action, disabled: pending }, text)
    }
    return h('section', { className: 'lbp-card' },
      h('div', { className: 'lbp-main' },
        h('h2', { 'aria-live': 'polite' }, selected ? selected[0] : steps[0]),
        h('div', { className: 'lbp-hint' }, selected ? t('panel.plan.optional', '不确定的地方可以留空，发送后由 Agent 追问。') : t('panel.plan.intro', '从一个目标开始，让 Agent 帮你比较方案和风险。')),
        !selected ? h('div', { className: 'lbp-grid' }, scenes.map(([name, hint], i) =>
          h('button', { type: 'button', key: i, className: 'lbp-choice', onClick: () => { change({scene:i}) } },
            h('strong', null, name), h('span', { className: 'lbp-hint' }, hint)))) :
          questions.map((q, i) => h('label', { key: i, className: 'lbp-field' }, q,
            h(i ? 'input' : 'textarea', { value: answers[i] || '', disabled: pending, maxLength: 800, onChange: e => {
              const next = answers.slice()
              next[i] = e.target.value
              change({notes:{ ...notes, [scene]: next },review:false})
              report('')
            } }))),
        h('div', { className: 'lbp-actions' },
          selected && button(t('panel.plan.change', '换个目标'), () => { change({scene:null,review:false}); report('') }),
          selected && !review && button(t('panel.plan.preview', '预览需求'), () => change({review:true}), true),
          draft && Object.keys(notes).length ? button(t('panel.desk.discard','放弃草稿'),()=>{ if(window.confirm(t('panel.desk.discardAsk','放弃当前账户未发送的需求？'))) { save(null);report('') } }) : onCancel && button(t('panel.plan.cancel', '取消'), onCancel)),
        h('div', { className: 'lbp-hint' }, mode === 'live' || readOnly ? t('panel.plan.safe', '仅做只读分析，不会自动发送或下单。') : t('panel.plan.local', '仅整理需求，不会自动发送或下单。'))),
      h('div', { className: 'lbp-side' },
        h('strong', null, review ? t('panel.plan.title', '对话草稿 · 未发送') : t('panel.plan.guide', '接下来')),
        !review ? h('ol', null, steps.map((item, i) => h('li', { key: i, 'aria-current': step === i ? 'step' : undefined }, item)),
          h('li', null, t('panel.plan.send', '在会话中确认后手动发送'))) :
          h('div', { className: 'lbp-review' },
            h('textarea', { autoFocus: true, readOnly: true, value: prompt, 'aria-label': steps[2], onFocus: e => e.target.select() }),
            h('div', { role: 'status', className: 'lbp-hint' }, !onDraft ? t('panel.plan.offline', '无法写入草稿。请复制上文，再返回会话粘贴。') :
              status === 'error' ? t('panel.plan.error', '未能写入，请检查已有草稿或手动复制上文。') :
              status === 'done' ? t('panel.plan.done', '请在会话中核对，已有草稿会保留。') : t('panel.plan.keep', '可修改回答后重新预览。已有草稿不会被覆盖。')),
            h('div', { className: 'lbp-actions' },
              onDraft && status !== 'done' && button(pending ? t('panel.plan.busy', '写入中…') : t('panel.plan.stage', '填入对话草稿'), stage, true),
              onChat && button(t('panel.plan.chat', '返回会话'), onChat)))))
  }
  return { GoalPlanner }
})
