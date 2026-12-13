import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime, LlmAdapter, BlockAssembler } from '@deepseek-ai/dsh-llm'
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { Config as PiAiConfig, PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const pluginRoot = process.env.CC_TEST_PLUGIN_ROOT
  ? pathToFileURL(resolve(process.env.CC_TEST_PLUGIN_ROOT) + '/')
  : new URL('../', import.meta.url)
const { Config, apply, installResponseCompat } = await import(new URL('index.js', pluginRoot))
const { normalizeStream } = await import(new URL('lib/normalize.js', pluginRoot))
const { STATS_ROUTE } = await import(new URL('lib/stats.js', pluginRoot))
const { MESSAGES_ROUTE, createMessagesTransport, createRouteManager, messagesEndpoint } = await import(new URL('lib/messages.js', pluginRoot))

const finish = (kind = 'stop', extra = {}) => ({ type: 'finish', reason: { kind }, ...extra })
function textChunks(text, { split = false, terminal = finish() } = {}) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    ...(split ? [...text] : [text]).map(text => ({ type: 'text-delta', index: 0, text })),
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    ...(terminal ? [terminal] : []),
  ]
}
async function* stream(chunks) { yield* chunks }
async function collect(source) { const chunks = []; for await (const chunk of source) chunks.push(chunk); return chunks }
function assembled(chunks) {
  const a = new BlockAssembler()
  for (const chunk of chunks) a.push(chunk)
  return a
}
async function convert(text, config = {}, options = {}) {
  return assembled(await collect(normalizeStream(stream(textChunks(text)), options, config)))
}
const tool = { name: 'read_file', description: 'Read a file', parameters: { type: 'object', required: ['path'], properties: { path: { type: 'string' } }, additionalProperties: false } }
const toolEnvelope = (name = tool.name, args = { path: 'README.md' }) => JSON.stringify({
  id: 'chat-compat', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
})

// These checks exercise the installed BlockAssembler, not a duplicate assembler.
test('volatile config defaults and range validation work in the selected Schemastery', () => {
  const config = Config({})
  assert.equal(config.reasoningTags.get(), true)
  assert.equal(config.structuredJson.get(), true)
  assert.equal(config.allowJsonToolCalls.get(), false)
  assert.equal(config.maxStructuredChars.get(), 2097152)
  assert.throws(() => Config({ maxStructuredChars: 100 }))
})

test('ordinary text and literal tag examples are preserved', async () => {
  for (const text of ['plain answer', 'Example: <thinking>literal</thinking>', '`<thinking>code</thinking>`', '```xml\n<thinking>code</thinking>\n```']) {
    assert.deepEqual((await convert(text)).blocks(), [{ type: 'text', text }])
  }
})

test('all four reasoning tags survive every-character chunk boundaries', async () => {
  for (const tag of ['thinking', 'think', 'analysis', 'reasoning']) {
    const chunks = await collect(normalizeStream(stream(textChunks(`<${tag}>reason</${tag}>answer`, { split: true }))))
    assert.deepEqual(assembled(chunks).blocks(), [{ type: 'reasoning', text: 'reason' }, { type: 'text', text: 'answer' }])
    assert.equal(chunks.filter(x => x.type === 'finish').length, 1)
  }
})

test('native reasoning, tool calls, usage and signed replay pass through', async () => {
  const usage = { inputTokens: 7, outputTokens: 3 }
  const call = { type: 'tool-call', id: 'native-call', name: tool.name, arguments: '{"path":"a"}' }
  const replayState = { response: { signature: 'test-only' }, blocks: [{ opaque: 1 }, { opaque: 2 }] }
  const chunks = [
    { type: 'block-start', index: 2, blockType: 'reasoning' }, { type: 'reasoning-delta', index: 2, text: 'native' }, { type: 'block-end', index: 2, block: { type: 'reasoning', text: 'native' } },
    { type: 'block-start', index: 6, blockType: 'tool-call' }, { type: 'tool-call-delta', index: 6, id: call.id, name: call.name, argumentsDelta: call.arguments }, { type: 'block-end', index: 6, block: call },
    { type: 'usage', usage }, finish('tool-calls', { replayState }),
  ]
  const result = assembled(await collect(normalizeStream(stream(chunks))))
  assert.deepEqual(result.blocks(), [{ type: 'reasoning', text: 'native' }, call])
  assert.deepEqual(result.usage, usage)
  assert.deepEqual(result.replayState, replayState)
})

