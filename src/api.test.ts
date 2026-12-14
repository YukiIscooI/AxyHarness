import { beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from './native'
import { complete, discover, scan, testConnection, type Model, type Msg, type Provider, type Tool } from './api'

vi.mock('./native', () => ({ http: vi.fn() }))
const stub = vi.mocked(http)
const p = (protocol: string): Provider => ({ id: 'a', name: 'A', protocol, url: 'https://provider.test/v1/', auth: 'bearer' })
const m: Model = { id: '1', provider: 'a', model: 'model', stream: false }
const signal = new AbortController().signal
const tool: Tool = { name: 'lookup', description: 'Look up a number', parameters: { type: 'object' } }
const messages: Msg[] = [{ role: 'system', content: 'instructions' }, { role: 'user', content: 'hello' }]
const ok = { choices: [{ message: { content: 'OK' } }] }
const reply = (data: unknown, status = 200) => ({ status, headers: {}, body: typeof data === 'string' ? data : JSON.stringify(data) })
const body = (n = 0) => JSON.parse(stub.mock.calls[n][1].body!)
function stream(raw: string) {
  stub.mockImplementationOnce(async (_, init) => {
    for (let i = 0; i < raw.length; i += 3) init.onChunk!(raw.slice(i, i + 3))
    return reply('')
  })
}
const sse = (...items: unknown[]) => items.map(item => `data: ${JSON.stringify(item)}\r\n\r\n`).join('')
const finish = (protocol: string, opts: Partial<Model> = {}, history = messages) => complete(p(protocol), 'key', { ...m, ...opts }, history, [tool], signal, vi.fn())
beforeEach(() => { stub.mockReset() })

describe('completion transports', () => {
  it('parses split SSE, interleaved calls and usage; replays assistant and tool messages', async () => {
    const delta = (value: unknown) => ({ choices: [{ delta: value }] })
    stream(': comment\r\n' + sse(
      delta({ content: 'Hi', reasoning_content: 'private', reasoning_summary: 'Summary' }),
      delta({ tool_calls: [
        { index: 0, id: 'c0', function: { name: 'look', arguments: '{"a"' } },
        { index: 1, id: 'c1', function: { name: 'lookup', arguments: '{' } },
      ] }),
      delta({ tool_calls: [{ index: 1, function: { arguments: '}' } }, { index: 0, function: { name: 'up', arguments: ':2}' } }] }),
      { choices: [], usage: { prompt_tokens: 3, completion_tokens: 6, completion_tokens_details: { reasoning_tokens: 4 } } },
    ) + 'data: [DONE]')
    const text = vi.fn(), summary = vi.fn()
    const result = await complete(p('chat'), 'key', { ...m, stream: true, parallel: true }, messages, [tool], signal, text, summary)
    expect(result).toEqual({ text: 'Hi', summary: 'Summary', input: 3, output: 6, reasoning: 4, calls: [
      { name: 'lookup', args: { a: 2 }, id: 'c0' }, { name: 'lookup', args: {}, id: 'c1' },
    ] })
    expect(text.mock.calls).toEqual([['Hi']]); expect(summary.mock.calls).toEqual([['Summary']])
    expect(body()).toMatchObject({ parallel_tool_calls: true, stream_options: { include_usage: true } })
    stub.mockResolvedValueOnce(reply(ok))
    await finish('chat', {}, [{ role: 'assistant', content: '', calls: result.calls }, { role: 'tool', callId: 'c0', content: 'yes' }])
    expect(body(1).messages[0].tool_calls[0]).toMatchObject({ id: 'c0', function: { name: 'lookup', arguments: '{"a":2}' } })
    expect(body(1).messages[1]).toEqual({ role: 'tool', tool_call_id: 'c0', content: 'yes' })
  })

  it('normalizes Responses events exactly once, ignores hidden reasoning and uses call_id for replay', async () => {
    const item = { type: 'function_call', id: 'item', call_id: 'call', name: 'lookup', arguments: '' }
    stream(sse(
      { type: 'response.reasoning_text.delta', delta: 'private' },
      { type: 'response.reasoning_summary_text.delta', delta: 'public' },
      { type: 'response.output_text.delta', delta: 'answer' },
      { type: 'response.output_item.added', item, output_index: 2 },
      { type: 'response.function_call_arguments.delta', output_index: 2, delta: '{"q":1}' },
      { type: 'response.completed', response: { output: [
        { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'public' }] },
        { type: 'message', content: [{ type: 'output_text', text: 'answer' }] },
        { ...item, arguments: '{"q":1}' },
      ], usage: { input_tokens: 1, output_tokens: 2, output_tokens_details: { reasoning_tokens: 1 } } } },
    ))
    const result = await finish('responses', { stream: true, effort: 'high' })
    expect(result).toEqual({ text: 'answer', summary: 'public', calls: [{ name: 'lookup', args: { q: 1 }, id: 'call' }], input: 1, output: 2, reasoning: 1 })
    expect(body().reasoning).toEqual({ effort: 'high', summary: 'auto' })
    stub.mockResolvedValueOnce(reply({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'yes' }] }] }))
    const second = await finish('responses', {}, [{ role: 'assistant', content: '', calls: result.calls }, { role: 'tool', callId: 'call', content: 'ok' }])
    expect(second.text).toBe('yes')
    expect(body(1).input).toEqual([{ type: 'item_reference', id: 'rs_1' }, { type: 'function_call', call_id: 'call', name: 'lookup', arguments: '{"q":1}' }, { type: 'function_call_output', call_id: 'call', output: 'ok' }])
  })

  it('handles Anthropic input_json_delta, separate usage events, and grouped results', async () => {
    stream(sse(
      { type: 'message_start', message: { usage: { input_tokens: 2 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'a', name: 'lookup', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '4}' } },
      { type: 'message_delta', usage: { output_tokens: 7 }, delta: { stop_reason: 'tool_use' } },
    ))
    const r = await finish('anthropic', { stream: true })
    expect(r).toEqual({ input: 2, output: 7, calls: [{ id: 'a', name: 'lookup', args: { a: 4 } }], text: '' })
    expect(body().system).toBe('instructions')
    expect(stub.mock.calls[0][1].headers['anthropic-version']).toBe('2023-06-01')
    stub.mockResolvedValueOnce(reply({ content: [{ type: 'text', text: 'done' }] }))
    await finish('anthropic', {}, [{ role: 'assistant', content: '', calls: [...r.calls, { ...r.calls[0], id: 'b' }] }, { role: 'tool', callId: 'a', content: 'ok' }, { role: 'tool', callId: 'b', content: 'ok' }])
    expect(body(1).messages).toHaveLength(2)
    expect(body(1).messages[1].content.map((x: any) => x.tool_use_id)).toEqual(['a', 'b'])
  })

  it('round trips Gemini function signatures, public summaries, and inline images', async () => {
    stream(sse({ candidates: [{ content: { parts: [{ thought: true, text: 'summary' }, { functionCall: { name: 'lookup', args: {} }, thoughtSignature: 'sig' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2, thoughtsTokenCount: 1 } }))
    const r = await finish('gemini', { stream: true, budget: 32 }, [{ role: 'user', content: 'look', images: ['data:image/jpeg;base64,AAA'] }])
    expect(r).toMatchObject({ summary: 'summary', text: '', input: 8, output: 2, reasoning: 1 })
    expect(stub.mock.calls[0][0]).toBe('https://provider.test/v1/models/model:streamGenerateContent?alt=sse')
    expect(body().contents[0].parts[1]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'AAA' } })
    expect(Object.keys(r.calls[0]).sort()).toEqual(['args', 'id', 'name'])
    stub.mockResolvedValueOnce(reply({ candidates: [{ content: { parts: [{ text: 'done' }] } }] }))
    await finish('gemini', {}, [{ role: 'assistant', content: '', calls: r.calls }, { role: 'tool', callId: r.calls[0].id, content: 'ok' }])
    expect(body(1).contents[0].parts[0]).toMatchObject({ thoughtSignature: 'sig', functionCall: { name: 'lookup' } })
    expect(body(1).contents[1].parts[0].functionResponse).toMatchObject({ name: 'lookup', response: { result: 'ok' } })
  })

  it('reads Ollama NDJSON, omits private thinking, and replays object-valued arguments', async () => {
    stream([{ message: { content: 'hello', thinking: 'private' } }, { message: { tool_calls: [{ function: { name: 'lookup', arguments: { n: 1 } } }] } }, { done: true, prompt_eval_count: 5, eval_count: 3 }].map(x => JSON.stringify(x)).join('\n'))
    const result = await finish('ollama', { stream: true, context: 4096, extra: { options: { seed: 1 } } })
    expect(result).toMatchObject({ text: 'hello', input: 5, output: 3 })
    expect(result.summary).toBeUndefined()
    expect(body().options).toEqual({ num_ctx: 4096, seed: 1 })
    stub.mockResolvedValueOnce(reply({ message: { content: 'done' } }))
    await finish('ollama', {}, [{ role: 'assistant', content: '', calls: result.calls }, { role: 'tool', callId: result.calls[0].id, content: 'ok' }])
    expect(body(1).messages[0].tool_calls[0].function.arguments).toEqual({ n: 1 })
    expect(body(1).messages[1].tool_name).toBe('lookup')
  })

  it('builds Azure and custom endpoints and honors auth, overrides and unsupported settings', async () => {
    stub.mockResolvedValue(reply(ok))
    const provider = { ...p('azure'), auth: 'custom', header: 'api-key', version: 'test', url: 'https://azure.test' }
    await complete(provider, 'key', { ...m, model: 'my model' }, messages, [], signal, vi.fn())
    expect(stub.mock.calls[0][0]).toBe('https://azure.test/openai/deployments/my%20model/chat/completions?api-version=test')
    expect(stub.mock.calls[0][1].headers['api-key']).toBe('key')
    await complete({ ...p('custom'), path: '/run/{model}?mode=live', auth: 'key', extra: { flag: true } }, 'key', { ...m, caps: { tools: 'unsupported', temperature: 'unsupported' }, temperature: 0.1 }, messages, [tool], signal, vi.fn())
    expect(stub.mock.calls[1][0]).toBe('https://provider.test/v1/run/model?mode=live')
    expect(stub.mock.calls[1][1].headers['x-api-key']).toBe('key')
    expect(body(1)).toMatchObject({ flag: true, model: m.model })
    expect(body(1).tools).toBeUndefined(); expect(body(1).temperature).toBeUndefined()
  })

  it('rejects partial or invalid calls instead of executing them with empty arguments', async () => {
    stream(sse({ choices: [{ delta: { tool_calls: [{ function: { name: 'lookup', arguments: '{}' } }] } }] }))
    await expect(finish('chat', { stream: true })).rejects.toThrow('Incomplete tool call')
    stub.mockResolvedValueOnce(reply({ choices: [{ message: { tool_calls: [{ function: { name: 'lookup', arguments: '{' } }] } }] }))
    await expect(finish('chat')).rejects.toThrow('tool arguments')
  })
})

describe('discovery, diagnostics and probes', () => {
  it('paginates Gemini lists, strips prefixes and excludes non-generative models', async () => {
    stub.mockResolvedValueOnce(reply({ models: [{ name: 'models/one' }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'next' }))
    stub.mockResolvedValueOnce(reply({ models: [{ name: 'models/one' }, { name: 'models/two' }] }))
    expect(await discover(p('gemini'), 'key', signal)).toEqual(['one', 'two'])
    expect(stub.mock.calls[1][0]).toBe('https://provider.test/v1/models?pageToken=next')
    stub.mockResolvedValueOnce(reply({ models: [{ name: 'local' }] }))
    expect(await testConnection({ ...p('ollama'), auth: 'none', url: 'http://localhost:11434/api' }, '', signal)).toContain('HTTP 200')
    expect(stub.mock.calls[2][0]).toBe('http://localhost:11434/api/tags')
    expect(stub.mock.calls[2][1].headers.Authorization).toBeUndefined()
  })

  it('keeps ignored settings unknown, tests actual behavior and reports explicit refusals', async () => {
    const progress = vi.fn()
    stub.mockImplementation(async (_, init) => {
      const data = JSON.parse(init.body!)
      if (data.stream) { init.onChunk!(JSON.stringify(ok)); return reply('') }
      if (data.tools) return reply({ choices: [{ message: { tool_calls: [{ function: { name: 'probe', arguments: '{"n":1}' } }] } }] })
      if (data.temperature === 'invalid') return reply({ error: { message: 'temperature must be a number' } }, 400)
      if (data.top_p) return reply({ error: { message: 'top_p is unsupported' } }, 400)
      return reply(ok)
    })
    const states = await scan(p('chat'), 'key', m, signal, progress)
    expect(states).toMatchObject({ stream: 'unknown', tools: 'supported', parallel: 'unknown', temperature: 'supported', topP: 'unsupported', 'effort:low': 'unknown' })
    expect(Object.fromEntries(progress.mock.calls)).toEqual(states)
  })

  it('does not turn outages or invalid credentials into negative capabilities, and honors cancellation', async () => {
    stub.mockResolvedValue(reply({ error: { message: 'bad token super-secret' } }, 401))
    await expect(testConnection(p('chat'), 'super-secret', signal)).rejects.toThrow('HTTP 401: bad token [redacted]')
    const states = await scan(p('chat'), 'super-secret', m, signal, vi.fn())
    expect(new Set(Object.values(states))).toEqual(new Set(['unknown']))
    expect(stub).toHaveBeenCalledTimes(2)
    await expect(scan(p('chat'), '', m, AbortSignal.abort(), vi.fn())).rejects.toMatchObject({ name: 'AbortError' })
    expect(stub).toHaveBeenCalledTimes(2)
  })
})
