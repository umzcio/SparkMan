/** A session on another machine is `<host>~<its id there>` in the list and in addresses; one on this machine is just its id. */
export const idOn = (host: string | undefined, id: string): string => (host === undefined ? id : `${host}~${id}`)

export function whereIs(id: string): { host?: string; id: string } {
  const at = id.indexOf('~')
  return at > 0 ? { host: id.slice(0, at), id: id.slice(at + 1) } : { id }
}