test('converted reasoning drops native replay signatures', async () => {
  const chunks = textChunks('<thinking>reason</thinking>answer', { terminal: finish('stop', { replayState: { response: { signature: 'old' } } }) })
  assert.equal(assembled(await collect(normalizeStream(stream(chunks)))).replayState, undefined)
})

test('Anthropic Messages JSON becomes separate reasoning and text', async () => {
  const value = { id: 'msg-1', type: 'message', role: 'assistant', content: [{ type: 'thinking', thinking: 'reason' }, { type: 'text', text: 'answer' }], stop_reason: 'end_turn' }
  assert.deepEqual((await convert(JSON.stringify(value))).blocks(), [{ type: 'reasoning', text: 'reason' }, { type: 'text', text: 'answer' }])
})

test('OpenAI completed Responses JSON is decoded', async () => {
  const value = { id: 'resp-1', object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] }] }
  assert.deepEqual((await convert(JSON.stringify(value))).blocks(), [{ type: 'text', text: 'answer' }])
})

test('JSON tool calls stay observational by default', async () => {
  const result = await convert(toolEnvelope(), {}, { tools: [tool] })
  assert.ok(result.blocks().every(block => block.type !== 'tool-call'))
  assert.match(result.blocks().map(x => x.text).join(''), /未执行/)
})

test('explicit JSON tool mode accepts only declared valid tools', async () => {
  const result = await convert(toolEnvelope(), { allowJsonToolCalls: true }, { tools: [tool] })
  assert.deepEqual(result.blocks(), [{ type: 'tool-call', id: 'call-1', name: tool.name, arguments: '{"path":"README.md"}' }])
  assert.equal(result.finish.kind, 'tool-calls')
  for (const input of [toolEnvelope('unknown'), toolEnvelope(tool.name, { path: 'a', extra: 1 }), '{"incomplete":']) {
    const invalid = await convert(input, { allowJsonToolCalls: true }, { tools: [tool] })
    assert.ok(invalid.blocks().every(block => block.type !== 'tool-call'))
  }
})

test('Claude Code tool activity never becomes a new tool call', async () => {
  const value = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'old-call', name: tool.name, input: { path: 'x' } }] } }
  const result = await convert(JSON.stringify(value), { allowJsonToolCalls: true }, { tools: [tool] })
  assert.ok(result.blocks().every(block => block.type !== 'tool-call'))
  assert.match(result.blocks().map(x => x.text).join(''), /外部客户端/)
})

test('Codex completed command records are observation only', async () => {
  const value = { type: 'item.completed', item: { id: 'item-1', type: 'command_execution', command: 'echo ok', status: 'completed', exit_code: 0, aggregated_output: 'ok' } }
  const result = await convert(JSON.stringify(value), { allowJsonToolCalls: true }, { tools: [tool] })
  assert.ok(result.blocks().every(block => block.type !== 'tool-call'))
  assert.match(result.blocks().map(x => x.text).join(''), /echo ok/)
})

test('error, cancellation and truncated outer finishes do not create JSON tools', async () => {
  for (const kind of ['error', 'aborted', 'max-tokens']) {
    const terminal = { type: 'finish', reason: { kind, ...(['error', 'aborted'].includes(kind) ? { failure: { code: 'ABORTED', message: 'test' } } : {}) } }
    const result = assembled(await collect(normalizeStream(stream(textChunks(toolEnvelope(), { terminal })), { tools: [tool] }, { allowJsonToolCalls: true })))
    assert.equal(result.finish.kind, kind)
    assert.ok(result.blocks().every(block => block.type !== 'tool-call'))
  }
})

test('oversize candidates are preserved without truncation', async () => {
  const raw = JSON.stringify({ id: 'resp-large', object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'a'.repeat(1500) }] }] })
  assert.deepEqual((await convert(raw, { maxStructuredChars: 1024 })).blocks(), [{ type: 'text', text: raw }])
})

test('outer usage arrives before buffered candidate completion', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const usage = { inputTokens: 2, outputTokens: 1 }
  async function* input() { yield { type: 'text-delta', index: 0, text: '{"' }; yield { type: 'usage', usage }; await gate; yield finish('aborted') }
  const output = normalizeStream(input())
  assert.deepEqual((await output.next()).value, { type: 'usage', usage })
  release()
  await collect(output)
})

