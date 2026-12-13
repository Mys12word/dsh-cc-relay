import { LlmRuntime, LlmError, INVALID_CREDENTIAL_CODE, resolveImageAttachmentAccess, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'

export const MESSAGES_ROUTE = '/api/dsh-cc-relay/messages-routes'
export const MAX_ROUTES = 128
const PI_AI = '@deepseek-ai/dsh-llm-pi-ai'
const SWITCHABLE = new Set(['openai-completions', 'openai-responses'])
const MESSAGES_COMPAT = new Set(['supportsEagerToolInputStreaming', 'supportsLongCacheRetention',
  'supportsCacheControlOnTools', 'supportsTemperature', 'forceAdaptiveThinking', 'supportsStrictTools',
  'supportsMessageThreads'])
const owns = (record, key) => record != null && Object.hasOwn(record, key)
export const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)
const same = (left, right) => left.provider === right.provider && left.model === right.model
const invalid = () => new LlmError('This configured model is not available on the Messages route.', 'INVALID_CONFIG')

export function messagesEndpoint(baseURL) {
  if (typeof baseURL !== 'string' || !baseURL) return
  let url
  try { url = new URL(baseURL) } catch { return }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username || url.password ||
      url.search || url.hash || /%2f|%5c/i.test(url.pathname)) return
  const prefix = url.pathname.replace(/\/+$/, '').replace(/\/v1(?:\/(?:chat\/completions|responses))?$/, '')
  return { baseURL: `${url.origin}${prefix}`, path: `${prefix}/v1/messages`, origin: url.origin }
}

function profileReader(ctx) {
  const editor = ctx.get('configEditor')
  if (typeof editor?.entries !== 'function') return new Map()
  // Cordis compiles FiberState.ACTIVE (2) as a const enum, not a JS export.
  const owners = new Map(editor.entries().filter(entry => entry.options.name === PI_AI && entry.fiber?.state === 2)
    .map(entry => [entry.options.id, entry.fiber.effectiveConfig?.providers?.get?.()]))
  const profiles = new Map()
  for (const entry of ctx.llm.listConfigurableProviders()) {
    const { provider, settingsNs, settingsPath, declared, error } = entry
    if (declared !== true || error || settingsPath.length !== 2 || settingsPath[0] !== 'providers' || settingsPath[1] !== provider) continue
    const providers = owners.get(settingsNs)
    if (!owns(providers, provider)) continue
    const profile = providers[provider]
    if (!SWITCHABLE.has(profile?.api) || !messagesEndpoint(profile.baseURL) ||
        typeof profile.apiKeyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(profile.apiKeyEnv) ||
        !Array.isArray(profile.models)) continue
    profiles.set(provider, profile)
  }
  return profiles
}

function hasModel(profile, id) { return profile?.models?.some(entry => entry?.id === id) === true }
const specialThinking = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
function modelProfile(raw, options, endpoint) {
  const entry = raw.models.find(model => model.id === options.model)
  if (!entry) throw invalid()
  const { provider, model: id } = options
  const declared = entry.reasoningEfforts
  const compat = Object.fromEntries(Object.entries({ ...raw.compat, ...entry.compat })
    .filter(([key]) => MESSAGES_COMPAT.has(key)))
  const reasoning = !!declared && specialThinking.some(level => level !== 'off' && typeof declared[level] === 'string')
  const thinkingLevelMap = reasoning ? Object.fromEntries(specialThinking.map(level => [level,
    level === 'off' ? (owns(declared, 'off') && declared.off !== null ? 'off' : null)
      : owns(declared, level) ? (level === 'minimal' ? 'low' : level) : null,
  ])) : undefined
  return {
    id, provider, api: 'anthropic-messages', baseUrl: endpoint.baseURL,
    name: entry.name ?? id, contextWindow: entry.contextWindow ?? raw.defaultContextWindow,
    maxTokens: Math.min(entry.maxTokens ?? raw.defaultMaxTokens, options.maxTokens ?? Infinity),
    input: entry.input?.length ? [...entry.input] : [...raw.defaultInput],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning, thinkingLevelMap, compat,
  }
}

