import { RpcClient, type CodexTransport } from './rpc.ts'

/** Something that wants the notifications and server requests for one Codex thread. */
export interface ThreadListener {
  onNotification(method: string, params: Record<string, unknown>): void
  /** `id`: what `serverRequest/resolved` calls it, when it was answered somewhere else */
  onServerRequest(method: string, params: Record<string, unknown>, id: number | string): Promise<unknown>
  /** shared: the connection is gone; an answer can't be given now */
  onGone?(): void
  /** shared: it is back */
  onBack?(): void
}

export interface CodexHostOptions {
  /** it runs as a service of its own: windows in terminals use it too, and it goes on without SparkMan */
  shared?: boolean
  /** shared: how long to wait before connecting again */
  retryMs?: number
}

/**
 * The one `codex app-server` this SparkMan process talks to, shared by every Codex session. A child process, started on
 * first use and again when it dies; or a service (`shared`) that this stays connected to.
 */
export class CodexHost {
  readonly shared: boolean
  private readonly makeTransport: () => CodexTransport
  private readonly retryMs: number
  private client: RpcClient | null = null
  private ready: Promise<RpcClient> | null = null
  private retry: NodeJS.Timeout | null = null
  private closed = false
  private readonly threads = new Map<string, ThreadListener>()
  /** threads this app-server process has loaded (resume needed after a restart) */
  private readonly loaded = new Set<string>()
  /** shared: this thread is in use, and nobody here follows it */
  onThread: ((threadId: string) => void) | null = null
  version = 'unknown'

  constructor(makeTransport: () => CodexTransport, opts: CodexHostOptions = {}) {
    this.makeTransport = makeTransport
    this.shared = opts.shared === true
    this.retryMs = opts.retryMs ?? 2000
  }

  /** The initialized client (starting the app-server if needed). */
  rpc(): Promise<RpcClient> {
    if (this.client && !this.client.closed && this.ready) return this.ready
    const client = new RpcClient(this.makeTransport())
    this.client = client
    this.closed = false
    this.loaded.clear()
    client.onNotification((method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      const threadId = typeof p.threadId === 'string' ? p.threadId : null
      if (!threadId) return
      const listener = this.threads.get(threadId)
      if (listener) listener.onNotification(method, p)
      else if (this.shared && method === 'thread/status/changed' && (p.status as { type?: string } | undefined)?.type === 'active') this.onThread?.(threadId)
    })
    client.onServerRequest(async (method, params, id) => {
      const p = (params ?? {}) as Record<string, unknown>
      const listener = typeof p.threadId === 'string' ? this.threads.get(p.threadId) : undefined
      if (listener) return listener.onServerRequest(method, p, id)
      // an answer from here, also that there is none, would count for the window that can give one
      if (this.shared) return new Promise(() => undefined)
      throw new Error(`No SparkMan session for ${method}`)
    })
    if (this.shared) client.onClose(() => this.reconnect(client))
    this.ready = (async () => {
      // the settings of a thread are only told to those who ask for what is still experimental
      const capabilities = this.shared ? { experimentalApi: true, requestAttestation: false } : null
      const init = await client.request<{ userAgent?: string }>('initialize', { clientInfo: { name: 'sparkman', title: 'SparkMan', version: '0.1.0' }, capabilities })
      // "sparkman/0.160.1 (...)" → the Codex version
      this.version = /\/([\d.]+)/.exec(init.userAgent ?? '')?.[1] ?? 'unknown'
      client.notify('initialized')
      if (this.shared) void this.catchUp(client).catch(() => undefined)
      return client
    })()
    this.ready.catch(() => {
      if (this.client === client) this.ready = null
    })
    return this.ready
  }

  /** Connected (again): those who follow a thread go on, and the ones in use that nobody follows are told about. */
  private async catchUp(client: RpcClient): Promise<void> {
    for (const listener of [...this.threads.values()]) listener.onBack?.()
    const { data } = await client.request<{ data: string[] }>('thread/loaded/list', {})
    for (const id of data) if (!this.threads.has(id)) this.onThread?.(id)
  }

  private reconnect(lost: RpcClient): void {
    if (this.closed || this.client !== lost || this.retry) return
    this.loaded.clear()
    for (const listener of [...this.threads.values()]) listener.onGone?.()
    this.retry = setTimeout(() => {
      this.retry = null
      // when it fails, its own end brings us back here
      if (!this.closed && this.client === lost) this.rpc().catch(() => undefined)
    }, this.retryMs)
    this.retry.unref()
  }

  /** Typed request on the shared connection. */
  async request<T>(method: string, params: unknown = {}): Promise<T> {
    return (await this.rpc()).request<T>(method, params)
  }

  attach(threadId: string, listener: ThreadListener): void {
    this.threads.set(threadId, listener)
    this.loaded.add(threadId)
  }

  detach(threadId: string): void {
    this.threads.delete(threadId)
    this.loaded.delete(threadId)
  }

  isLoaded(threadId: string): boolean {
    return this.loaded.has(threadId) && !!this.client && !this.client.closed
  }

  close(): void {
    this.closed = true
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    this.client?.close()
    this.client = null
    this.ready = null
  }
}