test('consumer return closes the source exactly once', async () => {
  let closed = 0
  async function* input() { try { yield* textChunks('visible answer') } finally { closed++ } }
  const output = normalizeStream(input())
  await output.next()
  await output.return()
  assert.equal(closed, 1)
})

test('missing terminal finish becomes a stream error', async () => {
  const result = assembled(await collect(normalizeStream(stream(textChunks('answer', { terminal: null })))))
  assert.equal(result.finish.kind, 'error')
  assert.equal(result.finish.failure.code, 'STREAM_CLOSED')
})

const jsonl = (...records) => records.map(record => JSON.stringify(record)).join('\n')
const sse = (...records) => records.map(record => `data: ${JSON.stringify(record)}\n\n`).join('')
const recorded = (chunks, counts, config = {}) => collect(normalizeStream(stream(chunks), {}, {
  ...config, onReasoningConversion: origin => counts.push(origin),
}))

const chatDelta = (delta, finish_reason = null, id = 'chat-a') => ({
  object: 'chat.completion.chunk', id, choices: [{ index: 0, delta, finish_reason }],
})

test('SSE comments, metadata and split Chat deltas form one block per continuous segment', async () => {
  const frames = sse(chatDelta({ reasoning_content: 'first ' }), chatDelta({ reasoning_content: 'second' }),
    chatDelta({ content: 'a' }), chatDelta({ content: 'b' }, 'stop'),
    { object: 'chat.completion.chunk', id: 'chat-a', choices: [], usage: { total_tokens: 99 } })
  for (const [lead, eol] of [[': heartbeat', '\r\n'], ['id: 42', '\r'], ['retry: 1000', '\n']]) {
    const raw = (`\uFEFF${lead}\n\n${frames}data: [DONE]\n\n`).replaceAll('\n', eol)
    const counts = []
    const result = assembled(await recorded(textChunks(raw, { split: true }), counts))
    assert.deepEqual(result.blocks(), [{ type: 'reasoning', text: 'first second' }, { type: 'text', text: 'ab' }])
    assert.deepEqual(counts, ['openaiChat'])
    assert.equal(result.finish.kind, 'stop')
  }
})

test('ambiguous or already terminated streams stay literal even in JSON tool mode', async () => {
  const start = chatDelta({ content: 'a' })
  const end = chatDelta({ content: 'b' }, 'stop')
  const afterStop = sse({ type: 'message_start' }, { type: 'message_stop' },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'late' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } })
  for (const raw of [sse(start, chatDelta({ content: 'b' }, 'stop', 'chat-b')), sse(end, start),
    `data: [DONE]\n\n${sse(JSON.parse(toolEnvelope()))}`, `${toolEnvelope()}\n${toolEnvelope()}`, afterStop]) {
    const result = await convert(raw, { allowJsonToolCalls: true }, { tools: [tool] })
    assert.deepEqual(result.blocks(), [{ type: 'text', text: raw }])
  }
})

test('prefix probing works across native text blocks including end-only snapshots', async () => {
  const frames = sse(chatDelta({ content: 'ok' }, 'stop'))
  const chunks = ['  d', 'at', frames.slice(3)].map((text, index) => ({ type: 'block-end', index, block: { type: 'text', text } }))
  const result = assembled(await collect(normalizeStream(stream([...chunks, finish()]))))
  assert.deepEqual(result.blocks(), [{ type: 'text', text: 'ok' }])
})

test('ordinary Markdown and tag examples after prose are emitted without waiting for a closing fence', async () => {
  const text = 'answer ' + '`'.repeat(3000) + '<think>example</think>```'
  const iterator = normalizeStream(stream(textChunks(text)))
  assert.equal((await iterator.next()).value.type, 'block-start')
  assert.equal((await iterator.next()).value.text, text)
  await iterator.return()
})

