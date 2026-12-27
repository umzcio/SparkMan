import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const MOST = 20

const isFolder = (p: string) => stat(p).then((s) => s.isDirectory(), () => false)

/** The folders a path that is still being typed can go on with: an absolute one, or one from the home folder. */
export async function foldersLike(like: string): Promise<string[]> {
  const typed = like === '~' ? `${os.homedir()}/` : like.replace(/^~(?=\/)/, os.homedir())
  if (!path.isAbsolute(typed)) return []
  const at = typed.lastIndexOf('/') + 1
  const [parent, start] = [path.normalize(typed.slice(0, at)), typed.slice(at).toLowerCase()]
  const all = await readdir(parent, { withFileTypes: true }).catch(() => [])
  const names = all.filter((e) => (e.isDirectory() || e.isSymbolicLink()) && e.name.toLowerCase().startsWith(start) && (start.startsWith('.') || !e.name.startsWith('.')))
  // with its slash it is typed to the end: the folder itself comes first
  const found = start === '' && parent !== '/' && (await isFolder(parent)) ? [path.join(parent, '.').replace(/\/$/, '')] : []
  for (const { name, isDirectory } of names.sort((a, b) => a.name.localeCompare(b.name)).map((e) => ({ name: e.name, isDirectory: e.isDirectory() }))) {
    if (found.length === MOST) break
    const folder = path.join(parent, name)
    if (isDirectory || (await isFolder(folder))) found.push(folder)
  }
  return found
}

/** Those of them that are still there. */
export async function stillThere(folders: string[]): Promise<string[]> {
  const there = await Promise.all(folders.map(isFolder))
  return folders.filter((_, i) => there[i])
}
