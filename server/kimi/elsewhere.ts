import type { TerminalSession } from '../../src/host-sessions/protocol.ts'
import { Elsewhere, type AgentProcess } from '../host-sessions/elsewhere.ts'
import { kimiPids, type Conversation, type KimiFeed, type KimiRecords } from './records.ts'
import type { KimiSession } from './session.ts'

/** The Kimi sessions on this host that nobody started here: in tmux, in other terminals, and those that ended. */
export class KimiElsewhere extends Elsewhere<KimiRecords, KimiSession> {
  protected readonly name = 'Kimi'
  protected override readonly keepsPlace = true

  protected open(): AgentProcess[] {
    // one without a word in it is nobody's session yet
    return this.records.openIn(new Set(kimiPids())).filter((p) => this.records.of(p.conversation)?.begun)
  }

  protected stateOf(conversation: string): TerminalSession['state'] {
    return this.records.summary(conversation).state
  }

  protected saidIn(conversation: string): { text: string; at: number } | null {
    return this.records.summary(conversation).said
  }

  protected kept(): Conversation[] {
    return this.records.all().filter((c) => c.begun && !c.archived)
  }

  protected feedOf(conversation: string, agent?: string): KimiFeed | null {
    return this.records.feed(conversation, agent)
  }
}