test('each supported tag counts once per emitted block rather than once per delta', async () => {
  const counts = []
  for (const tag of ['THINKING', 'think', 'analysis', 'reasoning']) {
    const chunks = textChunks(`<${tag}>reason</${tag}>answer`, { split: true })
    assert.equal(assembled(await recorded(chunks, counts)).blocks()[0].type, 'reasoning')
  }
  const merged = '<think>first</think><analysis>second</analysis>answer'
  const separate = '<think>first</think>\n<analysis>second</analysis>answer'
  for (const [raw, expected] of [[merged, 1], [separate, 2]]) {
    const blocks = assembled(await recorded(textChunks(raw, { split: true }), counts)).blocks()
    assert.equal(blocks.filter(block => block.type === 'reasoning').length, expected)
  }
  assert.deepEqual(counts, Array(7).fill('tags'))
})

test('all structured formats report exactly the reasoning blocks they convert', async () => {
  const message = { id: 'msg-1', type: 'message', role: 'assistant', content: [{ type: 'thinking', thinking: 'anthropic' }, { type: 'text', text: 'answer' }], stop_reason: 'end_turn' }
  const response = { id: 'resp-1', object: 'response', status: 'completed', output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: 'responses' }] }] }
  const claudeMessage = { id: 'claude-1', role: 'assistant', content: [{ type: 'thinking', thinking: 'claude' }] }
  const claudeEvent = event => ({ type: 'stream_event', event })
  const item = { type: 'reasoning', id: 'item-1', text: 'codex' }
  const chat = (object, field, content, stop) => ({ object, choices: [{ index: 0, [field]: content, finish_reason: stop }] })
  const fixtures = [
    ['anthropic', JSON.stringify(message)],
    ['anthropic', sse({ type: 'message_start' }, { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'anthropic' } }, { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' })],
    ['openaiResponses', JSON.stringify(response)],
    ['openaiResponses', sse({ type: 'response.reasoning_summary_text.delta', delta: 'responses' }, { type: 'response.completed', response })],
    ['openaiChat', JSON.stringify(chat('chat.completion', 'message', { role: 'assistant', reasoning_content: 'chat', content: 'answer' }, 'stop'))],
    ['openaiChat', sse(chat('chat.completion.chunk', 'delta', { reasoning_content: 'chat' }, null), chat('chat.completion.chunk', 'delta', { content: 'answer' }, 'stop'))],
    ['codex', jsonl({ type: 'thread.started' }, { type: 'item.updated', item }, { type: 'item.completed', item }, { type: 'item.completed', item }, { type: 'turn.completed' })],
    ['claudeCode', jsonl(claudeEvent({ type: 'message_start', message: { id: claudeMessage.id } }),
      claudeEvent({ type: 'content_block_start', index: 0, content_block: claudeMessage.content[0] }),
      claudeEvent({ type: 'content_block_stop', index: 0 }), claudeEvent({ type: 'message_stop' }),
      { type: 'assistant', message: claudeMessage }, { type: 'result', subtype: 'success', result: 'answer' })],
  ]
  for (const [origin, raw] of fixtures) {
    const counts = []
    const chunks = textChunks(raw, { split: true })
    const output = await recorded(chunks, counts)
    assert.deepEqual(output, await collect(normalizeStream(stream(chunks))), `observation changes the output for ${origin}`)
    assert.equal(assembled(output).blocks().filter(block => block.type === 'reasoning').length, 1, origin)
    assert.deepEqual(counts, [origin])
  }
})

test('native, empty, literal and unconverted responses do not count', async () => {
  const counts = []
  const native = { type: 'reasoning', text: 'native' }
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: native.text },
    { type: 'block-end', index: 0, block: native }, finish(),
  ]
  assert.deepEqual(assembled(await recorded(chunks, counts)).blocks(), [native])
  for (const raw of ['<thinking></thinking>ok', '<think> \n </think>ok', '`<think>literal</think>`', 'Example: <analysis>x</analysis>', '{"type":"thinking","text":"not an envelope"}', toolEnvelope()]) {
    await recorded(textChunks(raw), counts)
  }
  await recorded(textChunks('<thinking>disabled</thinking>'), counts, { reasoningTags: false })
  await recorded(textChunks(JSON.stringify({ object: 'response', id: 'resp', status: 'completed', output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: 'not emitted' }] }] }), { terminal: finish('max-tokens') }), counts)
  assert.deepEqual(counts, [])
})

