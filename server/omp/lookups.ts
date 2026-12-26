import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { OmpHost } from './session.ts'
import { LOOKUP } from './tools.ts'

type Lookups = NonNullable<ReturnType<NonNullable<OmpHost['lookups']>>>

/** SparkMan's own read-only tools, as tools that omp may call and SparkMan runs: they are the same as those of Claude. */
export async function createLookups(server: McpSdkServerConfigWithInstance): Promise<Lookups> {
  const [here, there] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'sparkman-omp', version: '1.0.0' })
  await Promise.all([server.instance.connect(there), client.connect(here)])
  const about = client.getInstructions()
  const { tools } = await client.listTools()
  return {
    tools: tools.map((t, i) => ({
      name: `${LOOKUP}${t.name}`,
      label: `SparkMan: ${t.name}`,
      // omp has no place for what is said about all of them together
      description: `${t.description ?? ''}${i === 0 && about ? `\n\n${about}` : ''}`,
      parameters: t.inputSchema as Record<string, unknown>,
    })),
    call: async (name, args) => {
      const r = await client.callTool({ name: name.slice(LOOKUP.length), arguments: args })
      const content = Array.isArray(r.content) ? (r.content as { type: string; text?: string }[]) : []
      return { text: content.flatMap((b) => b.text ?? []).join('\n'), isError: r.isError === true }
    },
  }
}
