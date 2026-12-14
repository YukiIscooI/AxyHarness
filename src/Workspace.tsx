import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror'
import { javascript } from '@codemirror/lang-javascript'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { formatPatch, structuredPatch } from 'diff'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import {
  ArrowLeft, ArrowUp, Check, ChevronRight, CodeXml, Copy, Download, Eye,
  FileCode2, FilePlus2, FileText, Folder, FolderOpen, GitCompareArrows, History,
  Image, LoaderCircle, MessageSquarePlus, RefreshCw, RotateCcw, Save, Search,
  SquareTerminal, Trash2, Upload, X, type LucideIcon,
} from 'lucide-react'
import { invoke, platform } from './native'
import {
  checkpoints, commitFile, listFiles, readFile, snapshot, subscribeFiles,
  type Checkpoint, type Project,
} from './files'
import './workspace.css'

type Artifact = { name: string; code: string; language: string }
type Props = {
  project: Project
  view: 'files' | 'history' | 'preview' | 'terminal'
  artifact?: Artifact
  onAsk: (text: string) => void
  onClose: () => void
}
type Panel = Pick<Props, 'project' | 'onAsk'>
const titles = { files: 'Files', history: 'Checkpoints', preview: 'Artifact', terminal: 'Terminal' }
const icons = { files: FolderOpen, history: History, preview: CodeXml, terminal: SquareTerminal }
const baseName = (path: string) => path.split('/').pop() || 'untitled.txt'
const extension = (path: string) => path.split('.').pop()!.toLowerCase()
const isMarkup = (lang: string) => ['html', 'htm', 'svg', 'markdown', 'md', 'css'].includes(lang)
const exportText = (path: string, content: string) => invoke('saveAs', { name: baseName(path), content })
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const actionName = (before: string | null, after: string | null) => before === null ? 'Created' : after === null ? 'Deleted' : 'Edited'

export default function Workspace(props: Props) {
  const { project, view, artifact, onClose } = props
  const Icon = icons[view]
  return <section className="workspace" aria-label={titles[view]} key={JSON.stringify([project.root, view])}>
    <div className="ws-head">
      <Icon /><strong>{titles[view]}</strong><span className="ws-divider" />
      <span className="ws-truncate ws-grow" title={project.name}>{project.name}</span>
      <IconButton icon={X} title="Close workspace" onClick={onClose} />
    </div>
    {view === 'files' ? <Files {...props} /> : view === 'history' ? <Timeline {...props} /> :
      view === 'terminal' ? <Terminal project={project} /> : artifact ?
        <ArtifactPanel {...props} artifact={artifact} key={JSON.stringify([artifact.name, artifact.language, artifact.code])} /> :
        <Empty icon={CodeXml} title="No artifact selected">Open a code block from the conversation to preview or save it.</Empty>}
  </section>
}

function IconButton({ icon: Icon, title, onClick, disabled }: { icon: LucideIcon; title: string; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="ws-icon" aria-label={title} title={title} disabled={disabled} onClick={onClick}><Icon /></button>
}
function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return <div className="ws-empty"><div><Icon /></div><strong>{title}</strong><span>{children}</span></div>
}
function Filter({ value, set, placeholder }: { value: string; set: (value: string) => void; placeholder: string }) {
  return <label className="ws-filter ws-grow"><Search /><input aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => set(e.target.value)} />
    {value && <IconButton title="Clear search" icon={X} onClick={() => set('')} />}</label>
}
function useTask() {
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  useEffect(() => {
    if (!status) return
    const timeout = setTimeout(() => setStatus(''), 2800)
    return () => clearTimeout(timeout)
  }, [status])
  async function run(fn: () => Promise<unknown>, success = '') {
    if (running.current) return
    running.current = true
    setBusy(true); setError(''); setStatus('')
    try { await fn(); if (success) setStatus(success) } catch (e) { setError(message(e)) }
    finally { setBusy(false); running.current = false }
  }
  const notice = error ? <div role="alert" className="ws-error"><span className="ws-grow">{error}</span><IconButton icon={X} title="Dismiss error" onClick={() => setError('')} /></div> :
    status ? <div role="status" className="ws-notice"><Check />{status}</div> : null
  return { run, busy, notice, setError, setStatus }
}
function useCollection<T>(root: string, load: (root: string) => Promise<T[]>) {
  const [items, setItems] = useState<T[]>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(n => n + 1)
  useEffect(() => subscribeFiles(changed => { if (changed === root) refresh() }), [root])
  useEffect(() => {
    let current = true
    setError('')
    load(root).then(result => { if (current) setItems(result) }, e => { if (current) setError(message(e)) })
    return () => { current = false }
  }, [root, revision, load])
  return { items, refresh, error }
}