test('only emitted blocks count; observation errors cannot fail the model response', async () => {
  const counts = []
  const chunks = textChunks('<think>visible delta</think>answer', { split: true })
  const iterator = normalizeStream(stream(chunks), {}, { onReasoningConversion: origin => counts.push(origin) })
  assert.equal((await iterator.next()).value.type, 'block-start')
  assert.equal((await iterator.next()).value.type, 'reasoning-delta')
  await iterator.return()
  assert.deepEqual(counts, [])
  const observation = { onReasoningConversion: () => { throw Error('ignored statistic failure') } }
  const result = await collect(normalizeStream(stream(chunks), {}, observation))
  assert.equal(assembled(result).finish.kind, 'stop')
  assert.equal(assembled(result).blocks()[0].text, 'visible delta')
})

async function withRuntime(config, adapter, run) {
  const ctx = new Context()
  try {
    const llm = new LlmRuntime(ctx)
    const handle = llm.registerAdapter(['compat-test'], adapter)
    apply(ctx, Config(config))
    try { return await run(llm) } finally { handle() }
  } finally { await ctx.fiber.dispose() }
}
class LocalAdapter extends LlmAdapter {
  calls = 0
  seen
  constructor(chunks) { super(); this.chunks = chunks }
  async *stream(options) { this.calls++; this.seen = options; yield* this.chunks }
}

test('real Cordis waterfall and prepareCall convert a response exactly once', async () => {
  const adapter = new LocalAdapter(textChunks('<thinking>reason</thinking>answer'))
  await withRuntime({}, adapter, async llm => {
    const prepared = await llm.prepareCall({ provider: 'compat-test', model: 'local' })
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'test' }] }]
    const controller = new AbortController()
    const result = assembled(await collect(prepared.stream({ ...prepared.config, messages, signal: controller.signal })))
    assert.equal(result.finish.kind, 'stop')
    assert.deepEqual(result.blocks(), [{ type: 'reasoning', text: 'reason' }, { type: 'text', text: 'answer' }])
    assert.equal(adapter.calls, 1)
    assert.deepEqual(adapter.seen.messages, messages)
    assert.equal(adapter.seen.signal, controller.signal)
  })
})

test('real runtime uses volatile config when permitting JSON tools', async () => {
  const adapter = new LocalAdapter(textChunks(toolEnvelope()))
  await withRuntime({ allowJsonToolCalls: true }, adapter, async llm => {
    const prepared = await llm.prepareCall({ provider: 'compat-test', model: 'local' })
    const result = assembled(await collect(prepared.stream({ ...prepared.config, messages: [], tools: [tool] })))
    assert.equal(result.finish.kind, 'tool-calls')
    assert.equal(result.blocks()[0].type, 'tool-call')
    assert.equal(adapter.calls, 1)
  })
})

test('Host switches are independent and disabling JSON prevents text tool activation', async () => {
  const tagged = '<think>literal</think>answer'
  const json = sse(chatDelta({ content: 'decoded' }, 'stop'))
  for (const [config, raw, expected] of [
    [{ reasoningTags: false }, tagged, [{ type: 'text', text: tagged }]],
    [{ reasoningTags: false }, json, [{ type: 'text', text: 'decoded' }]],
    [{ structuredJson: false }, tagged, [{ type: 'reasoning', text: 'literal' }, { type: 'text', text: 'answer' }]],
    [{ structuredJson: false, allowJsonToolCalls: true }, toolEnvelope(), [{ type: 'text', text: toolEnvelope() }]],
  ]) {
    const adapter = new LocalAdapter(textChunks(raw, { split: true }))
    await withRuntime(config, adapter, async llm => {
      const call = await llm.prepareCall({ provider: 'compat-test', model: 'local' })
      const result = assembled(await collect(call.stream({ ...call.config, messages: [], tools: [tool] })))
      assert.deepEqual(result.blocks(), expected)
      assert.equal(adapter.calls, 1)
    })
  }
})

