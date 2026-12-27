import type { TerminalSession } from '../../src/host-sessions/protocol.ts'
import { Elsewhere, type AgentProcess } from '../host-sessions/elsewhere.ts'
import type { AgyFeed } from './feed.ts'
import { agyProcesses, type AgyRecords, type Conversation } from './records.ts'
import type { AntigravitySession } from './session.ts'

/** The Antigravity sessions on this host that nobody started here: in tmux, in other terminals, and those that ended. */
export class AgyElsewhere extends Elsewhere<AgyRecords, AntigravitySession> {
  protected readonly name = 'Antigravity'

  protected open(): AgentProcess[] {
    return agyProcesses(this.records.home)
  }

  protected stateOf(conversation: string): TerminalSession['state'] {
    return this.records.of(conversation)?.state ?? 'idle'
  }

  protected saidIn(conversation: string): { text: string; at: number } | null {
    const said = this.records.read(conversation, false).events.findLast((e) => e.event.kind === 'assistant_text')
    return said?.event.kind === 'assistant_text' ? { text: said.event.text, at: said.ts } : null
  }

  protected kept(): Conversation[] {
    return [...this.records.all().values()].filter((c) => c.parent === null && c.steps > 0)
  }

  protected feedOf(conversation: string, agent?: string): AgyFeed | null {
    return this.records.feed(agent ?? conversation)
  }
}
