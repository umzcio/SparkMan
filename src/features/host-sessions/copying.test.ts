import { describe, expect, it } from 'vitest'
import { folds, plainHtml } from './copying'

describe('copying from the chat', () => {
  it('takes along how it looks, without what belongs to this page', () => {
    const div = document.createElement('div')
    div.innerHTML =
      '<div class="group"><table class="w-full" data-testid="t"><tbody><tr><td class="x" style="color:red">Disk <strong class="b">89%</strong></td></tr></tbody></table><button>Copy table</button></div>' +
      '<p id="p">See <a href="https://example.com/" target="_blank" class="u">here</a><svg><path d="M0 0"></path></svg></p>'
    expect(plainHtml(div)).toBe(
      '<div><div><table border="1" cellpadding="4" style="border-collapse: collapse"><tbody><tr><td>Disk <strong>89%</strong></td></tr></tbody></table></div>' +
        '<p>See <a href="https://example.com/">here</a></p></div>',
    )
    expect(div.querySelectorAll('button')).toHaveLength(1)
  })

  it('folds what reads like text, and nothing else', () => {
    const prose = 'Build the app.\n\n1. Find the repo, or clone it.  Then ask.\n   - one\n   - two\n'
    expect(folds(undefined, prose)).toBe(true)
    expect(folds('text', prose)).toBe(true)
    expect(folds('bash', prose)).toBe(false)
    expect(folds(undefined, 'NAME      STATE\nspark-1   serving\nspark-2   idle\n')).toBe(false)
    expect(folds(undefined, '| a | b |\n|---|---|\n| 1 | 2 |\n')).toBe(false)
    expect(folds(undefined, 'src\n├── a.ts\n└── b.ts\n')).toBe(false)
  })
})
