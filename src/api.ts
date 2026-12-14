import { http } from './native'

type Json = Record<string, any>
export type Provider = {
  id: string; name: string; url: string; protocol: string; auth: string
  header?: string; path?: string; headers?: Record<string, string>; extra?: Json; version?: string
}
export type Model = {
  id: string; provider: string; model: string; alias?: string
  stream?: boolean; tools?: boolean; parallel?: boolean; temperature?: number
  topP?: number; topK?: number; maxTokens?: number; context?: number
  frequency?: number; presence?: number; stop?: string[]; effort?: string; budget?: number
  extra?: Json; inputPrice?: number; outputPrice?: number; caps?: Record<string, string>
}
export type Call = { id: string; name: string; args: Json }
export type Tool = { name: string; description: string; parameters: Json }
export type Msg = {
  role: 'system' | 'user' | 'assistant' | 'tool'; content: string; calls?: Call[]
  callId?: string; name?: string; images?: string[]
}
export type Result = {
  text: string; calls: Call[]; summary?: string; input?: number; output?: number; reasoning?: number
}

type Delta = (delta: string) => void
const isChat = (p: Provider) => ['chat', 'custom', 'azure'].includes(p.protocol)

function headers(p: Provider, key: string) {
  const fields: Record<string, string> = { 'Content-Type': 'application/json' }
  if (p.protocol === 'anthropic') fields['anthropic-version'] = p.version || '2023-06-01'
  if (p.auth === 'bearer' && key) fields.Authorization = `Bearer ${key}`
  if (p.auth === 'key' && key) fields['x-api-key'] = key
  if (p.auth === 'custom' && key) {
    if (!p.header?.trim()) throw Error('Set the custom authentication header name.')
    fields[p.header.trim()] = key
  }
  return { ...fields, ...p.headers }
}