export function createMessagesTransport(ctx, { readProfiles = () => profileReader(ctx), fetchRequest = globalThis.fetch } = {}) {
  let runtime, adapter, registration
  const registered = new Set()
  let profiles = new Map()
  const api = anthropicMessagesApi()
  const guard = endpoint => (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (request.method !== 'POST' || url.origin !== endpoint.origin || url.pathname !== endpoint.path ||
        url.username || url.password || [...url.searchParams].some(([key, value]) => key !== 'beta' || value !== 'true')) {
      throw new LlmError('Blocked unexpected Messages request destination.', 'INVALID_CONFIG')
    }
    return fetchRequest(new Request(request, { redirect: 'error' }))
  }
  function buildProfile(raw, options, endpoint) {
    const model = modelProfile(raw, options, endpoint)
    const { provider } = options
    // DSH 0.3 uses a different field name in the resolved adapter profile.
    const { requestImageMaxBytes, ...profile } = raw
    const headers = Object.fromEntries(Object.entries(raw.headers ?? {}).filter(([name]) =>
      !['host', 'authorization', 'x-api-key', 'proxy-authorization', 'cookie', 'content-type'].includes(name.toLowerCase())))
    return {
      ...profile, provider, displayName: raw.displayName || provider, headers, modelErrors: new Map(),
      ...(requestImageMaxBytes === undefined ? {} : { maxImageBytes: requestImageMaxBytes }),
      requestImageBudgetCount: raw.requestImageBudgetCount ?? 20,
      retryPolicy: resolveRetryPolicy(raw.retryPolicy, 'cc-relay Messages'),
      imageOffloadCountQuantum: raw.imageOffloadCountQuantum ?? Math.min(10, raw.maxRequestImages ?? 50),
      configuredMaxTokens: new Map(),
      piProvider: {
        id: provider, name: raw.displayName || provider, getModels: () => [model],
        auth: { apiKey: { name: provider, resolve: ({ credential }) => ({ source: provider, auth: { apiKey: credential?.key } }) } },
        stream: (target, context, request) => api.stream(target, context, { ...request, fetch: guard(endpoint) }),
        streamSimple: (target, context, request) => api.streamSimple(target, context, { ...request, fetch: guard(endpoint) }),
      },
    }
  }
  function prepare(raw, options, endpoint) {
    if (!runtime) {
      const isolated = ctx.isolate('llm')
      runtime = new LlmRuntime(isolated)
      adapter = new PiAiAdapter({
        profiles: () => profiles,
        resolveApiKey: async (_provider, profile) => {
          const value = (await ctx.get('credentials')?.resolve(profile.apiKeyEnv))?.value
          if (typeof value !== 'string' || !value) throw new LlmError('The provider API key is not configured.', 'MISSING_CREDENTIAL')
          const checked = normalizeApiKey(value)
          if (!checked.ok) throw new LlmError('The gateway API key is blank or contains invalid characters.', INVALID_CREDENTIAL_CODE)
          if (checked.value.includes('sk-ant-oat')) throw new LlmError('Messages overrides only support gateway API keys.', 'INVALID_CONFIG')
          return checked.value
        },
        auth: {}, // The explicit provider key is the only auth input; no login flows are used.
        resolveAttachments: () => ctx.get('attachments'),
        resolveImageAccess: (store, ref) => resolveImageAttachmentAccess(store, path => ctx.get('fs')?.processPathFromHostPath(path), ref),
      })
    }
    profiles = new Map(profiles).set(options.provider, buildProfile(raw, options, endpoint))
    if (!registered.has(options.provider)) {
      const next = [...registered, options.provider]
      if (registration) registration.replace(next)
      else registration = runtime.registerAdapter(next, adapter)
      registered.add(options.provider)
    }
    const { provider, model, maxTokens, temperature, reasoningEffort, stop } = options
    return runtime.prepareCall({ provider, model, maxTokens, temperature, reasoningEffort, stop }, options.signal)
  }
  return {
    async catalog() {
      const available = readProfiles()
      const groups = await Promise.allSettled(ctx.llm.listProviders().filter(({ id }) => available.has(id)).map(async ({ id, name }) =>
        (await ctx.llm.listModels(id)).filter(model => hasModel(available.get(id), model.id)).map(model => ({
          provider: id, providerName: name, model: model.id, modelName: model.name,
        }))))
      const loaded = groups.filter(result => result.status === 'fulfilled')
      if (groups.length > 0 && loaded.length === 0) throw new Error('Could not load any gateway catalogs')
      return { models: loaded.flatMap(result => result.value), catalogPartial: loaded.length !== groups.length }
    },
    async eligible(provider, model) {
      return hasModel(readProfiles().get(provider), model) &&
        (await ctx.llm.listModels(provider)).some(item => item.id === model)
    },
    async *stream(options) {
      let call
      try {
        options.signal?.throwIfAborted()
        const raw = readProfiles().get(options.provider)
        const endpoint = messagesEndpoint(raw?.baseURL)
        if (!hasModel(raw, options.model) || !endpoint) throw invalid()
        call = await prepare(raw, options, endpoint)
      } catch (error) {
        const aborted = options.signal?.aborted === true
        const code = aborted ? 'ABORTED' : error instanceof LlmError ? error.code : 'INVALID_CONFIG'
        yield { type: 'finish', reason: { kind: aborted ? 'aborted' : 'error', failure: {
          code, message: aborted ? 'The Messages request was cancelled.' : error instanceof LlmError ? error.message : 'The Messages route failed to prepare.',
        } } }
        return
      }
      yield* call.stream({ ...options, ...call.config })
    },
  }
}

