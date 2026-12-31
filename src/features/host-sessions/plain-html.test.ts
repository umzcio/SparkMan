import { beforeEach, describe, expect, it } from 'vitest'
import { plainHtml, selectedHtml } from './plain-html'

const GAP = '<p style="margin:0"><br></p>'
const p = (s: string) => `<p style="margin:0">${s}</p>`

let page: HTMLElement
const show = (html: string) => (page.innerHTML = html)
/** From the start of one text to the end of another. */
function select(from: string, to: string) {
  const texts: Text[] = []
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) texts.push(walk.currentNode as Text)
  const range = document.createRange()
  const [a, b] = [from, to].map((s) => texts.find((t) => t.data.includes(s))!)
  range.setStart(a, a.data.indexOf(from))
  range.setEnd(b, b.data.indexOf(to) + to.length)
  return selectedHtml(range)
}

beforeEach(() => {
  document.body.innerHTML = '<div id="page"></div>'
  page = document.getElementById('page')!
})

describe('what programs with a look of their own get', () => {
  it('says what it is, without what belongs to this page', () => {
    show(
      '<div class="group"><p class="a" style="color:red">Two  are\n<strong class="b">full</strong> &amp; <code class="c">x &lt; 1</code>:</p>' +
        '<table class="w-full"><thead><tr><th>Disk</th></tr></thead><tbody><tr><td colspan="2">89%</td></tr></tbody></table><button>Copy table</button>' +
        '<h3>Then</h3><p>See <a href="https://example.com/a?b=1" class="u">here</a> and <a href="/files/x" data-file="/x">x.md</a><svg><path d="M0 0"></path></svg></p>' +
        '<pre class="d"><code>a  b\n  c\n</code></pre><blockquote><p>said</p></blockquote></div>',
    )
    expect(plainHtml(page)).toBe(
      p('Two are <strong>full</strong> &amp; <code style="font-family:Consolas,Menlo,monospace">x &lt; 1</code>:') +
        GAP +
        '<table border="1" cellpadding="4" style="border-collapse:collapse"><tbody><tr><th>Disk</th></tr><tr><td colspan="2">89%</td></tr></tbody></table>' +
        GAP +
        p('<strong>Then</strong>') +
        p('See <a href="https://example.com/a?b=1">here</a> and x.md') +
        GAP +
        '<pre style="margin:0;font-family:Consolas,Menlo,monospace;white-space:pre-wrap">a  b\n  c</pre>' +
        GAP +
        `<blockquote style="margin:0 0 0 16px">${p('said')}</blockquote>`,
    )
  })

  it('keeps the numbers of a list, and has no room in it', () => {
    show('<ol start="3"><li><p>three</p></li><li><p>four</p><p>more</p><ul><li>deep</li></ul></li></ol>')
    expect(plainHtml(page)).toBe(
      '<ol start="3" style="margin-top:0;margin-bottom:0"><li>three</li><li>four<br><br>more<ul style="margin-top:0;margin-bottom:0"><li>deep</li></ul></li></ol>',
    )
    expect(select('fou', 'four')).toBe('four')
  })
})

describe('what is selected', () => {
  beforeEach(() =>
    show('<p>Hello <strong>you</strong> all</p><p>Second one</p><ol><li>one</li><li>two</li><li>three</li></ol><pre>some code</pre><table><tbody><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></tbody></table><p>End</p>'),
  )

  it('is only as much as was selected', () => {
    expect(select('lo ', 'Second')).toBe(p('lo <strong>you</strong> all') + GAP + p('Second'))
    expect(select('two', 'some')).toBe(
      '<ol start="2" style="margin-top:0;margin-bottom:0"><li>two</li><li>three</li></ol>' + GAP + '<pre style="margin:0;font-family:Consolas,Menlo,monospace;white-space:pre-wrap">some</pre>',
    )
    expect(select('two', 'thr')).toBe('<ol start="2" style="margin-top:0;margin-bottom:0"><li>two</li><li>thr</li></ol>')
  })

  it('goes on in the sentence where it is part of one', () => {
    expect(select('lo ', 'you')).toBe('lo <strong>you</strong>')
    expect(select('yo', 'yo')).toBe('<strong>yo</strong>')
    expect(select('two', 'two')).toBe('two')
  })

  it('is a table with some of its rows, and just text in a cell or a box', () => {
    expect(select('A2', 'B2')).toMatch(/^<table [^>]*><tbody><tr><td>A2<\/td><td>B2<\/td><\/tr><\/tbody><\/table>$/)
    expect(select('A1', 'A1')).toBe('A1')
    expect(select('some', 'code')).toBeUndefined()
  })

  it('has no empty paragraph for what is selected only up to its start', () => {
    const range = document.createRange()
    range.setStart(page.querySelectorAll('p')[1].firstChild!, 0)
    range.setEnd(page.querySelector('li')!, 0)
    expect(selectedHtml(range)).toBe('Second one')
  })

  it('keeps the lines of a message, and leaves out what can’t be selected', () => {
    show('<div style="white-space: pre-wrap">one\ntwo  three</div><div style="user-select: none">10:15 AM</div><div>next</div><div>line</div>')
    expect(select('one', 'line')).toBe(p('one<br>two &nbsp;three') + p('next') + p('line'))
  })
})
