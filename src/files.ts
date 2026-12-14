import { createStore, get, keys, promisifyRequest, set, update } from 'idb-keyval'
import { invoke } from './native'

export type Project = { root: string; name: string }
export type Checkpoint = {
  id: string
  time: number
  label: string
  path: string
  before: string | null
  after: string | null
}

// Keep workspace content separate from preferences, conversations and provider state.
const store = createStore('axy-workspace-v1', 'workspace')
const local = (root: string) => root.startsWith('local:')
const fileKey = (root: string, path: string) => ['file', root, path]
const historyKey = (root: string) => ['history', root]
const queues = new Map<string, Promise<void>>()
const listeners = new Set<(root: string, path: string) => void>()

export function subscribeFiles(listener: (root: string, path: string) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// Paths cross both a Windows and an Android document-provider boundary. Don't
// normalize unsafe input into a *different* target. Native code checks containment.
const privateName = /^(?:\.git|\.hg|\.svn|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.harness|\.npmrc|\.pypirc|\.?netrc|\.git-credentials|\.env(?:[.-].*)?|\.envrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|(?:\.?credentials?|\.?secrets?|service[-_]?account|client[-_]?secret|private[-_]?key)(?:[._-].*)?|google-services\.json|local\.properties|.+\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|env))$/i
const reserved = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i
function safePath(path: string) {
  if (typeof path !== 'string' || path.length > 4096 || /[\\:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|%(?:00|25|2e|2f|5c)/i.test(path)) return false
  return path.split('/').every(part => part.length > 0 && part.length <= 255 &&
    !/[. ]$/.test(part) && !reserved.test(part) && !privateName.test(part) && !/~\d+(?:\.|$)/.test(part))
}
function checkPath(path: string) {
  if (!safePath(path)) throw Error('Use a relative file path. Private files, reserved names and unsafe paths are blocked.')
}
function checkText(content: string) {
  if (typeof content !== 'string' || content.includes('\0')) throw Error('Only text files are supported.')
  if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-|ant-)?[\w-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[\w]{30,}|AKIA[A-Z0-9]{16}|AIza[\w-]{35})\b/.test(content)) {
    throw Error('This file appears to contain credentials and cannot be opened or checkpointed.')
  }
}

export async function listFiles(root: string): Promise<string[]> {
  const paths = local(root)
    ? (await keys<string[]>(store)).filter(k => k[0] === 'file' && k[1] === root).map(k => k[2])
    : await invoke<string[]>('files', { root })
  return [...new Set(paths.filter(safePath))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

export async function readFile(root: string, path: string): Promise<string> {
  checkPath(path)
  const content = local(root)
    ? await get<string>(fileKey(root, path), store)
    : await invoke<string>('read', { root, path })
  if (content == null) throw Error('File not found.')
  checkText(content)
  return content
}

export async function checkpoints(root: string): Promise<Checkpoint[]> {
  return (await get<Checkpoint[]>(historyKey(root), store)) ?? []
}

// Never infer nonexistence from a truncated listing or a permission error.
export async function snapshot(root: string, path: string): Promise<string | null> {
  checkPath(path)
  if (local(root)) {
    const value = await get<string>(fileKey(root, path), store)
    if (value === undefined) return null
    checkText(value)
    return value
  }
  try {
    return await readFile(root, path)
  } catch (error) {
    if (error instanceof Error && /^File not found\.?$/i.test(error.message)) return null
    throw error
  }
}

// Serialize editor and agent mutations through the same pre-write check. A
// caller that reviewed a diff can require that its baseline is still current.
export async function commitFile(root: string, path: string, after: string | null, label: string, expected?: string | null): Promise<void> {
  checkPath(path)
  if (after !== null) checkText(after)
  const work = (queues.get(root) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const before = await snapshot(root, path)
    if (expected !== undefined && before !== expected) throw Error('File changed elsewhere. Reload or save to another path first.')
    if (before === after) {
      if (after === null) throw Error('File not found.')
      return
    }
    if (local(root) && before === null) {
      const paths = await listFiles(root)
      if (paths.some(p => p.startsWith(path + '/') || path.startsWith(p + '/'))) throw Error('A file and a folder cannot share a path.')
    }
    const point: Checkpoint = { id: crypto.randomUUID(), time: Date.now(), path, label, before, after }
    const history = historyKey(root)
    const previous = await checkpoints(root)
    // Bound retained text as well as entry count; always keep the newest change.
    let size = 0
    const next = [point, ...previous].slice(0, 100)
    for (let i = 0; i < next.length; i++) {
      size += (next[i].before?.length ?? 0) + (next[i].after?.length ?? 0)
      if (i && size > 6 * 1024 * 1024) { next.length = i; break }
    }
    if (local(root)) {
      // Commit local content and its pre-image in the same IDB transaction.
      await store('readwrite', objectStore => {
        const key = fileKey(root, path)
        objectStore.put(next, history)
        if (after === null) objectStore.delete(key)
        else objectStore.put(after, key)
        return promisifyRequest(objectStore.transaction)
      })
    } else {
      // Fail closed on quota/storage errors, before touching native files.
      await set(history, next, store)
      try {
        const ok = after === null ? await invoke<boolean>('delete', { root, path })
          : await invoke<boolean>('write', { root, path, content: after })
        if (!ok) throw Error('The device could not apply this change.')
      } catch (error) {
        // Keep the recovery point if a failed native write left partial data.
        if (await snapshot(root, path).then(value => value === before, () => false)) {
          await update<Checkpoint[]>(history, current => current?.[0]?.id === point.id ? previous : current ?? [], store)
        }
        throw error
      }
    }
    listeners.forEach(listener => listener(root, path))
  })
  queues.set(root, work)
  try { await work } finally { if (queues.get(root) === work) queues.delete(root) }
}

export async function writeFile(root: string, path: string, content: string, label = 'Write file'): Promise<void> {
  if (typeof content !== 'string') throw Error('Expected text content.')
  await commitFile(root, path, content, label)
}
export async function deleteFile(root: string, path: string, label = 'Delete file'): Promise<void> {
  await commitFile(root, path, null, label)
}