test('owner-only statistics endpoint reports live conversion totals and unloads cleanly', async () => {
  const ctx = new Context()
  try {
    const connection = new HostConnectionService(ctx, [], {})
    const handler = connection.createSharedFetchHandler('/api')
    const llm = new LlmRuntime(ctx)
    const adapter = new LocalAdapter(textChunks('<analysis>one</analysis>answer'))
    llm.registerAdapter(['compat-test'], adapter)
    const row = ctx.plugin({ apply, inject: ['llm'] }, Config({}))
    await row.await()
    const request = () => new Request(`http://127.0.0.1${STATS_ROUTE}`)
    const read = () => handler.fetch(request(), connection.browserPeer)
    assert.equal((await handler.fetch(request(), { principal: { kind: 'not-owner' } })).status, 403)
    const first = await read()
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await first.json(), { total: 0, bySource: { tags: 0, claudeCode: 0, codex: 0, anthropic: 0, openaiChat: 0, openaiResponses: 0 } })
    const prepared = await llm.prepareCall({ provider: 'compat-test', model: 'local' })
    const result = assembled(await collect(prepared.stream({ ...prepared.config, messages: [] })))
    assert.equal(result.blocks()[0].text, 'one')
    assert.equal(adapter.calls, 1)
    const stats = await (await read()).json()
    assert.equal(stats.total, 1)
    assert.equal(stats.bySource.tags, 1)
    assert.equal((await (await read()).json()).total, 1)
    await row.dispose()
    assert.equal((await read()).status, 404)
  } finally { await ctx.fiber.dispose() }
})

test('Messages base URL retains the existing origin and prefix and rejects unsafe URLs', () => {
  for (const suffix of ['', '/', '/v1', '/v1/chat/completions', '/v1/responses/']) {
    assert.deepEqual(messagesEndpoint(`https://gateway.example/proxy${suffix}`), {
      baseURL: 'https://gateway.example/proxy', path: '/proxy/v1/messages', origin: 'https://gateway.example',
    })
  }
  for (const url of ['http://gateway.example/v1', 'https://u:p@gateway.example/v1', 'https://gateway.example/v1?key=x',
    'https://gateway.example/v1#fragment', 'file:///tmp/test', 'https://gateway.example/%2fother']) {
    assert.equal(messagesEndpoint(url), undefined)
  }
})

test('Messages preserves the configured image byte and dimension limits in the real adapter', async t => {
  const ctx = new Context()
  try {
    new LlmRuntime(ctx)
    const raw = PiAiConfig({ providers: { gateway: {
      api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'FIXTURE_KEY',
      requestImageMaxBytes: 12345, requestImageMaxDimension: 720, requestImageBudgetCount: 3,
      models: [{ id: 'photo', input: ['text', 'image'] }],
    } } }).providers.get().gateway
    const original = PiAiAdapter.prototype.prepareCall
    let target
    t.mock.method(PiAiAdapter.prototype, 'prepareCall', function (provider, model, signal) {
      target = this.imageRequestTarget(provider, model, { mimeType: 'image/png', width: 1280, height: 960, bytes: 250000 })
      return original.call(this, provider, model, signal)
    })
    // No credentials: calculate the target during preparation, then stop before dispatch.
    const transport = createMessagesTransport(ctx, {
      readProfiles: () => new Map([['gateway', raw]]), fetchRequest: () => assert.fail('unexpected network request'),
    })
    const result = assembled(await collect(transport.stream({ provider: 'gateway', model: 'photo', messages: [] })))
    assert.equal(result.finish.failure.code, 'MISSING_CREDENTIAL')
    assert.equal(target.maxImageBytes, 12345)
    assert.equal(target.imageTargetBytes, 12345)
    assert.deepEqual([target.width, target.height], [720, 540])
    assert.equal(raw.requestImageMaxBytes, 12345)
    assert.equal(Object.hasOwn(raw, 'maxImageBytes'), false)
  } finally { await ctx.fiber.dispose() }
})