// Keep endpoint overrides on the configured origin, including when the base has a query.
function endpoint(p: Provider, m?: Model, stream = false) {
  const u = new URL(p.url.trim())
  let base = u.pathname.replace(/\/+$/, '')
  const model = encodeURIComponent(m?.model || '')
  let path = m ? 'chat/completions' : 'models'
  switch (p.protocol) {
    case 'chat': case 'custom': break
    case 'responses': if (m) path = 'responses'; break
    case 'anthropic': if (m) path = 'messages'; break
    case 'gemini':
      if (m) {
        const id = encodeURIComponent(m.model.replace(/^models\//, ''))
        path = `models/${id}:${stream ? 'streamGenerateContent' : 'generateContent'}`
        if (stream) u.searchParams.set('alt', 'sse')
      }
      break
    case 'ollama':
      if (!base.endsWith('/api') && !(m && p.path)) base += '/api'
      path = m ? 'chat' : 'tags'
      break
    case 'azure':
      if (!/\/openai\/v1$/i.test(base)) {
        if (!u.searchParams.has('api-version')) u.searchParams.set('api-version', p.version || '2024-10-21')
        if (!(m && p.path)) {
          const deployment = /\/deployments\/[^/]+$/i
          if (!m) base = base.replace(deployment, '')
          if (!deployment.test(base)) {
            if (!base.endsWith('/openai')) base += '/openai'
            if (m) path = `deployments/${model}/${path}`
          }
        }
      }
      break
    default: throw Error(`Unknown protocol: ${p.protocol}`)
  }
  if (m && p.path) path = p.path.replaceAll('{model}', model)
  const [suffix, query] = path.split('?')
  u.pathname = base + '/' + suffix.replace(/^\/+/, '')
  new URLSearchParams(query).forEach((value, name) => u.searchParams.set(name, value))
  return u
}

function parse(s: string, label = 'provider response'): any {
  try { return JSON.parse(s) } catch { throw Error(`Invalid JSON in ${label}.`) }
}

class ProviderError extends Error {
  status: number
  constructor(status: number, data: any, key: string) {
    const e = data?.error ?? data
    const detail = typeof e === 'string' ? e : [e?.code, e?.param, e?.message || e?.detail].filter(Boolean).join(' ')
    const text = key ? detail.replaceAll(key, '[redacted]') : detail
    super(`${status ? `HTTP ${status}` : 'Provider error'}: ${text.slice(0, 500) || 'Request failed'}`)
    this.status = status
  }
}

function checkStatus(reply: Awaited<ReturnType<typeof http>>, key: string) {
  if (reply.status >= 200 && reply.status < 300) return
  let data = reply.body
  try { data = JSON.parse(reply.body) } catch { /* non-JSON diagnostic */ }
  throw new ProviderError(reply.status, data, key)
}

async function listModels(p: Provider, key: string, signal: AbortSignal, firstPage = false) {
  const url = endpoint(p)
  const ids = new Set<string>(), cursors = new Set<string>()
  for (;;) {
    signal.throwIfAborted()
    const reply = await http(url.href, { method: 'GET', headers: headers(p, key), signal })
    checkStatus(reply, key)
    const data = parse(reply.body)
    if (data?.error) throw new ProviderError(0, data, key)
    const rows = data?.data ?? data?.models ?? data?.value ?? data
    if (!Array.isArray(rows)) throw Error('No model list in the response. Check the provider base URL and protocol.')
    for (const row of rows) {
      if (p.protocol === 'gemini' && row?.supportedGenerationMethods && !row.supportedGenerationMethods.includes('generateContent')) continue
      const id = typeof row === 'string' ? row : row?.id ?? row?.model ?? row?.name
      if (typeof id === 'string' && id) ids.add(p.protocol === 'gemini' ? id.replace(/^models\//, '') : id)
    }
    const next = data.nextPageToken || (data.has_more && data.last_id)
    if (firstPage || !next || cursors.has(next)) return { ids: [...ids], status: reply.status }
    cursors.add(next)
    url.searchParams.set(data.nextPageToken ? 'pageToken' : 'after_id', next)
  }
}

export async function discover(p: Provider, key: string, signal: AbortSignal): Promise<string[]> {
  return (await listModels(p, key, signal)).ids
}

export async function testConnection(p: Provider, key: string, signal: AbortSignal): Promise<string> {
  const start = Date.now()
  const { ids, status } = await listModels(p, key, signal, true)
  return `HTTP ${status} · ${Date.now() - start} ms · ${ids.length} models on first page`
}

function image(src: string) {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(src)
  return { mimeType: match?.[1] || 'image/png', data: match?.[2] ?? src }
}
function imageUrl(src: string) {
  return /^(https?:|data:)/i.test(src) ? src : `data:image/png;base64,${src}`
}

// Keep wire-only metadata for the current tool loop out of the public result,
// project history, and usage estimates. The loop reuses the same Call objects.
const wire = new WeakMap<Call, { id?: string; signature?: string; references?: string[] }>()

function openAIHistory(messages: Msg[], responses: boolean, stored = true) {
  const items: Json[] = []
  for (const msg of messages) {
    if (msg.role === 'tool') {
      items.push(responses ? { type: 'function_call_output', call_id: msg.callId, output: msg.content }
        : { role: 'tool', tool_call_id: msg.callId, content: msg.content })
      continue
    }
    const content = !msg.images?.length ? msg.content : [
      { type: responses ? 'input_text' : 'text', text: msg.content },
      ...msg.images.map(src => responses ? { type: 'input_image', image_url: imageUrl(src) }
        : { type: 'image_url', image_url: { url: imageUrl(src) } }),
    ]
    const item: Json = { role: msg.role, content }
    if (responses && stored && msg.calls?.length) {
      for (const id of wire.get(msg.calls[0])?.references ?? []) items.push({ type: 'item_reference', id })
    }
    if (content || !responses || !msg.calls?.length) items.push(item)
    for (const call of msg.calls ?? []) {
      const fn = { name: call.name, arguments: JSON.stringify(call.args) }
      if (responses) items.push({ type: 'function_call', call_id: call.id, ...fn })
      else (item.tool_calls ??= []).push({ type: 'function', id: call.id, function: fn })
    }
  }
  return items
}

function blockHistory(messages: Msg[], gemini: boolean) {
  const turns: Json[] = [], previous = new Map<string, Call>()
  const field = gemini ? 'parts' : 'content'
  for (const msg of messages) {
    if (msg.role === 'system') continue
    const role = msg.role === 'assistant' ? (gemini ? 'model' : 'assistant') : 'user'
    const blocks: Json[] = []
    if (msg.role === 'tool') {
      const origin = previous.get(msg.callId || '')
      const name = msg.name || origin?.name
      const id = origin && wire.has(origin) ? wire.get(origin)?.id : msg.callId
      blocks.push(gemini ? { functionResponse: { name, id, response: { result: msg.content } } }
        : { type: 'tool_result', tool_use_id: msg.callId, content: msg.content })
    } else {
      if (msg.content) blocks.push(gemini ? { text: msg.content } : { type: 'text', text: msg.content })
      for (const src of msg.images ?? []) {
        const { mimeType, data } = image(src)
        const remote = /^https?:/i.test(src)
        if (gemini) blocks.push(remote ? { fileData: { fileUri: src } } : { inlineData: { mimeType, data } })
        else blocks.push({ type: 'image', source: remote ? { type: 'url', url: src } : { type: 'base64', media_type: mimeType, data } })
      }
      for (const call of msg.calls ?? []) {
        previous.set(call.id, call)
        const id = wire.has(call) ? wire.get(call)?.id : call.id
        blocks.push(gemini ? { functionCall: { name: call.name, args: call.args, id }, thoughtSignature: wire.get(call)?.signature }
          : { type: 'tool_use', id: call.id, name: call.name, input: call.args })
      }
    }
    // Parallel tool results must share one user turn, following the calling assistant.
    if (turns.at(-1)?.role === role) turns.at(-1)![field].push(...blocks)
    else turns.push({ role, [field]: blocks })
  }
  return turns
}

function ollamaHistory(messages: Msg[]) {
  const names = new Map<string, string>()
  return messages.map(msg => ({
    role: msg.role, content: msg.content, images: msg.images?.map(src => image(src).data),
    tool_name: msg.role === 'tool' ? msg.name || names.get(msg.callId || '') : undefined,
    tool_calls: msg.calls?.map(c => {
      names.set(c.id, c.name)
      return { function: { name: c.name, arguments: c.args } }
    }),
  }))
}

function settings(model: Model) {
  const m = { ...model }
  for (const key of ['temperature','topP','topK','maxTokens','context','frequency','presence','stop','budget','parallel'] as const) {
    if (m.caps?.[key] === 'unsupported') delete m[key]
  }
  if (m.caps?.[`effort:${m.effort}`] === 'unsupported') delete m.effort
  if (m.caps?.stream === 'unsupported') m.stream = false
  if (m.caps?.tools === 'unsupported') m.tools = false
  return m
}

function requestBody(p: Provider, m: Model, messages: Msg[], tools: Tool[], stream: boolean) {
  const { model, temperature, topP: top_p, topK: top_k, maxTokens, frequency: frequency_penalty,
    presence: presence_penalty, stop, effort, budget } = m
  const system = messages.filter(msg => msg.role === 'system').map(msg => msg.content).join('\n\n') || undefined
  const active = m.tools !== false && tools.length ? tools : undefined
  const functions = active?.map(fn => ({ type: 'function', function: fn }))
  const parallel_tool_calls = active && m.parallel !== undefined ? m.parallel : undefined
  let body: Json
  switch (p.protocol) {
    case 'anthropic':
      body = {
        model, messages: blockHistory(messages, false), system, stream,
        temperature, top_p, top_k, max_tokens: maxTokens ?? Math.max(4096, (typeof budget === 'number' ? budget : 0) + 1024), stop_sequences: stop,
        tools: active?.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })),
        tool_choice: parallel_tool_calls === undefined ? undefined : { type: 'auto', disable_parallel_tool_use: !parallel_tool_calls },
        thinking: effort === 'none' || budget === 0 ? { type: 'disabled' }
          : budget ? { type: 'enabled', budget_tokens: budget } : undefined,
        output_config: effort && effort !== 'none' ? { effort } : undefined,
      }
      break
    case 'gemini':
      body = {
        systemInstruction: system && { parts: [{ text: system }] }, contents: blockHistory(messages, true),
        generationConfig: {
          temperature, topP: top_p, topK: top_k, maxOutputTokens: maxTokens, stopSequences: stop,
          frequencyPenalty: frequency_penalty, presencePenalty: presence_penalty,
          thinkingConfig: effort === 'none' ? { thinkingBudget: 0 } : effort ? { thinkingLevel: effort.toUpperCase(), includeThoughts: true }
            : budget !== undefined ? { thinkingBudget: budget, includeThoughts: budget !== 0 } : undefined,
        },
        tools: active && [{ functionDeclarations: active.map(({ name, description, parameters }) => ({
          name, description, parametersJsonSchema: parameters,
        })) }],
      }
      break
    case 'ollama':
      body = {
        model, messages: ollamaHistory(messages), stream, tools: functions,
        think: effort === 'none' ? false : effort,
        options: { temperature, top_p, top_k, frequency_penalty, presence_penalty, stop, num_predict: maxTokens, num_ctx: m.context },
      }
      break
    case 'responses':
      body = {
        model, input: openAIHistory(messages, true, (m.extra?.store ?? p.extra?.store) !== false), stream, temperature, top_p, max_output_tokens: maxTokens,
        tools: active?.map(fn => ({ type: 'function', ...fn })), parallel_tool_calls,
        reasoning: effort ? { effort, summary: 'auto' } : undefined,
      }
      break
    default:
      body = {
        model, messages: openAIHistory(messages, false), stream,
        stream_options: stream ? { include_usage: true } : undefined,
        temperature, top_p, frequency_penalty, presence_penalty, stop, reasoning_effort: effort,
        [effort ? 'max_completion_tokens' : 'max_tokens']: maxTokens,
        tools: functions, parallel_tool_calls,
      }
  }
  // Preserve other generated nested options when overriding a single option.
  for (const extra of [p.extra, m.extra]) {
    for (const [key, value] of Object.entries(extra ?? {})) {
      if (value && typeof value === 'object' && !Array.isArray(value) && typeof body[key] === 'object' && !Array.isArray(body[key])) {
        body[key] = { ...body[key], ...value }
      } else body[key] = value
    }
  }
  return body
}

// Frame transport chunks independently of UTF-8/line/event boundaries. Some
// compatible providers ignore stream=true and return a single JSON document.
function decoder(ndjson: boolean, receive: (data: Json, framed: boolean) => void) {
  let buffer = '', document = '', payload = '', event = '', framed = false, done = false
  function emit(raw: string, frame: boolean) {
    if (raw.trim() === '[DONE]') { done = true; return }
    const value = parse(raw, frame ? 'stream event' : 'provider response')
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!item || typeof item !== 'object') throw Error('Expected a JSON object from the provider.')
      if (event && !item.type) item.type = event
      receive(item, frame)
    }
  }
  function flush() {
    if (payload.trim()) emit(payload, true)
    payload = ''; event = ''
  }
  function line(s: string) {
    if (done) return
    if (s.startsWith('data:')) {
      framed = true
      if (payload.trimEnd().endsWith('}')) {
        // Tolerate servers that omit the blank line between JSON events.
        let complete = false
        try { JSON.parse(payload); complete = true } catch { /* multiline event */ }
        if (complete) flush()
      }
      payload += (payload ? '\n' : '') + s.slice(5).trimStart()
    } else if (s.startsWith('event:')) {
      flush(); framed = true; event = s.slice(6).trim()
    } else if (!s.trim()) flush()
    else if (/^(?:id|retry)?:/.test(s)) return
    else if (ndjson && !framed) emit(s, true)
    else if (!framed) document += s + '\n'
  }
  return {
    push(chunk: string) {
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop()!
      for (const part of lines) line(part)
    },
    finish() {
      if (buffer) line(buffer)
      flush()
      if (document.trim()) emit(document, false)
      return done
    },
  }
}

