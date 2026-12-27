import type { TerminalSession } from '../../src/host-sessions/protocol.ts'
import { Elsewhere, type AgentProcess } from '../host-sessions/elsewhere.ts'
import type { Conversation, GrokFeed, GrokRecords } from './records.ts'
import type { GrokSession } from './session.ts'

/** The Grok sessions on this host that nobody started here: in tmux, in other terminals, and those that ended. */
export class GrokElsewhere extends Elsewhere<GrokRecords, GrokSession> {
  protected readonly name = 'Grok'

  protected open(): AgentProcess[] {
    // one without a word in it is nobody's session yet
    return this.records.processes().filter((p) => this.records.of(p.conversation)?.begun)
  }

  protected stateOf(conversation: string): TerminalSession['state'] {
    return this.records.state(conversation)
  }

  protected saidIn(conversation: string): { text: string; at: number } | null {
    return this.records.said(conversation)
  }

  protected kept(): Conversation[] {
    return this.records.all().filter((c) => !c.archived)
  }

  protected feedOf(conversation: string, agent?: string): GrokFeed | null {
    return this.records.feed(agent ?? conversation)
  }
}