test('native Messages SDK uses the selected gateway only for the exact configured pair', async () => {
  const ctx = new Context()
  try {
    const llm = new LlmRuntime(ctx)
    const direct = new LocalAdapter(textChunks('original adapter'))
    direct.listModels = async provider => ['selected', 'sibling'].map(id => ({ provider, id, name: id }))
    llm.registerAdapter(['gateway', 'other'], direct)
    llm.registerConfigurableProviders([{
      provider: 'gateway', displayName: 'Test gateway', declared: true,
      settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'gateway'],
    }])
    const credentialReads = []
    let fixtureKey = '  fixture-key-not-a-secret  '
    ctx.provide('credentials', { async resolve(ref) { credentialReads.push(ref); return { value: fixtureKey } } })
    const requests = []
    const profile = { api: 'openai-completions', baseURL: 'https://gateway.example/prefix/v1', apiKeyEnv: 'TEST_KEY',
      models: [{ id: 'selected', maxTokens: 4096, reasoningEfforts: { high: 'high' } }, { id: 'sibling' }],
      defaultContextWindow: 64000, defaultMaxTokens: 4096, streamIdleTimeoutMs: 1000, headers: { 'x-gateway-fixture': 'test' },
    }
    const providerRow = await ctx.plugin({ Config: PiAiConfig, apply() {} }, { providers: { gateway: profile } }).await()
    ctx.provide('configEditor', { entries: () => [{ options: { name: '@deepseek-ai/dsh-llm-pi-ai', id: 'llm-pi-ai' }, fiber: providerRow }] })
    const dependencies = {
      async fetchRequest(request) {
        const payload = await request.json()
        requests.push({ url: request.url, method: request.method, redirect: request.redirect, headers: request.headers, payload })
        const events = [
          { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', model: payload.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'messages adapter' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
          { type: 'message_stop' },
        ]
        return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        })
      },
    }
    let routes = [{ provider: 'gateway', model: 'selected' }]
    const config = Config({})
    const row = ctx.plugin({ inject: ['llm'], apply: child => installResponseCompat(child,
      { ...config, messagesRoutes: { get: () => routes } }, createMessagesTransport(child, dependencies)) })
    await row.await()
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'user fixture' }] }]
    async function ask(provider, model, signal) {
      const call = await llm.prepareCall({ provider, model, maxTokens: 4096 }, signal)
      return assembled(await collect(call.stream({ ...call.config, messages, system: 'system fixture', signal })))
    }
    const selected = await ask('gateway', 'selected')
    assert.equal(selected.finish.kind, 'stop', JSON.stringify(selected.finish))
    assert.deepEqual(selected.blocks(), [{ type: 'text', text: 'messages adapter' }])
    assert.equal(selected.usage.outputTokens, 2)
    assert.deepEqual(credentialReads, ['TEST_KEY'])
    assert.equal(requests.length, 1)
    const [{ url, method, redirect, headers, payload }] = requests
    assert.equal(url, 'https://gateway.example/prefix/v1/messages?beta=true')
    assert.equal(method, 'POST')
    assert.equal(redirect, 'error')
    assert.equal(headers.get('x-api-key'), 'fixture-key-not-a-secret')
    assert.equal(headers.get('x-gateway-fixture'), 'test')
    assert.equal(payload.model, 'selected')
    assert.equal(payload.max_tokens, 4096)
    assert.equal(payload.stream, true)
    assert.equal(payload.messages[0].content[0].text, 'user fixture')
    assert.equal(payload.system[0].text, 'system fixture')
    for (const pair of [['gateway', 'sibling'], ['other', 'selected']]) {
      assert.equal((await ask(...pair)).blocks()[0].text, 'original adapter')
    }
    routes = []
    assert.equal((await ask('gateway', 'selected')).blocks()[0].text, 'original adapter')
    assert.equal(direct.calls, 3)
    assert.equal(requests.length, 1)
    routes = ['selected', 'sibling'].map(model => ({ provider: 'gateway', model }))
    const parallel = await Promise.all(routes.map(({ provider, model }) => ask(provider, model)))
    assert.deepEqual(parallel.map(result => result.finish.kind), ['stop', 'stop'])
    assert.deepEqual(requests.slice(1).map(request => request.payload.model).sort(), ['selected', 'sibling'])
    for (const [key, code] of [[undefined, 'MISSING_CREDENTIAL'], ['   ', 'INVALID_CREDENTIAL'], ['fixture\ninvalid', 'INVALID_CREDENTIAL']]) {
      fixtureKey = key
      const rejected = await ask('gateway', 'selected')
      assert.equal(rejected.finish.kind, 'error')
      assert.equal(rejected.finish.failure.code, code)
      assert.doesNotMatch(JSON.stringify(rejected.finish), /fixture/)
    }
    assert.equal(requests.length, 3)
    assert.deepEqual(llm.listProviders().map(provider => provider.id), ['gateway', 'other'])
    await row.dispose()
  } finally { await ctx.fiber.dispose() }
})