type Draft = { id?: string; name?: string; args?: Json | string; thoughtSignature?: string }
function accumulator(p: Provider, key: string, onText: Delta, onSummary?: Delta) {
  const result: Result = { text: '', calls: [] }
  const calls = new Map<number, Draft>(), references = new Set<string>()
  let streamed = false, recognized = false, terminal = false, truncated = false
  function text(s: unknown) {
    if (typeof s === 'string' && s) { result.text += s; onText(s) }
  }
  // Only documented public summary fields, never raw reasoning_content,
  // thinking deltas, signatures, or encrypted reasoning payloads.
  function summary(s: unknown) {
    if (typeof s === 'string' && s) { result.summary = (result.summary ?? '') + s; onSummary?.(s) }
  }
  function usage(u?: Json) {
    if (!u) return
    const input = u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount ?? u.prompt_eval_count
    const output = u.completion_tokens ?? u.output_tokens ?? u.candidatesTokenCount ?? u.eval_count
    const reasoning = u.completion_tokens_details?.reasoning_tokens ?? u.output_tokens_details?.reasoning_tokens ?? u.thoughtsTokenCount
    if (typeof input === 'number') result.input = input
    if (typeof output === 'number') result.output = output
    if (typeof reasoning === 'number') result.reasoning = reasoning
  }
  function call(index: number, fn: Draft, append = false) {
    const current = calls.get(index) ?? {}
    if (fn.id) current.id = fn.id
    if (fn.name) current.name = append ? (current.name ?? '') + fn.name : fn.name
    if (fn.thoughtSignature) current.thoughtSignature = fn.thoughtSignature
    if (fn.args !== undefined) {
      current.args = append && typeof fn.args === 'string' && typeof current.args === 'string'
        ? current.args + fn.args : fn.args
    }
    calls.set(index, current)
  }
  function responseItem(item: Json, index: number, final: boolean) {
    if (item.type === 'reasoning' && item.id) references.add(item.id)
    if (item.type === 'function_call') {
      call(index, { id: item.call_id, name: item.name, args: item.arguments || undefined })
    } else if (final && item.type === 'message') {
      for (const part of item.content ?? []) {
        if (part.type === 'output_text') text(part.text)
        if (part.type === 'refusal') text(part.refusal)
      }
    } else if (final && item.type === 'reasoning') {
      for (const part of item.summary ?? []) if (part.type === 'summary_text') summary(part.text)
    }
  }
  function responses(data: Json) {
    const { type, output_index: index = 0 } = data
    if (type === 'response.failed' || data.status === 'failed') throw new ProviderError(0, data.response ?? data, key)
    if (type === 'response.output_text.delta' || type === 'response.refusal.delta') text(data.delta)
    if (type === 'response.reasoning_summary_text.delta') summary(data.delta)
    if (type === 'response.output_item.added' || type === 'response.output_item.done') responseItem(data.item, index, false)
    if (type === 'response.function_call_arguments.delta') call(index, { args: data.delta }, true)
    if (type === 'response.function_call_arguments.done') call(index, { args: data.arguments })
    const final = type === 'response.completed' || type === 'response.incomplete' ? data.response : data
    if (final?.output || final?.output_text || final?.object === 'response') {
      const needText = !result.text, needSummary = !result.summary
      for (const [i, item] of (final.output ?? []).entries()) {
        responseItem(item, i, item.type === 'reasoning' ? needSummary : needText)
      }
      if (!result.text) text(final.output_text)
      usage(final.usage)
      terminal = true
      truncated = final.status === 'incomplete'
    }
    if (type?.startsWith('response.') || terminal) recognized = true
  }
  function anthropic(data: Json) {
    if (data.type === 'message_start') usage(data.message?.usage)
    usage(data.usage)
    if (data.type === 'message_stop' || data.stop_reason || data.delta?.stop_reason) terminal = true
    if ((data.stop_reason || data.delta?.stop_reason) === 'max_tokens') truncated = true
    if (data.content || data.content_block || data.delta || terminal) recognized = true
    for (const [i, part] of (data.content ?? [data.content_block || data.delta]).entries()) {
      const index = data.index ?? i
      if (part?.type === 'text' || part?.type === 'text_delta') text(part.text)
      if (part?.type === 'tool_use') call(index, { id: part.id, name: part.name, args: part.input })
      if (part?.type === 'input_json_delta') call(index, { args: part.partial_json }, true)
    }
  }
  function receive(data: Json, framed: boolean) {
    if (data.error || data.type === 'error') throw new ProviderError(0, data, key)
    if (framed && (p.protocol !== 'ollama' || data.done === false)) streamed = true
    if (p.protocol === 'responses') return responses(data)
    if (p.protocol === 'anthropic') return anthropic(data)
    if (p.protocol === 'gemini') {
      usage(data.usageMetadata)
      const candidate = data.candidates?.[0]
      if (data.promptFeedback?.blockReason) throw Error(`Prompt blocked: ${data.promptFeedback.blockReason}`)
      if (candidate) recognized = true
      if (candidate?.finishReason) {
        terminal = true
        truncated = candidate.finishReason !== 'STOP'
      }
      for (const part of candidate?.content?.parts ?? []) {
        if (part.thought) summary(part.text) // Gemini includeThoughts returns thought summaries.
        else text(part.text)
        const fn = part.functionCall
        if (fn) call(calls.size, { id: fn.id, name: fn.name, args: fn.args, thoughtSignature: part.thoughtSignature })
      }
      return
    }
    const ollama = p.protocol === 'ollama'
    const choice = data.choices?.[0]
    const message = ollama ? data.message : choice?.delta ?? choice?.message
    usage(ollama ? data : data.usage)
    if (message) recognized = true
    if (data.done || choice?.finish_reason) terminal = true
    if (choice?.finish_reason === 'length' || data.done_reason === 'length') truncated = true
    if (Array.isArray(message?.content)) {
      for (const part of message.content) if (part.type === 'text') text(part.text)
    } else text(message?.content ?? message?.refusal)
    summary(message?.reasoning_summary)
    for (const [i, tool] of (message?.tool_calls ?? []).entries()) {
      const fn = tool.function
      const index = ollama ? calls.size : tool.index ?? i
      call(index, { id: tool.id, name: fn?.name, args: fn?.arguments }, !!choice?.delta)
    }
  }
  function finish(done: boolean) {
    if (!recognized) throw Error('No recognizable completion in the provider response.')
    if (calls.size && (truncated || (streamed && !terminal && !done))) throw Error('Incomplete tool call response.')
    for (const [, draft] of [...calls].sort(([a], [b]) => a - b)) {
      const args = typeof draft.args === 'string' ? parse(draft.args, 'tool arguments') : draft.args ?? {}
      if (!draft.name || !args || typeof args !== 'object' || Array.isArray(args)) throw Error('Invalid tool call from provider.')
      const ready: Call = { id: draft.id || `call_${crypto.randomUUID()}`, name: draft.name, args }
      if (p.protocol === 'gemini') wire.set(ready, { id: draft.id, signature: draft.thoughtSignature })
      if (references.size) wire.set(ready, { references: [...references] })
      result.calls.push(ready)
    }
    return { result, streamed }
  }
  return { receive, finish }
}

