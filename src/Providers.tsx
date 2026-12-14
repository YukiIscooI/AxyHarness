import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  KeyRound,
  Pencil,
  PlugZap,
  Plus,
  ScanLine,
  Search,
  Server,
  Trash2,
  X,
} from 'lucide-react'
import { discover, scan, testConnection, type Model, type Provider } from './api'
import { checkURL, platform, saveSecret, secret, uid } from './native'
import './providers.css'

type Props = {
  providers: Provider[]
  models: Model[]
  save: (p: Provider[], m: Model[]) => void
  select: (id: string) => void
  initialAdd?: boolean
}
type Editor = { provider: Provider; model?: Model; connection: boolean }
type Pair = [string, string]
type Status = { at: string; text: string; error?: boolean }
const protocols: Record<string, string> = {
  chat: 'Chat Completions',
  responses: 'Responses',
  anthropic: 'Anthropic Messages',
  gemini: 'Gemini',
  ollama: 'Ollama',
  azure: 'Azure OpenAI',
  custom: 'Custom (chat compatible)',
}
const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const labels: Record<string, string> = {
  stream: 'Streaming',
  tools: 'Tool calls',
  parallel: 'Parallel tool calls',
  vision: 'Image input',
  temperature: 'Temperature',
  topP: 'Top P',
  topK: 'Top K',
  maxTokens: 'Max output tokens',
  context: 'Context window',
  frequency: 'Frequency penalty',
  presence: 'Presence penalty',
  stop: 'Stop sequences',
  budget: 'Thinking budget',
  inputPrice: 'Input price',
  outputPrice: 'Output price',
  ...Object.fromEntries(efforts.map((e) => ['effort:' + e, 'Effort · ' + e])),
}
const features = Object.keys(labels).filter((k) => !k.endsWith('Price'))
const headerName = /^[!#$%&'*+.^_`|~a-zA-Z0-9-]+$/
const sensitive =
  /^(?:.*[-_])?(?:authorization|cookie|password|secret|key|api[-_]?key|access[-_]?token|token|credential|signature)$/i
const pretty = (v: unknown) => (v == null ? '' : JSON.stringify(v, null, 2))
function origin(url: string) {
  try {
    return checkURL(url.trim()).origin
  } catch {
    return ''
  }
}
function extra(text: string) {
  if (!text.trim()) return undefined
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw Error('Request options must be valid JSON.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Request options must be a JSON object.')
  JSON.stringify(value, (key, v) => {
    if (sensitive.test(key) || key === 'headers' || key === '__proto__')
      throw Error('Use the protected key and header fields for credentials, not request options.')
    return v
  })
  return value
}
function stops(text: string) {
  if (!text.trim()) return undefined
  try {
    const values = JSON.parse(text)
    if (Array.isArray(values) && values.every((s) => typeof s === 'string' && s)) return values.length ? values : undefined
  } catch {
    /* Do not display raw JSON errors. */
  }
  throw Error('Stop sequences must be a JSON array of non-empty strings.')
}
function newProvider(): Editor {
  return { provider: { id: uid(), name: '', url: '', protocol: 'chat', auth: 'bearer' }, connection: true }
}
function replace<T extends { id: string }>(items: T[], item: T) {
  return items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item]
}
function Message({ status }: { status: Status }) {
  return (
    <div role={status.error ? 'alert' : 'status'} className={'pv-note' + (status.error ? ' pv-error' : '')}>
      {status.error ? <CircleAlert /> : <CheckCircle2 />}
      <span>{status.text}</span>
    </div>
  )
}