export function createRouteManager({ readRoutes, isWritable, save, transport }) {
  const read = () => ({ ok: true, routes: readRoutes(), writable: isWritable() })
  // Preserve click order across windows, including eligibility checks and failed saves.
  let pending = Promise.resolve()
  return {
    read,
    async catalog() {
      const catalog = await transport.catalog()
      return { ...read(), ...catalog }
    },
    change(input) {
      const result = pending.then(() => change(input))
      pending = result.catch(() => {})
      return result
    },
  }
  async function change(input) {
    if (!input || !['add', 'remove'].includes(input.action) || !validId(input.provider) || !validId(input.model)) {
      return { ok: false, code: 'INVALID_REQUEST' }
    }
    if (!isWritable()) return { ok: false, code: 'UNAVAILABLE' }
    const { action, provider, model } = input
    const pair = { provider, model }
    if (action === 'add') {
      try { if (!await transport.eligible(provider, model)) return { ok: false, code: 'MODEL_NOT_ELIGIBLE' } }
      catch { return { ok: false, code: 'MODEL_NOT_ELIGIBLE' } }
    }
    let full = false
    try {
      await save(routes => {
        const contains = routes.some(route => same(route, pair))
        if (action === 'remove') return contains ? routes.filter(route => !same(route, pair)) : routes
        if (contains) return routes
        if (routes.length >= MAX_ROUTES) { full = true; throw new Error('Too many overrides') }
        return [...routes, pair]
      })
      return read()
    } catch { return { ok: false, code: full ? 'LIMIT_REACHED' : 'SAVE_FAILED' } }
  }
}

export function registerMessagesEndpoint(registry, manager) {
  registry.register({
    path: MESSAGES_ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
      if (request.method === 'GET') {
        try { return json(new URL(request.url).searchParams.get('catalog') === '1' ? await manager.catalog() : manager.read()) }
        catch { return json({ ok: false, code: 'UNAVAILABLE' }, 503) }
      }
      let args
      try {
        if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new Error()
        const raw = await request.text()
        if (raw.length > 4096) throw new Error()
        args = JSON.parse(raw)
      } catch { return json({ ok: false, code: 'INVALID_REQUEST' }, 400) }
      const result = await manager.change(args)
      return json(result, result.ok ? 200 : result.code === 'INVALID_REQUEST' ? 400 : 409)
    },
  })
}