async function run(p: Provider, key: string, model: Model, messages: Msg[], tools: Tool[],
  signal: AbortSignal, onText: Delta, onSummary?: Delta) {
  signal.throwIfAborted()
  const m = settings(model)
  const stream = m.stream !== false
  const body = requestBody(p, m, messages, tools, stream)
  const acc = accumulator(p, key, onText, onSummary)
  const frames = decoder(p.protocol === 'ollama' && stream, acc.receive)
  // Native callbacks are dispatched outside the HTTP promise. Save parse errors
  // for the caller rather than throwing in a WebView event handler.
  let failure: unknown
  const onChunk = (chunk: string) => {
    if (failure || signal.aborted) return
    try { frames.push(chunk) } catch (e) { failure = e }
  }
  const reply = await http(endpoint(p, m, stream).href, {
    method: 'POST', headers: headers(p, key), body: JSON.stringify(body), signal,
    onChunk: stream ? onChunk : undefined,
  })
  signal.throwIfAborted()
  checkStatus(reply, key)
  if (failure) throw failure
  if (reply.body) frames.push(reply.body)
  return acc.finish(frames.finish())
}

export async function complete(p: Provider, key: string, m: Model, messages: Msg[], tools: Tool[],
  signal: AbortSignal, onText: Delta, onSummary?: Delta): Promise<Result> {
  return (await run(p, key, m, messages, tools, signal, onText, onSummary)).result
}