export default function Providers(props: Props) {
  const { providers, models, save, select, initialAdd } = props
  const [edit, setEdit] = useState<Editor | undefined>(() => (initialAdd || !providers.length ? newProvider() : undefined))
  const [remove, setRemove] = useState<Provider | Model>()
  const [deleting, setDeleting] = useState(false)
  const [failed, setFailed] = useState(false)
  async function erase(item: Provider | Model) {
    setDeleting(true)
    try {
      if ('model' in item)
        save(
          providers,
          models.filter((m) => m.id !== item.id)
        )
      else {
        await saveSecret('provider:' + item.id, null)
        save(
          providers.filter((p) => p.id !== item.id),
          models.filter((m) => m.provider !== item.id)
        )
      }
      setRemove(undefined)
    } catch {
      setFailed(true)
    } finally {
      setDeleting(false)
    }
  }
  function confirm(item: Provider | Model) {
    return (
      remove === item && (
        <div className="pv-confirm">
          <span>
            {'model' in item ? `Remove ${item.alias || item.model}?` : `Remove ${item.name}, its credentials and all its models?`}
          </span>
          <div className="row">
            <button className="btn" disabled={deleting} onClick={() => setRemove(undefined)}>
              Cancel
            </button>
            <button className="btn pv-danger" disabled={deleting} onClick={() => erase(item)}>
              Remove
            </button>
          </div>
          {failed && (
            <span className="pv-danger" role="alert">
              Could not remove credentials. Try again.
            </span>
          )}
        </div>
      )
    )
  }
  function actions(p: Provider, m?: Model) {
    const name = m ? m.alias || m.model : p.name
    return (
      <>
        <button
          className="icon"
          title={'Edit ' + name}
          aria-label={'Edit ' + name}
          disabled={deleting}
          onClick={() => {
            setRemove(undefined)
            setEdit({ provider: p, model: m, connection: !m })
          }}
        >
          <Pencil />
        </button>
        <button
          className="icon"
          title={'Remove ' + name}
          aria-label={'Remove ' + name}
          disabled={deleting}
          onClick={() => {
            setFailed(false)
            setRemove(m || p)
          }}
        >
          <Trash2 />
        </button>
      </>
    )
  }
  return (
    <div className="providers">
      {edit ? (
        <EditorPanel {...props} edit={edit} back={() => setEdit(undefined)} />
      ) : (
        <div className="pv-stack">
          <div className="pv-bar">
            <span className="muted">
              {providers.length ? `${models.length} model${models.length === 1 ? '' : 's'}` : 'No providers yet'}
            </span>
            <button
              className="btn primary"
              disabled={deleting}
              onClick={() => {
                setRemove(undefined)
                setEdit(newProvider())
              }}
            >
              <Plus />
              Add provider
            </button>
          </div>
          {providers.map((p) => {
            const list = models.filter((m) => m.provider === p.id)
            return (
              <div key={p.id} className="pv-card">
                <div className="pv-item pv-provider">
                  <Server />
                  <div className="pv-name">
                    <strong>{p.name}</strong>
                    <small>
                      {protocols[p.protocol]} · {origin(p.url)}
                    </small>
                  </div>
                  {actions(p)}
                </div>
                {confirm(p)}
                {list.map((m) => (
                  <div key={m.id}>
                    <div className="pv-item">
                      <div className="pv-name">
                        <strong>{m.alias || m.model}</strong>
                        {m.alias && <small>{m.model}</small>}
                      </div>
                      <button className="btn" disabled={deleting} onClick={() => select(m.id)}>
                        Use
                      </button>
                      {actions(p, m)}
                    </div>
                    {confirm(m)}
                  </div>
                ))}
                <button
                  className="pv-add row"
                  disabled={deleting}
                  onClick={() => {
                    setRemove(undefined)
                    setEdit({ provider: p, connection: false })
                  }}
                >
                  <Plus />
                  Add model
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function EditorPanel({ providers, models, save, select, edit, back }: Props & { edit: Editor; back: () => void }) {
  const { provider, model, connection } = edit
  const isNew = !providers.some((p) => p.id === provider.id)
  const hasModel = isNew || !connection
  const [p, setP] = useState(provider)
  const [m, setM] = useState<Model>(() => model ?? { id: uid(), provider: provider.id, model: '' })
  const [key, setKey] = useState('')
  const [headers, setHeaders] = useState<Pair[]>([])
  const [body, setBody] = useState(pretty(provider.extra))
  const [options, setOptions] = useState(pretty(model?.extra))
  const [stop, setStop] = useState(pretty(model?.stop))
  const [loading, setLoading] = useState(!isNew)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState<Status>()
  const [found, setFound] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [confirmScan, setConfirmScan] = useState(false)
  const [progress, setProgress] = useState('')
  const [showCaps, setShowCaps] = useState(false)
  const job = useRef<AbortController | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const changedOrigin = !isNew && origin(provider.url) !== origin(p.url)
  const hasCaps = !!Object.keys(m.caps || {}).length
  const title = connection ? (isNew ? 'Add provider' : 'Edit provider') : model ? 'Edit model' : 'Add model'

  useEffect(() => {
    let active = true
    form.current?.scrollIntoView({ block: 'start' })
    if (!isNew)
      secret('provider:' + provider.id)
        .then((value) => {
          if (!active) return
          const data = JSON.parse(value || '{}')
          const pairs = Object.entries<string>(data.headers || {})
          if (typeof (data.key ?? '') !== 'string' || pairs.some(([, value]) => typeof value !== 'string')) throw Error()
          setKey(data.key || '')
          setHeaders(pairs)
        })
        .catch(() => {
          if (active) setLoadFailed(true)
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    return () => {
      active = false
      job.current?.abort()
    }
  }, [isNew, provider.id])

  function change(patch: Partial<Provider>) {
    // Invalidate both stored and newly typed credentials as soon as the destination changes.
    if (patch.url !== undefined && origin(p.url) && origin(p.url) !== origin(patch.url)) {
      setKey('')
      setHeaders([])
    }
    setP({ ...p, ...patch })
    setFound([])
    setStatus(undefined)
    setConfirmScan(false)
    if (patch.url !== undefined || patch.protocol || patch.path !== undefined) setM({ ...m, caps: undefined })
  }
  function protocol(value: string) {
    const header = value === 'gemini' ? 'x-goog-api-key' : value === 'azure' ? 'api-key' : undefined
    const auth = header ? 'custom' : value === 'anthropic' ? 'key' : value === 'ollama' ? 'none' : 'bearer'
    change({ protocol: value, header, auth, version: '' })
  }
  function modelId(value: string) {
    setM({ ...m, model: value, caps: undefined })
    setConfirmScan(false)
    setStatus(undefined)
  }
  function prepare() {
    let url: URL
    try {
      url = checkURL(p.url.trim())
    } catch {
      throw Error('Enter an HTTPS or local HTTP base URL without credentials or a fragment.')
    }
    const path = p.path?.trim() || undefined
    if (path && /^(?:\w+:|\/\/)|[\\#]/.test(path)) throw Error('Use a relative request path, not a full URL.')
    if ([...url.searchParams.keys(), ...new URLSearchParams(path?.split('?')[1] || '').keys()].some((k) => sensitive.test(k)))
      throw Error('Do not put credentials in the URL. Use API key or custom headers.')
    const header = p.auth === 'custom' ? p.header?.trim() : undefined
    if (p.auth === 'custom' && !headerName.test(header || '')) throw Error('Enter a valid authentication header name.')
    const token = p.auth === 'none' ? '' : key.trim()
    if (p.auth !== 'none' && !token)
      throw Error(connection ? 'Enter your API key or choose no authentication.' : 'Edit the provider to enter an API key first.')
    const pairs = headers.filter(([n, v]) => n || v).map<Pair>(([n, v]) => [n.trim(), v.trim()])
    if (pairs.some(([name, value]) => !headerName.test(name) || !value || /[\r\n]/.test(value)))
      throw Error('Each custom header needs a valid name and value.')
    const authField = p.auth === 'bearer' ? 'authorization' : p.auth === 'key' ? 'x-api-key' : header?.toLowerCase()
    const names = pairs.map(([name]) => name.toLowerCase())
    if (new Set(names).size !== names.length || (authField && names.includes(authField)))
      throw Error('Header names must be unique, including the authentication header.')
    const clean: Provider = {
      id: p.id,
      name: p.name.trim() || url.host,
      url: p.url.trim(),
      protocol: p.protocol,
      path,
      version: p.version?.trim() || undefined,
      auth: p.auth,
      header,
      extra: extra(body),
    }
    const credentials = { key: token, headers: Object.fromEntries(pairs) }
    return { clean, credentials }
  }
  function configured(): Model {
    if (!m.model.trim()) throw Error('Enter a model ID or discover a model first.')
    return { ...m, model: m.model.trim(), alias: m.alias?.trim() || undefined, stop: stops(stop), extra: extra(options) }
  }
  async function run(at: 'test' | 'discover' | 'scan' | 'save', use = false) {
    if (job.current || loading || loadFailed) return
    setStatus(undefined)
    setConfirmScan(false)
    setProgress('')
    const controller = new AbortController()
    const { signal } = controller
    job.current = controller
    setBusy(at)
    let fallback = ''
    try {
      if (at === 'save') {
        const next = hasModel && (!isNew || m.model.trim()) ? configured() : undefined
        let updated = models,
          connections = providers
        if (connection) {
          const { clean, credentials } = prepare()
          // Use a new secret slot so an in-flight call to the old origin can never read the new key.
          if (changedOrigin) clean.id = uid()
          fallback = 'Could not save credentials. Check device storage and try again.'
          await saveSecret('provider:' + clean.id, JSON.stringify(credentials))
          if (changedOrigin) {
            try {
              await saveSecret('provider:' + p.id, null)
            } catch (error) {
              await saveSecret('provider:' + clean.id, null)
              throw error
            }
            updated = models.map((v) => (v.provider === p.id ? { ...v, provider: clean.id, caps: undefined } : v))
          }
          connections = isNew ? [...providers, clean] : providers.map((v) => (v.id === p.id ? clean : v))
        }
        save(connections, next ? replace(updated, next) : updated)
        back()
        if (use && next) select(next.id)
        return
      }
      const { clean, credentials } = prepare()
      const request = { ...clean, headers: credentials.headers }
      const token = credentials.key
      const current = at === 'scan' ? configured() : undefined
      // Provider responses can echo sensitive headers. Never render raw error messages.
      fallback =
        'Request failed. Check the base URL, protocol and credentials.' +
        (platform === 'web' ? ' The provider must also allow browser requests.' : '')
      let text: string
      if (at === 'test') text = await testConnection(request, token, signal)
      else if (current) {
        const caps = await scan(request, token, current, signal, (label, state) => {
          if (!signal.aborted) setProgress(`${labels[label] || label}: ${state}`)
        })
        signal.throwIfAborted()
        setM({ ...m, caps: { ...m.caps, ...caps } })
        setShowCaps(true)
        const count = Object.values(caps).filter((s) => s === 'supported').length
        text = `${count} of ${Object.keys(caps).length} checks confirmed support. Review and save the results.`
      } else {
        const response = await discover(request, token, signal)
        signal.throwIfAborted()
        const privateValues = [token, ...Object.values(credentials.headers)].filter(Boolean)
        const ids = response.filter(
          (id) => !privateValues.some((value) => id === value || (value.length >= 8 && id.includes(value)))
        )
        setFound(ids)
        setFilter('')
        text = ids.length
          ? `${ids.length} model${ids.length === 1 ? '' : 's'} found. Choose one below.`
          : 'No models listed. You can still enter an ID manually.'
      }
      if (!signal.aborted) setStatus({ at, text })
    } catch (e) {
      const code = (e as { status?: number })?.status
      const prefix = typeof code === 'number' && code ? `HTTP ${code}. ` : ''
      if (!signal.aborted)
        setStatus({ at, text: prefix + (fallback || (e instanceof Error ? e.message : 'Check your settings.')), error: true })
    } finally {
      if (job.current === controller) {
        job.current = null
        setBusy('')
      }
    }
  }
  function feedback(at: string) {
    if (busy === at)
      return (
        <div className="pv-bar" role="status">
          <span className="muted">{at === 'scan' ? progress || 'Scanning…' : at === 'save' ? 'Saving…' : 'Connecting…'}</span>
          {at !== 'save' && (
            <button type="button" className="btn" onClick={() => job.current?.abort()}>
              Stop
            </button>
          )}
        </div>
      )
    return status?.at === at ? <Message status={status} /> : null
  }
  function requestOptions(value: string, update: (value: string) => void) {
    return (
      <label>
        Extra request body (JSON)
        <textarea
          className="field"
          rows={3}
          spellCheck={false}
          placeholder="{}"
          value={value}
          onChange={(e) => update(e.target.value)}
        />
        <small>Saved as plain text. Keep keys and credentials out of this field.</small>
      </label>
    )
  }
  function numeric(
    k:
      | 'maxTokens'
      | 'context'
      | 'topP'
      | 'temperature'
      | 'topK'
      | 'frequency'
      | 'presence'
      | 'budget'
      | 'inputPrice'
      | 'outputPrice',
    min = 0,
    max?: number,
    step: number | 'any' = 'any'
  ) {
    return (
      <label>
        {labels[k]}
        <input
          className="field"
          type="number"
          min={min}
          max={max}
          step={step}
          placeholder="Default"
          defaultValue={m[k]}
          disabled={m.caps?.[k] === 'unsupported'}
          onChange={(e) => setM({ ...m, [k]: e.target.value === '' ? undefined : e.target.valueAsNumber })}
        />
      </label>
    )
  }
  const blocked = loading || loadFailed || !!busy
  return (
    <form
      className="pv-stack"
      autoComplete="off"
      ref={form}
      onSubmit={(e) => {
        e.preventDefault()
        void run('save')
      }}
    >
      <div className="row">
        <button
          className="icon"
          type="button"
          disabled={busy === 'save'}
          title="Back to providers"
          aria-label="Back to providers"
          onClick={back}
        >
          <ArrowLeft />
        </button>
        <strong>{title}</strong>
        {!connection && <span className="pv-ellipsis muted">{p.name}</span>}
      </div>
      {loading && (
        <span role="status" className="muted">
          Loading credentials…
        </span>
      )}
      {loadFailed && (
        <Message status={{ at: '', text: 'Cannot read protected credentials. Reopen this provider to retry.', error: true }} />
      )}
      {connection && (
        <>
          <fieldset
            className="pv-stack"
            disabled={blocked}
            onChange={() => {
              setFound([])
              setStatus(undefined)
            }}
          >
            <div className="pv-grid">
              <label>
                Provider name
                <input
                  className="field"
                  value={p.name}
                  placeholder="Defaults to host name"
                  onChange={(e) => setP({ ...p, name: e.target.value })}
                />
              </label>
              <label>
                Protocol
                <select className="field" value={p.protocol} onChange={(e) => protocol(e.target.value)}>
                  {Object.entries(protocols).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Base URL
              <input
                className="field"
                inputMode="url"
                spellCheck={false}
                autoCapitalize="none"
                value={p.url}
                placeholder="https://…"
                onChange={(e) => change({ url: e.target.value })}
              />
              <small>Include the API prefix (such as /v1), not the request path.</small>
            </label>
            {changedOrigin && (
              <div className="pv-note">
                <KeyRound />
                New origin. Re-enter any key and private headers for this server.
              </div>
            )}
            <div className="pv-grid">
              <label>
                Authentication
                <select className="field" value={p.auth} onChange={(e) => change({ auth: e.target.value })}>
                  <option value="bearer">Bearer token</option>
                  <option value="key">x-api-key</option>
                  <option value="custom">Custom header</option>
                  <option value="none">None</option>
                </select>
              </label>
              {p.auth === 'custom' && (
                <label>
                  Header name
                  <input
                    className="field"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={p.header || ''}
                    placeholder="Header name"
                    onChange={(e) => change({ header: e.target.value })}
                  />
                </label>
              )}
              {p.auth !== 'none' && (
                <label>
                  API key
                  <input
                    className="field"
                    autoComplete="new-password"
                    type="password"
                    placeholder="Enter key"
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                </label>
              )}
            </div>
            <small className="row">
              <KeyRound />
              {platform === 'web'
                ? 'Keys and headers stay in memory until you reload.'
                : 'Keys and headers are kept in protected device storage.'}
            </small>
            <details>
              <summary>
                <ChevronDown />
                Advanced connection{headers.length ? ` · ${headers.length} headers` : ''}
              </summary>
              <div className="pv-stack">
                <div className="pv-grid">
                  <label>
                    Request path
                    <input
                      className="field"
                      value={p.path || ''}
                      placeholder="Protocol default"
                      onChange={(e) => change({ path: e.target.value })}
                    />
                    <small>Relative to base URL. Use {'{model}'} for the ID.</small>
                  </label>
                  {(p.protocol === 'azure' || p.protocol === 'anthropic') && (
                    <label>
                      API version
                      <input
                        className="field"
                        value={p.version || ''}
                        placeholder="Protocol default"
                        onChange={(e) => change({ version: e.target.value })}
                      />
                    </label>
                  )}
                </div>
                <div className="pv-bar">
                  <strong>Custom HTTP headers</strong>
                  <button className="btn" type="button" onClick={() => setHeaders([...headers, ['', '']])}>
                    <Plus />
                    Add header
                  </button>
                </div>
                {headers.map((pair, i) => (
                  <div className="row" key={i}>
                    {pair.map((value, j) => (
                      <input
                        key={j}
                        type={j ? 'password' : 'text'}
                        className="field"
                        autoComplete="new-password"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-label={`Header ${i + 1} ${j ? 'value' : 'name'}`}
                        placeholder={j ? 'Value' : 'Name'}
                        value={value}
                        onChange={(e) => {
                          const next = [...headers]
                          next[i] = [...pair]
                          next[i][j] = e.target.value
                          setHeaders(next)
                        }}
                      />
                    ))}
                    <button
                      type="button"
                      className="icon"
                      aria-label="Remove header"
                      onClick={() => setHeaders(headers.filter((_, n) => n !== i))}
                    >
                      <X />
                    </button>
                  </div>
                ))}
                {requestOptions(body, setBody)}
              </div>
            </details>
            <div>
              <button type="button" className="btn" onClick={() => run('test')}>
                <PlugZap />
                Test connection
              </button>
            </div>
          </fieldset>
          {feedback('test')}
        </>
      )}
      {hasModel && (
        <>
          <fieldset className="pv-stack" disabled={blocked}>
            <div className="pv-bar">
              <strong>{isNew ? 'First model (optional)' : 'Model'}</strong>
              <button type="button" className="btn" onClick={() => run('discover')}>
                <Search />
                Discover
              </button>
            </div>
            <div className="pv-grid">
              <label>
                {p.protocol === 'azure' ? 'Deployment ID' : 'Model ID'}
                <input
                  className="field"
                  value={m.model}
                  spellCheck={false}
                  autoCapitalize="none"
                  placeholder="Enter ID or discover"
                  onChange={(e) => modelId(e.target.value)}
                />
              </label>
              <label>
                Display name
                <input
                  className="field"
                  value={m.alias || ''}
                  placeholder="Same as model ID"
                  onChange={(e) => setM({ ...m, alias: e.target.value })}
                />
              </label>
            </div>
          </fieldset>
          {feedback('discover')}
          {!!found.length && (
            <fieldset className="pv-card" disabled={blocked}>
              {found.length > 6 && (
                <input
                  className="field"
                  aria-label="Filter models"
                  placeholder="Filter models…"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              )}
              <div className="pv-results">
                {found
                  .filter((id) => id.toLowerCase().includes(filter.toLowerCase()))
                  .map((id) => (
                    <button
                      type="button"
                      key={id}
                      onClick={() => {
                        modelId(id)
                        setFound([])
                      }}
                    >
                      {id}
                    </button>
                  ))}
                {!found.some((id) => id.toLowerCase().includes(filter.toLowerCase())) && <small>No matching models</small>}
              </div>
            </fieldset>
          )}
          {(!isNew || m.model.trim()) && (
            <>
              <fieldset disabled={blocked} className="pv-stack">
                <div className="pv-grid">
                  <label>
                    Reasoning effort
                    <select
                      className="field"
                      value={m.effort || ''}
                      onChange={(e) => setM({ ...m, effort: e.target.value || undefined })}
                    >
                      <option value="">Provider default</option>
                      {efforts.map((level) => (
                        <option key={level} value={level} disabled={m.caps?.['effort:' + level] === 'unsupported'}>
                          {level}
                          {m.caps?.['effort:' + level] === 'unsupported' ? ' (unsupported)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {numeric('budget', 0, undefined, 1)}
                </div>
                <div className="pv-choices">
                  {(['stream', 'tools', 'parallel'] as const).map((k) => {
                    const unsupported = m.caps?.[k] === 'unsupported'
                    const disabled = unsupported || (k === 'parallel' && (m.tools === false || m.caps?.tools === 'unsupported'))
                    return (
                      <label key={k}>
                        {labels[k]}
                        <select
                          className="field"
                          disabled={disabled}
                          value={disabled ? 'false' : String(m[k] ?? (k === 'parallel' ? '' : true))}
                          onChange={(e) => setM({ ...m, [k]: e.target.value === '' ? undefined : e.target.value === 'true' })}
                        >
                          {k === 'parallel' && <option value="">Default</option>}
                          <option value="true">On</option>
                          <option value="false">{unsupported ? 'Unsupported' : 'Off'}</option>
                        </select>
                      </label>
                    )
                  })}
                </div>
                <details>
                  <summary>
                    <ChevronDown />
                    Generation &amp; pricing
                  </summary>
                  <div className="pv-stack">
                    <div className="pv-grid">
                      {numeric('context', 1, undefined, 1)}
                      {numeric('maxTokens', 1, undefined, 1)}
                      {numeric('temperature')}
                      {numeric('topP', 0, 1)}
                      {numeric('topK', 0, undefined, 1)}
                      {numeric('frequency', -2, 2)}
                      {numeric('presence', -2, 2)}
                    </div>
                    <label>
                      Stop sequences (JSON)
                      <textarea
                        className="field"
                        rows={2}
                        spellCheck={false}
                        placeholder={'["END"]'}
                        value={stop}
                        onChange={(e) => setStop(e.target.value)}
                      />
                    </label>
                    <strong>USD per million tokens</strong>
                    <div className="pv-grid">
                      {numeric('inputPrice')}
                      {numeric('outputPrice')}
                    </div>
                    {requestOptions(options, setOptions)}
                  </div>
                </details>
                <div className="pv-bar">
                  <strong>Capabilities</strong>
                  <button className="btn" type="button" disabled={!m.model.trim()} onClick={() => setConfirmScan(true)}>
                    <ScanLine />
                    {hasCaps ? 'Rescan' : 'Scan model'}
                  </button>
                </div>
                {confirmScan && (
                  <div className="pv-confirm">
                    <span>
                      This sends multiple test prompts to {p.name || origin(p.url) || 'the provider'} and may incur charges. New
                      results replace manual overrides for tested features.
                    </span>
                    <div className="row">
                      <button type="button" className="btn" onClick={() => setConfirmScan(false)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => {
                          if (form.current?.reportValidity()) void run('scan')
                        }}
                      >
                        Start scan
                      </button>
                    </div>
                  </div>
                )}
              </fieldset>
              {feedback('scan')}
              <details open={showCaps} onToggle={(e) => setShowCaps(e.currentTarget.open)}>
                <summary>
                  <ChevronDown />
                  {hasCaps ? 'Results & manual overrides' : 'Set capabilities manually'}
                </summary>
                <fieldset disabled={blocked} className="pv-stack">
                  <small>Unsupported settings are skipped. Unknown means untested or inconclusive.</small>
                  <div className="pv-grid">
                    {features.map((k) => (
                      <label key={k}>
                        {labels[k]}
                        <select
                          className="field"
                          value={m.caps?.[k] || 'unknown'}
                          onChange={(e) => setM({ ...m, caps: { ...m.caps, [k]: e.target.value } })}
                        >
                          <option value="unknown">Unknown</option>
                          <option value="supported">Supported</option>
                          <option value="unsupported">Unsupported</option>
                        </select>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </details>
            </>
          )}
        </>
      )}
      {feedback('save')}
      <div className="pv-actions">
        <button type="button" className="btn" onClick={back} disabled={busy === 'save'}>
          Cancel
        </button>
        <button type="submit" className={hasModel && m.model.trim() ? 'btn' : 'btn primary'} disabled={blocked}>
          Save
        </button>
        {hasModel && !!m.model.trim() && (
          <button
            type="button"
            className="btn primary"
            disabled={blocked}
            onClick={() => {
              if (form.current?.reportValidity()) void run('save', true)
            }}
          >
            Save &amp; use
          </button>
        )}
      </div>
    </form>
  )
}