function language(lang: string): Extension[] {
  switch (lang) {
    case 'js': case 'jsx': case 'mjs': case 'cjs': case 'javascript': return [javascript({ jsx: true })]
    case 'ts': case 'tsx': case 'typescript': return [javascript({ typescript: true, jsx: lang === 'tsx' })]
    case 'html': case 'htm': case 'svg': return [html()]
    case 'css': return [css()]
    case 'json': return [json()]
    case 'py': case 'python': return [python()]
    case 'markdown': case 'md': return [markdown()]
    default: return []
  }
}
function Editor({ lang, text, onChange, save, locked }: { lang: string; text: string; onChange: (value: string) => void; save: () => void; locked: boolean }) {
  const extensions = useMemo(() => [EditorView.lineWrapping, ...language(lang)], [lang])
  return <div className="ws-editor" onKeyDownCapture={e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); if (!locked) save() }
  }}>
    <CodeMirror height="100%" theme={document.querySelector('.app.light') ? 'light' : 'dark'} aria-label="Source editor" value={text.replace(/\r\n/g, '\n')} extensions={extensions}
      editable={!locked} readOnly={locked} onChange={onChange} basicSetup={{ foldGutter: false, highlightActiveLineGutter: false }} />
  </div>
}

// All markup is parsed in an inert template. Only sanitized, non-navigable
// output is sent to an opaque-origin iframe. No scripts or bridge messages.
function offlineDocument(lang: string, code: string) {
  const template = document.createElement('template')
  if (lang === 'css') {
    const style = document.createElement('style')
    style.textContent = code.replace(/<\/style/gi, '<\\/style')
    template.innerHTML = '<main class="container"><article class="card"><h1>Heading</h1><p>Sample paragraph with <a>link text</a>.</p><button class="btn">Button</button></article></main>'
    template.content.prepend(style)
  } else {
    template.innerHTML = lang === 'markdown' || lang === 'md' ? marked.parse(code, { async: false }) : code
  }
  const fragment = DOMPurify.sanitize(template.content, {
    RETURN_DOM_FRAGMENT: true, USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: ['script','base','meta','link','iframe','frame','object','embed','portal','template','foreignObject','animate','set','animateMotion','animateTransform','form','audio','video','source','track'],
    FORBID_ATTR: ['href','xlink:href','src','srcset','action','formaction','target','ping','poster','background','srcdoc','download','autofocus','is'],
  })
  if (!fragment) throw Error('Unable to sanitize preview')
  template.content.replaceChildren(fragment)
  const policy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'"
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px/1.55 system-ui,sans-serif;padding:12px;color:#222;overflow-wrap:anywhere}svg{max-width:100%;height:auto}pre{white-space:pre-wrap;padding:12px;background:#f2f3f6;border-radius:6px}table{border-collapse:collapse}td,th{padding:6px;border:1px solid #ccc}blockquote{border-left:3px solid #ddd;margin:0;padding-left:14px}</style></head><body>${template.innerHTML}</body></html>`
}
function Preview({ lang, code }: { lang: string; code: string }) {
  const doc = useMemo(() => {
    try { return offlineDocument(lang, code) } catch { return null }
  }, [lang, code])
  return doc ? <><iframe className="ws-preview" title="Offline preview" sandbox="" referrerPolicy="no-referrer" srcDoc={doc} />
    <div className="ws-foot">{lang === 'css' ? 'Sample elements' : 'Static preview'} · Scripts and network disabled</div></> :
    <Empty icon={Eye} title="Preview unavailable">Switch to source to inspect the file.</Empty>
}