type State = 'supported' | 'unsupported' | 'unknown'
const probeTool: Tool = {
  name: 'probe', description: 'Return the number unchanged.',
  parameters: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
}
const fields: Record<string, RegExp> = {
  stream: /\bstream(ing)?\b|streamgeneratecontent/i,
  tools: /\btools?\b|tool[_ ]?(use|call)|function[_ ]?(call|declaration)/i,
  parallel: /parallel/i,
  temperature: /temperature/i, topP: /top[_ ]?p/i, topK: /top[_ ]?k/i,
  maxTokens: /max[_ ]?(?:output[_ ]?)?tokens|num_predict/i,
  frequency: /frequency/i, presence: /presence/i, stop: /stop/i,
  effort: /effort|think(?:ing)?[_ ]?(?:level)?/i, budget: /budget/i,
}
function parameterError(e: unknown, label: string) {
  return e instanceof ProviderError && [0, 400, 422].includes(e.status) && fields[label].test(e.message)
}
function rejection(e: unknown, label: string): State {
  if (!parameterError(e, label)) return 'unknown'
  const message = (e as Error).message
  if (/not supported|unsupported|does not support|unknown (field|parameter)|unrecognized|not (permitted|allowed)|extra inputs|not available|only .*supported/i.test(message)) return 'unsupported'
  if (label === 'effort' && /invalid (value|enum)|must be one of|supported values/i.test(message)) return 'unsupported'
  return 'unknown'
}

