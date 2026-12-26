// @vitest-environment node
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { createLookups } from './lookups.ts'

it('offers SparkMan’s own tools to omp, and runs them', async () => {
  const hot = tool('temperatures', 'How warm they are', { spark: z.string() }, async ({ spark }) => (spark === 'none' ? { content: [{ type: 'text', text: 'Unknown Spark' }], isError: true } : { content: [{ type: 'text', text: `${spark}: 61 °C` }] }))
  const { tools, call } = await createLookups(createSdkMcpServer({ name: 'sparkman', version: '1', instructions: 'Times are local.', tools: [hot] }))
  expect(tools).toMatchObject([{ name: 'sparkman_temperatures', description: expect.stringMatching(/^How warm they are/), parameters: { type: 'object', properties: { spark: { type: 'string' } } } }])
  expect(await call('sparkman_temperatures', { spark: 'spark-01' })).toEqual({ text: 'spark-01: 61 °C', isError: false })
  expect(await call('sparkman_temperatures', { spark: 'none' })).toEqual({ text: 'Unknown Spark', isError: true })
})