function Diff({ path, before, after }: { path: string; before: string | null; after: string | null }) {
  const { notice, run } = useTask()
  const patch = useMemo(() => structuredPatch(before === null ? '/dev/null' : 'a/' + path, after === null ? '/dev/null' : 'b/' + path,
    before ?? '', after ?? '', undefined, undefined, { context: 3, timeout: 250 }), [path, before, after])
  if (!patch || patch.hunks.reduce((n, h) => n + h.lines.length, 0) > 5000) return <Empty icon={GitCompareArrows} title="Diff is too large">Open the source to inspect the full file.</Empty>
  if (!patch.hunks.length) return <Empty icon={GitCompareArrows} title={before === after ? 'No changes' : before === null ? 'Empty file created' : 'Empty file removed'} />
  let added = 0, removed = 0
  patch.hunks.forEach(h => h.lines.forEach(line => { if (line[0] === '+') added++; if (line[0] === '-') removed++ }))
  return <>
    <div className="ws-strip"><span className="ws-added">+{added}</span><span className="ws-removed">−{removed}</span><span className="ws-grow" />
      <button onClick={() => run(() => exportText(path + '.patch', formatPatch(patch)))}><Download />Patch</button></div>
    {notice}
    <div className="ws-diff ws-scroll">{patch.hunks.map((h, i) => {
      let left = h.oldStart, right = h.newStart
      return <Fragment key={i}><div className="ws-hunk">@@ −{left},{h.oldLines} +{right},{h.newLines} @@</div>
        {h.lines.map((line, j) => {
          const sign = line[0]
          if (sign === '\\') return <div className="ws-hunk" key={j}>{line}</div>
          return <div key={j} className={'ws-line ' + (sign === '+' ? 'ws-add' : sign === '-' ? 'ws-remove' : '')}>
            <span>{sign !== '+' && left++}</span><span>{sign !== '-' && right++}</span><code>{line}</code></div>
        })}</Fragment>
    })}</div>
  </>
}

type Tree = { folders: Map<string, Tree>; paths: string[] }
function tree(paths: string[]) {
  const root: Tree = { folders: new Map(), paths: [] }
  for (const path of paths) {
    let node = root
    for (const name of path.split('/').slice(0, -1)) {
      if (!node.folders.has(name)) node.folders.set(name, { folders: new Map(), paths: [] })
      node = node.folders.get(name)!
    }
    node.paths.push(path)
  }
  return root
}
function FileTree({ node, open, root, disabled }: { node: Tree; root: string; open: (path: string) => void; disabled: boolean }) {
  return <>{[...node.folders].map(([name, folder]) => <details key={name} open>
    <summary><ChevronRight /><Folder />{name}</summary><div className="ws-branch"><FileTree node={folder} root={root} open={open} disabled={disabled} /></div>
  </details>)}{node.paths.map(path => {
    const Icon = extension(path) === 'svg' ? Image : /\.(md|txt)$/i.test(path) ? FileText : FileCode2
    return <button className="ws-file" key={path} title={path} onClick={() => open(path)} disabled={disabled}>
      <Icon /><span className="ws-truncate">{baseName(path)}</span>{drafts.get(root)?.has(path) && <span className="ws-dot" title="Unsaved changes" />}
    </button>
  })}</>
}