// Probe one feature at a time. A 2xx response alone is not evidence of
// support: compatible gateways often accept and silently discard parameters.
export async function scan(p: Provider, key: string, m: Model, signal: AbortSignal,
  progress: (label: string, state: string) => void): Promise<Record<string, string>> {
  const states: Record<string, State> = {}
  const base: Model = { id: m.id, model: m.model, provider: m.provider, stream: false }
  // Do not include custom prompt fields, prior scan results, or caller tools.
  const provider = { ...p, extra: undefined }
  let halted = false
  async function probe(options: Partial<Model>, prompt = 'Reply only OK.', tools: Tool[] = []) {
    signal.throwIfAborted()
    try {
      return await run(provider, key, { ...base, ...options }, [{ role: 'user', content: prompt }], tools, signal, () => {})
    } catch (e) {
      signal.throwIfAborted()
      if (e instanceof ProviderError ? [401, 403, 404, 429].includes(e.status) || e.status >= 500 : e instanceof TypeError || /network|timed out|connection/i.test(String(e))) halted = true
      throw e
    }
  }
  async function check(label: string, test: () => Promise<State>) {
    signal.throwIfAborted()
    let state: State = 'unknown'
    if (!halted) {
      try { state = await test() } catch (e) {
        signal.throwIfAborted()
        state = rejection(e, label.split(':')[0])
      }
    }
    states[label] = state
    progress(label, state)
  }
  await check('stream', async () => {
    const reply = await probe({ stream: true })
    return reply.streamed && reply.result.text ? 'supported' : 'unknown'
  })
  await check('tools', async () => {
    const { result } = await probe({ tools: true }, 'Call probe with n=1. Do not reply with text.', [probeTool])
    return result.calls.some(c => c.name === 'probe' && c.args.n === 1) ? 'supported' : 'unknown'
  })
  await check('parallel', async () => {
    if (states.tools !== 'supported') return 'unknown'
    const { result } = await probe({ tools: true, parallel: true }, 'In one response call probe twice in parallel, with n=1 and n=2.', [probeTool])
    return [1, 2].every(n => result.calls.some(c => c.name === 'probe' && c.args.n === n)) ? 'supported' : 'unknown'
  })

  // A rejected invalid control establishes that the provider actually checks
  // the field. Never infer rejection of a valid setting from an unrelated 4xx.
  async function validates(label: string, invalid: Partial<Model>) {
    if (halted) return false
    try { await probe(invalid) } catch (e) {
      signal.throwIfAborted()
      return parameterError(e, label) && /invalid|expected|must be|out of range|cannot unmarshal|one of|greater than|less than|supported values|should be/i.test(String(e))
    }
    return false
  }
  const controls: Record<string, unknown> = { temperature: 0.3, topP: 0.7, maxTokens: 32 }
  const anthropic = p.protocol === 'anthropic', gemini = p.protocol === 'gemini', ollama = p.protocol === 'ollama'
  if (anthropic || gemini || ollama) controls.topK = 8
  if (isChat(p) || gemini || ollama) {
    if (m.frequency !== undefined) controls.frequency = 0.1
    if (m.presence !== undefined) controls.presence = 0.1
  }
  if (m.stop && p.protocol !== 'responses') controls.stop = ['XYZ']
  if (m.budget !== undefined && (anthropic || gemini)) controls.budget = 1024
  for (const [label, value] of Object.entries(controls)) {
    await check(label, async () => {
      await probe({ [label]: value })
      return await validates(label, { [label]: label === 'stop' ? 42 : 'invalid' }) ? 'supported' : 'unknown'
    })
  }
  const levels = new Set(['low', 'medium', 'high'])
  if (m.effort) levels.add(m.effort)
  let effortChecked: boolean | undefined
  for (const effort of levels) {
    await check(`effort:${effort}`, async () => {
      await probe({ effort })
      // Reasoning token counts alone do not prove a specific effort was honored.
      if (effort === 'none' && (anthropic || ollama || gemini)) return 'unknown'
      effortChecked ??= await validates('effort', { effort: 'invalid' })
      return effortChecked ? 'supported' : 'unknown'
    })
  }
  return states
}
