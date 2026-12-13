window.__ModuleLoader__.load({
  id: 'dsh-cc-relay',
  factory(require) {
    const { createElement: h, useEffect, useId, useRef, useState } = require('react')
    const sources = ['tags', 'claudeCode', 'codex', 'anthropic', 'openaiChat', 'openaiResponses']
    const labels = {
      zh: {
        title: '思考转换统计', total: '已转换的思考块',
        scope: '累计当前 DSH 宿主自本次启用以来的转换，不含模型原生思考。刷新页面不清零；重启 DSH 或重新启用插件会清零。',
        loading: '正在读取转换统计…', ready: '统计已同步。',
        unavailable: '暂时无法读取统计，将自动重试。', stale: '更新失败，当前显示上次读取的统计，将自动重试。',
        tags: '思考标签', claudeCode: 'Claude Code / Agent SDK', codex: 'Codex',
        anthropic: 'Anthropic Messages', openaiChat: 'OpenAI Chat Completions', openaiResponses: 'OpenAI Responses',
      },
      en: {
        title: 'Reasoning conversions', total: 'Converted reasoning blocks',
        scope: 'Counts this DSH host since activation, excluding native reasoning. Reloading this page keeps the count; restarting DSH or re-enabling the plugin resets it.',
        loading: 'Loading conversion statistics…', ready: 'Statistics synced.',
        unavailable: 'Could not load statistics. Will retry automatically.', stale: 'Showing the last available counts. Will retry automatically.',
        tags: 'Reasoning tags', claudeCode: 'Claude Code / Agent SDK', codex: 'Codex',
        anthropic: 'Anthropic Messages', openaiChat: 'OpenAI Chat Completions', openaiResponses: 'OpenAI Responses',
      },
    }
    const row = {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16,
      minHeight: 36, padding: '6px 2px', borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
      fontSize: 13, lineHeight: '20px',
    }
    const secondary = { color: 'var(--dsw-alias-label-secondary)' }
    const valueStyle = { margin: 0, flexShrink: 0, textAlign: 'end', fontVariantNumeric: 'tabular-nums' }
    const statusStyle = { ...secondary, margin: 0, fontSize: 13, lineHeight: '20px' }
    const visuallyHidden = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }
    const validCount = n => Number.isSafeInteger(n) && n >= 0

    function Statistics({ t }) {
      const [{ stats, failed }, setState] = useState({ stats: undefined, failed: false })
      useEffect(() => {
        const controller = new AbortController()
        let timer
        async function refresh() {
          try {
            const result = await fetch('api/dsh-cc-relay/reasoning-conversions', {
              cache: 'no-store', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
            })
            if (!result.ok) throw new Error('Statistics unavailable')
            const data = await result.json()
            if (!validCount(data?.total) || !sources.every(key => validCount(data.bySource?.[key])) ||
                sources.reduce((sum, key) => sum + data.bySource[key], 0) !== data.total) throw new Error('Invalid statistics')
            if (!controller.signal.aborted) setState(previous => !previous.failed &&
              previous.stats?.total === data.total && sources.every(key => previous.stats.bySource[key] === data.bySource[key])
              ? previous : { stats: data, failed: false })
          } catch {
            if (!controller.signal.aborted) setState(previous => previous.failed ? previous : { ...previous, failed: true })
          } finally {
            if (!controller.signal.aborted) timer = setTimeout(refresh, 5000)
          }
        }
        void refresh()
        return () => { controller.abort(); clearTimeout(timer) }
      }, [])
      const renderRow = (key, count, total = false) => h('div', { key, style: row },
        h('dt', { style: total ? { fontWeight: 600 } : secondary }, t(key)),
        h('dd', { style: total ? { ...valueStyle, fontWeight: 600 } : valueStyle }, count.toLocaleString()),
      )
      return h('section', { 'aria-label': t('title'), style: { display: 'grid', gap: 8 } },
        h('h4', { style: { margin: 0, fontSize: 14, lineHeight: '20px', fontWeight: 500 } }, t('title')),
        h('p', { style: { ...secondary, margin: 0, fontSize: 12, lineHeight: '18px' } }, t('scope')),
        h('p', { role: 'status', style: stats && !failed ? visuallyHidden : statusStyle },
          t(failed ? (stats ? 'stale' : 'unavailable') : (stats ? 'ready' : 'loading'))),
        stats && h('dl', { style: { margin: 0 } }, renderRow('total', stats.total, true), ...sources.map(key => renderRow(key, stats.bySource[key]))),
      )
    }

    const messagesLabels = {
      zh: {
        addRoute: '添加模型', closePicker: '关闭模型选择', removeRoute: '移除模型',
        searchModels: '搜索模型或提供方', selectedRoutes: '已启用的模型', availableModels: '可选模型',
        useMessages: '选择后立即保存。请确认该网关支持此模型的 Anthropic Messages 和相同的 API Key。',
        routesLoading: '正在读取模型设置…', catalogLoading: '正在加载可选模型…', savingRoute: '正在保存…',
        routesEmpty: '尚未选择模型。仅支持已配置的兼容网关模型。',
        catalogEmpty: '没有可添加的兼容网关模型。', noMatches: '没有匹配的模型。',
        catalogPartial: '部分提供方的模型列表未能读取，请关闭后重新打开选择器重试。',
        readOnly: '当前设置只读。', retry: '重新读取',
        added: '已保存，所选模型的后续请求将使用 /v1/messages。',
        removed: '已移除，后续请求将使用模型原有协议。',
        readFailed: '无法读取模型设置。', writeUnknown: '未能确认是否保存成功。请重新读取设置。',
        invalidRequest: '模型或操作无效。', unavailable: '模型设置暂不可用。',
        modelNotEligible: '该模型已不符合切换条件。', limitReached: '已达到可启用的模型数量上限。',
        saveFailed: '设置保存失败。请重新读取设置。',
      },
      en: {
        addRoute: 'Add model', closePicker: 'Close model picker', removeRoute: 'Remove model',
        searchModels: 'Search models or providers', selectedRoutes: 'Enabled models', availableModels: 'Available models',
        useMessages: 'Selecting saves immediately. Confirm that this gateway accepts Anthropic Messages and the same API key for this model.',
        routesLoading: 'Loading model settings…', catalogLoading: 'Loading available models…', savingRoute: 'Saving…',
        routesEmpty: 'No models selected. Only configured models on compatible gateways are supported.',
        catalogEmpty: 'No compatible gateway models to add.', noMatches: 'No matching models.',
        catalogPartial: 'Some providers could not be loaded. Close and reopen the picker to retry.',
        readOnly: 'Settings are read-only.', retry: 'Reload settings',
        added: 'Saved. New requests for this model will use /v1/messages.',
        removed: 'Removed. New requests will use the model’s original protocol.',
        readFailed: 'Could not load model settings.', writeUnknown: 'Could not confirm the save. Reload settings to check.',
        invalidRequest: 'The model or action is invalid.', unavailable: 'Model settings are currently unavailable.',
        modelNotEligible: 'This model is no longer eligible.', limitReached: 'The enabled model limit has been reached.',
        saveFailed: 'Could not save settings. Reload settings to check.',
      },
    }
    const routePath = 'api/dsh-cc-relay/messages-routes'
    const requestOptions = { cache: 'no-store', mode: 'same-origin', credentials: 'same-origin', redirect: 'error' }
    const routeErrors = {
      INVALID_REQUEST: 'invalidRequest', UNAVAILABLE: 'unavailable', MODEL_NOT_ELIGIBLE: 'modelNotEligible',
      LIMIT_REACHED: 'limitReached', SAVE_FAILED: 'saveFailed',
    }
    const validRoute = value => typeof value?.provider === 'string' && typeof value?.model === 'string'
    const routeKey = ({ provider, model }) => JSON.stringify([provider, model])
    const providerLabel = (provider, name) => name && name !== provider ? `${name} · ${provider}` : provider
    const routeLabel = ({ provider, model }, names) => `${names?.modelName || model} (${providerLabel(provider, names?.providerName)})`
    const grid = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' }
    const wrap = { minWidth: 0, overflowWrap: 'anywhere' }
    const control = {
      font: 'inherit', color: 'inherit', background: 'transparent',
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, boxSizing: 'border-box',
      minHeight: 32, padding: '4px 8px',
    }
    const iconControl = { ...control, flex: '0 0 32px', width: 32, padding: 0, fontSize: 18, lineHeight: 1 }
    const availabilityStyle = disabled => ({ cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1 })
    const listStyle = { ...grid, listStyle: 'none', margin: 0, padding: 0 }

    async function routeRequest(url, options, fallback, withCatalog = false) {
      try {
        const response = await fetch(url, { ...requestOptions, ...options })
        const data = await response.json()
        if (data?.ok === false && typeof data.code === 'string' && Object.hasOwn(routeErrors, data.code)) {
          return { error: routeErrors[data.code] }
        }
        if (response.ok && data?.ok === true && typeof data.writable === 'boolean' &&
            Array.isArray(data.routes) && data.routes.every(validRoute) &&
            (!withCatalog || (Array.isArray(data.models) && data.models.every(model => validRoute(model) &&
              typeof model.providerName === 'string' && typeof model.modelName === 'string')))) {
          return { data }
        }
      } catch {
        // A lost response is not evidence that a mutation failed.
      }
      return { error: fallback }
    }

    function MessagesRoutes({ t }) {
      const [view, setView] = useState({ snapshot: null, models: [], loading: true, saving: false, error: null, notice: null })
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const id = useId()
      const mounted = useRef(false)
      const reader = useRef(null)
      const writing = useRef(false)
      const nextFocus = useRef(null)
      const heading = useRef(null)
      const toggle = useRef(null)
      const search = useRef(null)
      const picker = useRef(null)
      const routeList = useRef(null)
      const retry = useRef(null)
      const { snapshot, models, loading, saving, error, notice } = view
      const canEdit = snapshot?.writable === true && !loading && !saving && !error

      async function load(withCatalog) {
        reader.current?.abort()
        const controller = new AbortController()
        reader.current = controller
        setView(previous => ({ ...previous, loading: true, notice: null }))
        const result = await routeRequest(withCatalog ? `${routePath}?catalog=1` : routePath, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        }, 'readFailed', withCatalog)
        if (controller.signal.aborted) return
        reader.current = null
        setView(previous => ({ ...previous, loading: false, error: result.error || null,
          ...(result.data && { snapshot: result.data }),
          ...(result.data && withCatalog && { models: result.data.models, catalogPartial: result.data.catalogPartial === true }),
        }))
      }

      useEffect(() => {
        mounted.current = true
        void load(false)
        return () => { mounted.current = false; reader.current?.abort() }
      }, [])

      function focusToggle() {
        const target = toggle.current
        if (target && target.getAttribute('aria-disabled') !== 'true') target.focus()
        else (retry.current || heading.current)?.focus()
      }

      useEffect(() => {
        const target = nextFocus.current
        nextFocus.current = null
        if (target === 'search') search.current?.focus()
        else if (target === 'retry') retry.current?.focus()
        else if (target === 'toggle') focusToggle()
        else if (typeof target === 'number') {
          const buttons = routeList.current?.querySelectorAll('button')
          const button = buttons?.[Math.min(target, buttons.length - 1)]
          if (button?.getAttribute('aria-disabled') === 'false') button.focus()
          else focusToggle()
        }
      }, [open, view])

      function closePicker() {
        if (reader.current) {
          reader.current.abort()
          reader.current = null
          setView(previous => ({ ...previous, loading: false }))
        }
        nextFocus.current = 'toggle'
        setOpen(false)
      }

      function togglePicker() {
        if (open) return closePicker()
        if (!canEdit || reader.current || writing.current) return
        nextFocus.current = 'search'
        setQuery('')
        setOpen(true)
        void load(true)
      }

      async function changeRoute(action, route, source, index) {
        if (!canEdit || reader.current || writing.current) return
        writing.current = true
        setView(previous => ({ ...previous, saving: true, notice: null }))
        const { provider, model } = route
        const result = await routeRequest(routePath, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, provider, model }), signal: AbortSignal.timeout(10000),
        }, 'writeUnknown')
        writing.current = false
        if (!mounted.current) return
        const focused = source.ownerDocument.activeElement
        const shouldRestore = source === focused || (action === 'add' && picker.current?.contains(focused))
        if (result.error) {
          if (shouldRestore) nextFocus.current = 'retry'
          setView(previous => ({ ...previous, saving: false, error: result.error }))
          return
        }
        if (shouldRestore) nextFocus.current = action === 'add' ? 'toggle' : index
        if (action === 'add') setOpen(false)
        setView(previous => ({ ...previous, saving: false, snapshot: result.data,
          notice: action === 'add' ? 'added' : 'removed',
        }))
      }

      const knownModels = new Map(models.map(model => [routeKey(model), model]))
      const routes = snapshot?.routes || []
      const activeRoutes = new Set(routes.map(routeKey))
      const groups = new Map()
      const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
      let availableCount = 0
      for (const entry of models) {
        if (activeRoutes.has(routeKey(entry))) continue
        availableCount++
        const text = [entry.provider, entry.providerName, entry.model, entry.modelName].join(' ').toLowerCase()
        if (!terms.every(term => text.includes(term))) continue
        if (!groups.has(entry.provider)) groups.set(entry.provider, [])
        groups.get(entry.provider).push(entry)
      }

      function moveModelFocus(event) {
        if (event.nativeEvent.isComposing || !canEdit || !['ArrowDown', 'ArrowUp'].includes(event.key)) return
        const buttons = Array.from(picker.current.querySelectorAll('button'))
        if (!buttons.length) return
        const current = buttons.indexOf(event.target)
        if (current < 0 && event.target !== search.current) return
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        if (current === 0 && step < 0) search.current?.focus()
        else buttons[current < 0 && step < 0 ? buttons.length - 1 : Math.min(current + step, buttons.length - 1)]?.focus()
      }

      return h('section', {
        'aria-labelledby': `${id}-heading`, style: { ...grid, gap: 8 },
        onKeyDown: event => {
          if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            closePicker()
          }
        },
      },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
          h('h4', { id: `${id}-heading`, ref: heading, tabIndex: -1,
            style: { ...wrap, margin: 0, fontSize: 14, lineHeight: '20px', fontWeight: 500 } }, '/v1/messages'),
          h('button', { type: 'button', ref: toggle, 'aria-expanded': open, 'aria-controls': open ? `${id}-picker` : undefined,
            'aria-label': t(open ? 'closePicker' : 'addRoute'), title: t(open ? 'closePicker' : 'addRoute'),
            'aria-disabled': !open && !canEdit, tabIndex: !open && !canEdit ? -1 : undefined,
            style: { ...iconControl, ...availabilityStyle(!open && !canEdit) },
            onClick: togglePicker,
          }, open ? '−' : '＋'),
        ),
        routes.length > 0 && h('ul', { ref: routeList, 'aria-label': t('selectedRoutes'), style: listStyle },
          routes.map((route, index) => {
            const names = knownModels.get(routeKey(route))
            return h('li', { key: routeKey(route), style: { ...row, gap: 8 } },
              h('div', { style: wrap },
                h('div', null, names?.modelName || route.model),
                h('div', { style: { ...secondary, fontSize: 12 } }, providerLabel(route.provider, names?.providerName)),
              ),
              h('button', { type: 'button', 'aria-disabled': !canEdit, tabIndex: !canEdit ? -1 : undefined,
                'aria-label': `${t('removeRoute')}: ${routeLabel(route, names)}`, title: t('removeRoute'),
                style: { ...iconControl, ...availabilityStyle(!canEdit) },
                onClick: event => void changeRoute('remove', route, event.currentTarget, index),
              }, '×'),
            )
          }),
        ),
        snapshot && routes.length === 0 && h('p', { style: statusStyle }, t('routesEmpty')),
        snapshot?.writable === false && h('p', { style: statusStyle }, t('readOnly')),
        open && h('div', { id: `${id}-picker`, ref: picker, onKeyDown: moveModelFocus, style: { ...grid, gap: 6 } },
          h('input', { ref: search, type: 'search', value: query, placeholder: t('searchModels'),
            'aria-label': t('searchModels'), autoComplete: 'off', onChange: event => setQuery(event.target.value),
            style: { ...control, width: '100%', minWidth: 0 },
          }),
          !loading && !error && view.catalogPartial && h('p', { role: 'status', style: statusStyle }, t('catalogPartial')),
          !loading && !error && snapshot?.writable && (groups.size > 0
            ? h('div', { 'aria-label': t('availableModels'), 'aria-describedby': `${id}-effect`, role: 'group',
              style: { ...grid, gap: 8, maxHeight: 280, overflowY: 'auto', padding: 3 } },
              h('p', { id: `${id}-effect`, style: statusStyle }, t('useMessages')),
              Array.from(groups, ([provider, entries], index) => h('div', {
                key: provider, role: 'group', 'aria-labelledby': `${id}-provider-${index}`, style: { ...grid, gap: 4 },
              },
                h('h5', { id: `${id}-provider-${index}`, style: { ...statusStyle, ...wrap, fontWeight: 500 } }, providerLabel(provider, entries[0].providerName)),
                h('ul', { style: { ...listStyle, gap: 4 } }, entries.map(entry => h('li', { key: routeKey(entry), style: wrap },
                  h('button', { type: 'button', 'aria-disabled': !canEdit, tabIndex: !canEdit ? -1 : undefined,
                    style: { ...control, ...wrap, ...availabilityStyle(!canEdit), width: '100%', textAlign: 'start' },
                    onClick: event => void changeRoute('add', entry, event.currentTarget),
                  }, entry.modelName || entry.model,
                  entry.modelName && entry.modelName !== entry.model && h('span', { style: { ...secondary, display: 'block', fontSize: 12 } }, entry.model)),
                ))),
              )),
            )
            : h('p', { role: 'status', style: statusStyle }, t(availableCount ? 'noMatches' : 'catalogEmpty'))),
        ),
        h('p', { role: 'status', style: loading || saving || notice ? statusStyle : visuallyHidden },
          saving ? t('savingRoute') : loading ? t(open ? 'catalogLoading' : 'routesLoading') : notice ? t(notice) : ''),
        error && h('div', { style: { ...grid, gap: 6, justifyItems: 'start' } },
          h('p', { role: 'alert', style: statusStyle }, t(error)),
          h('button', { type: 'button', ref: retry, 'aria-disabled': loading,
            style: { ...control, ...availabilityStyle(loading) }, onClick: () => {
            if (loading || reader.current || writing.current) return
            if (open) search.current?.focus()
            else heading.current?.focus()
            void load(open)
          } }, t('retry')),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('ccRelayStats', {
          zh: { ...labels.zh, ...messagesLabels.zh }, en: { ...labels.en, ...messagesLabels.en },
        }), 'cc-relay: detail locale')
        ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
          name: 'plugins.detail.section', id: 'cc-relay-reasoning-stats', locale: 'ccRelayStats',
        }, ({ subject, t }) => subject.kind === 'bundle' && subject.pkg.name === 'dsh-cc-relay'
          ? h('div', { style: { ...grid, gap: 20 } }, h(Statistics, { t }), h(MessagesRoutes, { t }))
          : null))
      },
    }
  },
})