// Retain unsaved buffers in memory when another view takes the pane.
type Buffer = { path: string; before: string | null; text: string }
const drafts = new Map<string, Map<string, Buffer>>()
function Files({ project: { root }, onAsk }: Panel) {
  const { items, refresh, error } = useCollection(root, listFiles)
  const { run, busy, notice, setError } = useTask()
  const [filter, setFilter] = useState('')
  const [create, setCreate] = useState<{ path: string; text: string }>()
  const [file, setFile] = useState<Buffer>()
  const [tabs, setTabs] = useState<string[]>([])
  const pending = drafts.get(root) ?? new Map<string, Buffer>()
  function closeTab(path: string) {
    const remaining = tabs.filter(t => t !== path)
    setTabs(remaining)
    if (file?.path === path) {
      const next = remaining.at(-1)
      show()
      if (next) open(next)
    }
  }
  const tabbar = tabs.length > 0 && <div className="ws-strip" role="tablist" style={{ overflowX: 'auto', flexWrap: 'nowrap' }}>
    {tabs.map(t => <div key={t} className="row" style={{ flex: 'none', gap: 0 }}>
      <button role="tab" aria-selected={t === file?.path} aria-pressed={t === file?.path} title={t} disabled={busy} onClick={() => open(t)}>{pending.has(t) && <span className="ws-dot"/>}{baseName(t)}</button>
      <IconButton title={'Close tab ' + t} icon={X} disabled={busy} onClick={() => closeTab(t)} />
    </div>)}
  </div>
  const [mode, setMode] = useState<'source' | 'diff' | 'preview'>('source')
  const [confirm, setConfirm] = useState<'delete' | 'discard'>()
  const picker = useRef<HTMLInputElement>(null)
  const paths = [...new Set([...(items ?? []), ...pending.keys()])].filter(p => p.toLowerCase().includes(filter.trim().toLowerCase()))
  function show(buffer?: Buffer) {
    if (buffer) setTabs(prev => prev.includes(buffer.path) ? prev : [...prev, buffer.path])
    setConfirm(undefined); setMode('source'); setFile(buffer); setCreate(undefined); setError('')
  }
  function edit(buffer: Buffer) {
    if (buffer.text === buffer.before) pending.delete(buffer.path)
    else pending.set(buffer.path, buffer)
    drafts.set(root, pending); setFile(buffer)
  }
  function open(path: string) {
    void run(async () => {
      const draft = pending.get(path)
      if (draft) return show(draft)
      const text = await readFile(root, path)
      show({ path, text, before: text })
    })
  }
  function startNew() {
    if (!create) return
    const path = create.path.trim()
    void run(async () => {
      if (pending.has(path) || await snapshot(root, path) !== null) throw Error('A file or draft already exists at this path.')
      const buffer = { path, before: null, text: create.text }
      show(buffer); edit(buffer)
    })
  }
  if (!file) return <>
    {tabbar}
    <div className="ws-bar"><Filter value={filter} set={setFilter} placeholder="Find a file" />
      <IconButton title="New file" icon={FilePlus2} disabled={busy} onClick={() => setCreate({ path: '', text: '' })} />
      <IconButton title="Import text file" icon={Upload} disabled={busy} onClick={() => picker.current?.click()} />
      <input type="file" hidden ref={picker} onChange={e => {
        const source = e.target.files?.[0]; e.target.value = ''
        if (source) void run(async () => {
          if (source.size > 2 * 1024 * 1024) throw Error('Choose a text file under 2 MB.')
          const text = new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer())
          if (text.includes('\0')) throw Error('Choose a UTF-8 text file.')
          setCreate({ path: source.name, text })
        })
      }} />
      <IconButton title="Refresh files" icon={RefreshCw} disabled={busy} onClick={refresh} />
    </div>
    {create && <form className="ws-bar" onSubmit={e => { e.preventDefault(); startNew() }}>
      <input className="ws-input ws-grow" autoFocus aria-label="New file path" placeholder="src/example.ts" value={create.path} onChange={e => setCreate({ ...create, path: e.target.value })} />
      <button className="ws-primary" disabled={busy || !create.path.trim()}>Continue</button>
      <IconButton title="Cancel" icon={X} onClick={() => setCreate(undefined)} />
    </form>}
    {notice}
    {error ? <Empty icon={Folder} title="Cannot list files">{error}</Empty> : !items ? <Empty icon={LoaderCircle} title="Loading files" /> :
      paths.length ? <div className="ws-tree ws-scroll"><FileTree node={tree(paths)} root={root} open={open} disabled={busy} /></div> :
        <Empty icon={FolderOpen} title={filter ? 'No matching files' : 'No files yet'}>{filter ? 'Try a different path.' : 'Create a text file or import one from your device.'}</Empty>}
    <div className="ws-foot"><span>{paths.length} {paths.length === 1 ? 'file' : 'files'}</span><span className="ws-grow" />{pending.size > 0 && `${pending.size} unsaved · `}{root.startsWith('local:') ? 'Local storage' : 'Device folder'}</div>
  </>

  const { path, before, text } = file
  const dirty = text !== before
  const lang = extension(path)
  function save() {
    if (!dirty) return
    void run(async () => {
      await commitFile(root, path, text, 'Editor', before)
      pending.delete(path); show({ path, before: text, text })
    }, 'Saved')
  }
  function apply() {
    void run(async () => {
      if (confirm === 'delete') await commitFile(root, path, null, 'Editor', before)
      pending.delete(path); setTabs(prev => prev.filter(t => t !== path)); show(); refresh()
    })
  }
  return <>
    {tabbar}
    <div className="ws-bar"><IconButton title="Back to files" icon={ArrowLeft} disabled={busy} onClick={() => show()} />
      <span className="ws-path ws-grow ws-truncate" title={path}>{path}</span>{dirty && <span className="ws-dot" title="Unsaved changes" />}
      <button className="ws-primary" disabled={busy || !dirty} onClick={save}><Save />Save</button>
    </div>
    <div className="ws-strip">
      <button aria-pressed={mode === 'source'} onClick={() => setMode('source')}><CodeXml />Code</button>
      <button aria-pressed={mode === 'diff'} onClick={() => setMode('diff')}><GitCompareArrows />Diff</button>
      {isMarkup(lang) && <IconButton icon={mode === 'preview' ? CodeXml : Eye} title={mode === 'preview' ? 'Edit source' : 'Preview'} onClick={() => setMode(mode === 'preview' ? 'source' : 'preview')} />}
      <span className="ws-grow" />
      {before !== null && <IconButton icon={MessageSquarePlus} title="Ask about saved file" onClick={() => onAsk(`Review the saved project file ${path}. `)} />}
      <IconButton title="Export text" icon={Download} onClick={() => run(() => exportText(path, text))} />
      {dirty && <IconButton title="Discard draft" icon={RotateCcw} disabled={busy} onClick={() => setConfirm('discard')} />}
      {before !== null && <IconButton title="Delete file" icon={Trash2} disabled={busy} onClick={() => setConfirm('delete')} />}
    </div>
    {notice}
    {confirm && <div className="ws-warning"><span className="ws-grow">{confirm === 'delete' ? 'Delete file and any draft?' : 'Discard unsaved changes?'}</span>
      <button disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</button><button className="ws-danger" disabled={busy} onClick={apply}>{confirm === 'delete' ? 'Delete' : 'Discard'}</button></div>}
    {mode === 'diff' ? <Diff path={path} before={before} after={text} /> : mode === 'preview' ? <Preview code={text} lang={lang} /> :
      <Editor lang={lang} text={text} save={save} locked={busy} onChange={value => edit({ ...file, text: before?.includes('\r\n') ? value.replace(/\r?\n/g, '\r\n') : value })} />}
    <div className="ws-foot"><span>{dirty ? 'Unsaved draft' : 'Saved version'}</span><span className="ws-grow" />{text.split('\n').length} lines · {new Blob([text]).size.toLocaleString()} B</div>
  </>
}