test('Messages route manager validates and saves exact pairs without duplicating them', async () => {
  let routes = [], writable = true
  const transport = {
    catalog: async () => ({ models: [{ provider: 'a', providerName: 'A', model: 'same', modelName: 'Same' }], catalogPartial: false }),
    eligible: async (provider, model) => provider === 'a' && model === 'same',
  }
  const manager = createRouteManager({ readRoutes: () => routes, isWritable: () => writable,
    save: async change => { routes = change(routes) }, transport })
  assert.equal((await manager.catalog()).models.length, 1)
  assert.deepEqual(await manager.change({ action: 'add', provider: 'b', model: 'same' }), { ok: false, code: 'MODEL_NOT_ELIGIBLE' })
  assert.deepEqual(await manager.change({ action: 'add', provider: '', model: 'same' }), { ok: false, code: 'INVALID_REQUEST' })
  const selected = { provider: 'a', model: 'same' }
  for (let i = 0; i < 2; ++i) assert.deepEqual((await manager.change({ action: 'add', ...selected })).routes, [selected])
  assert.deepEqual((await manager.change({ action: 'remove', ...selected })).routes, [])
  writable = false
  assert.deepEqual(await manager.change({ action: 'add', ...selected }), { ok: false, code: 'UNAVAILABLE' })
})

test('overlapping route edits keep arrival order and recover from a failed save', async () => {
  let routes = [], fail = false
  const pair = { provider: 'gateway', model: 'test' }
  const manager = createRouteManager({ readRoutes: () => routes, isWritable: () => true,
    transport: { async eligible() { await Promise.resolve(); return true } },
    save: async change => {
      if (fail) { fail = false; throw Error('fixture') }
      const updated = change(routes)
      await Promise.resolve()
      routes = updated
    },
  })
  const edit = action => manager.change({ action, ...pair })
  const [added, removed] = await Promise.all([edit('add'), edit('remove')])
  assert.deepEqual(added.routes, [pair])
  assert.deepEqual(removed.routes, [])
  assert.deepEqual(routes, [])
  fail = true
  const [failed, retry] = await Promise.all([edit('add'), edit('add')])
  assert.equal(failed.code, 'SAVE_FAILED')
  assert.deepEqual(retry.routes, [pair])
})

test('Messages settings endpoint is owner-only and has no credential fields', async () => {
  const ctx = new Context()
  try {
    const connection = new HostConnectionService(ctx, [], {})
    const handler = connection.createSharedFetchHandler('/api')
    new LlmRuntime(ctx)
    const row = ctx.plugin({ apply, inject: ['llm'] }, Config({}))
    await row.await()
    const url = `http://127.0.0.1${MESSAGES_ROUTE}`
    const get = () => new Request(`${url}?catalog=1`)
    const post = () => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'add', provider: 'a', model: 'b' }) })
    const other = { principal: { kind: 'not-owner' } }
    assert.equal((await handler.fetch(get(), other)).status, 403)
    assert.equal((await handler.fetch(post(), other)).status, 403)
    assert.deepEqual(await (await handler.fetch(get(), connection.browserPeer)).json(), {
      ok: true, routes: [], writable: false, models: [], catalogPartial: false,
    })
    assert.deepEqual(await (await handler.fetch(post(), connection.browserPeer)).json(), { ok: false, code: 'UNAVAILABLE' })
    await row.dispose()
    assert.equal((await handler.fetch(get(), connection.browserPeer)).status, 404)
  } finally { await ctx.fiber.dispose() }
})

test('real runtime cancellation retains aborted outcome and does not dispatch a tool', async () => {
  const controller = new AbortController()
  class Cancelling extends LlmAdapter {
    calls = 0
    async *stream(options) { this.calls++; yield { type: 'text-delta', index: 0, text: '{' }; controller.abort(); options.signal.throwIfAborted() }
  }
  const adapter = new Cancelling()
  await withRuntime({ allowJsonToolCalls: true }, adapter, async llm => {
    const prepared = await llm.prepareCall({ provider: 'compat-test', model: 'local' }, controller.signal)
    const result = assembled(await collect(prepared.stream({ ...prepared.config, messages: [], tools: [tool], signal: controller.signal })))
    assert.equal(result.finish.kind, 'aborted')
    assert.ok(result.blocks().every(block => block.type !== 'tool-call'))
    assert.equal(adapter.calls, 1)
  })
})
