import { expect, it } from 'vitest'
import { toModels } from './info.ts'
import type { Model } from './types.ts'

it('lists the models that can be picked, and says which one it starts with', () => {
  const model = (name: string, more: object = {}) => ({ model: name, displayName: name.toUpperCase(), description: '', hidden: false, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'made-up' }], ...more }) as unknown as Model
  expect(toModels([model('a'), model('b'), model('c', { hidden: true })], 'b')).toEqual([
    { value: 'a', displayName: 'A', description: '', supportedEffortLevels: ['low'] },
    { value: 'b', displayName: 'B', description: '', usual: true, supportedEffortLevels: ['low'] },
  ])
})