function Timeline({ project: { root }, onAsk }: Panel) {
  const { items, refresh, error } = useCollection(root, checkpoints)
  const [filter, setFilter] = useState('')
  const [point, select] = useState<Checkpoint>()
  const [restore, setRestore] = useState<{ current: string | null; target: string | null }>()
  const { run, notice, busy, setError } = useTask()
  const matches = items?.filter(p => `${p.path} ${p.label}`.toLowerCase().includes(filter.trim().toLowerCase())) ?? []
  if (!point) return <>
    <div className="ws-bar"><Filter value={filter} set={setFilter} placeholder="Find a file or checkpoint" /><IconButton title="Refresh history" icon={RefreshCw} onClick={refresh} /></div>
    {notice}
    {error ? <Empty icon={History} title="Cannot load history">{error}</Empty> : !items ? <Empty icon={LoaderCircle} title="Loading history" /> :
      !matches.length ? <Empty icon={History} title={filter ? 'No matches' : 'No checkpoints yet'}>{filter ? 'Try another name.' : 'Edits made by you or Axy are saved here before files change.'}</Empty> :
        <div className="ws-scroll ws-history">{matches.map(p => <button key={p.id} className="ws-record" onClick={() => select(p)}>
          <span className="ws-record-top"><span className="ws-path ws-truncate" title={p.path}>{p.path}</span><span className={p.before === null ? 'ws-added' : p.after === null ? 'ws-removed' : ''}>{actionName(p.before, p.after)}</span></span>
          <span><span className="ws-truncate" title={p.label}>{p.label}</span><time title={new Date(p.time).toLocaleString()}>{new Date(p.time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</time></span>
        </button>)}</div>}
    <div className="ws-foot">Up to 100 recent changes · Stored on this device</div>
  </>
  const { path, before, after } = point
  function review(target: string | null) {
    void run(async () => {
      if (drafts.get(root)?.has(path)) throw Error('Save or discard the unsaved draft first.')
      const current = await snapshot(root, path)
      if (current === target) throw Error('The file already matches this version.')
      setRestore({ current, target })
    })
  }
  return <>
    <div className="ws-bar"><IconButton title="Back" icon={ArrowLeft} disabled={busy} onClick={() => { setError(''); if (restore) setRestore(undefined); else select(undefined) }} />
      <span className="ws-path ws-grow ws-truncate" title={path}>{path}</span>
      <IconButton title="Ask about file" icon={MessageSquarePlus} onClick={() => onAsk(`Review changes to ${path}. `)} /></div>
    {notice}
    {restore ? <>
      <div className="ws-warning"><span className="ws-grow">{restore.target === null ? 'Delete current file?' : 'Restore this version?'}</span>
        <button disabled={busy} onClick={() => setRestore(undefined)}>Cancel</button>
        <button className={restore.target === null ? 'ws-danger' : 'ws-primary'} disabled={busy} onClick={() => run(async () => {
          await commitFile(root, path, restore.target, 'Restore checkpoint', restore.current)
          setRestore(undefined); select(undefined)
        }, 'Checkpoint restored')}>Confirm</button></div>
      <Diff path={path} before={restore.current} after={restore.target} />
    </> : <>
      <div className="ws-strip"><span className="ws-truncate ws-grow" title={point.label}>{point.label}</span><time>{new Date(point.time).toLocaleString()}</time></div>
      <Diff path={path} before={before} after={after} />
      <div className="ws-bar ws-end"><button disabled={busy} onClick={() => review(before)}><RotateCcw />Restore before</button><button disabled={busy} onClick={() => review(after)}>Restore after</button></div>
    </>}
  </>
}

function ArtifactPanel({ artifact, project: { root }, onAsk }: Panel & { artifact: Artifact }) {
  const lang = isMarkup(extension(artifact.name)) ? extension(artifact.name) : artifact.language.toLowerCase() || extension(artifact.name)
  const [code, setCode] = useState(artifact.code)
  const [preview, setPreview] = useState(isMarkup(lang))
  const [saving, setSaving] = useState(false)
  const [path, setPath] = useState(artifact.name)
  const [existing, setExisting] = useState<string>()
  const { run, busy, notice, setStatus } = useTask()
  function save() {
    void run(async () => {
      const name = path.trim()
      if (drafts.get(root)?.has(name)) throw Error('Save or discard the draft in Files first.')
      const before = existing ?? await snapshot(root, name)
      if (before !== null && existing === undefined && before !== code) { setExisting(before); return }
      await commitFile(root, name, code, 'Save artifact', before)
      setExisting(undefined); setSaving(false); setStatus('Saved to project')
    })
  }
  return <>
    <div className="ws-bar"><span className="ws-grow ws-truncate ws-path" title={artifact.name}>{artifact.name}</span>
      <IconButton icon={Copy} title="Copy code" onClick={() => run(() => navigator.clipboard.writeText(code), 'Copied')} />
      <IconButton icon={Download} title="Export artifact" onClick={() => run(() => exportText(artifact.name, code))} />
      <button className="ws-primary" disabled={busy} onClick={() => setSaving(true)}><Save />Save as</button>
    </div>
    {saving && <form className="ws-bar" onSubmit={e => { e.preventDefault(); save() }}>
      <input autoFocus className="ws-input ws-grow" aria-label="Project file path" placeholder="Project file path" value={path} disabled={busy} onChange={e => { setPath(e.target.value); setExisting(undefined) }} />
      <button className={existing === undefined ? 'ws-primary' : 'ws-danger'} disabled={busy || !path.trim()}>{existing === undefined ? 'Save' : 'Replace'}</button>
      <IconButton title="Cancel" icon={X} disabled={busy} onClick={() => { setSaving(false); setExisting(undefined) }} />
    </form>}
    {notice}
    {existing !== undefined ? <><div className="ws-warning">File exists. Review changes before replacing.</div><Diff path={path} before={existing} after={code} /></> : <>
      <div className="ws-strip">
        {isMarkup(lang) && <button aria-pressed={preview} onClick={() => setPreview(true)}><Eye />Preview</button>}
        <button aria-pressed={!preview} onClick={() => setPreview(false)}><CodeXml />Source</button>
        <span className="ws-grow" />
        {code !== artifact.code && <IconButton title="Reset to original" icon={RotateCcw} onClick={() => setCode(artifact.code)} />}
        <button onClick={() => onAsk(`Revise the ${artifact.name} artifact: `)}><MessageSquarePlus />Ask</button>
      </div>
      {preview ? <Preview code={code} lang={lang} /> : <Editor lang={lang} text={code} onChange={setCode} locked={busy} save={() => setSaving(true)} />}
    </>}
  </>
}

function Terminal({ project }: { project: Project }) {
  const [entries, setEntries] = useState<{ command: string; output: string }[]>([])
  const [command, setCommand] = useState('')
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const output = useRef<HTMLDivElement>(null)
  useEffect(() => { if (output.current) output.current.scrollTop = output.current.scrollHeight }, [entries, busy])
  if (platform !== 'windows' || project.root.startsWith('local:')) return <Empty icon={SquareTerminal} title="Terminal unavailable">Open a device folder in the Windows app to run commands.</Empty>
  async function submit() {
    if (!command.trim() || busy) return
    setBusy(true); setIndex(0); setCommand('')
    let result: string
    try { result = await invoke<string>('shell', { root: project.root, command }) }
    catch (e) { result = message(e) }
    setEntries(previous => [...previous.slice(-49), { command, output: result }]); setBusy(false)
  }
  return <>
    <div className="ws-strip"><span className="ws-grow ws-truncate ws-path" title={project.root}>{project.root}</span>
      <IconButton title="Clear terminal" icon={Trash2} disabled={busy || !entries.length} onClick={() => { setEntries([]); setIndex(0) }} /></div>
    <div className="ws-terminal ws-scroll" ref={output} role="log">
      {entries.map((entry, i) => <Fragment key={i}><pre className="ws-command">› {entry.command}</pre><pre>{entry.output}</pre></Fragment>)}
      {busy && <span>Running command…</span>}
    </div>
    <form className="ws-bar" onSubmit={e => { e.preventDefault(); void submit() }}>
      <ChevronRight /><input className="ws-grow ws-path" aria-label="Command" autoFocus autoComplete="off" spellCheck={false} value={command} placeholder="Enter a command" onChange={e => { setIndex(0); setCommand(e.target.value) }} onKeyDown={e => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        const next = Math.max(0, Math.min(entries.length, index + (e.key === 'ArrowUp' ? 1 : -1)))
        setIndex(next); setCommand(next ? entries[entries.length - next].command : '')
      }} />
      <button className="ws-primary" disabled={busy || !command.trim()} title="Run command" aria-label="Run command"><ArrowUp /></button>
    </form><div className="ws-foot">Each command starts in the project folder.</div>
  </>
}
