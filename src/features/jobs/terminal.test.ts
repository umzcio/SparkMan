import { describe, expect, it } from 'vitest'
import { Terminal } from './terminal'

const run = (...chunks: string[]) => {
  const t = new Terminal()
  for (const c of chunks) t.write(c)
  return t
}

describe('Terminal', () => {
  it('keeps plain lines and the unfinished last one', () => {
    const t = run('one\ntwo\nthr', 'ee')
    expect(t.lines).toEqual(['one', 'two'])
    expect(t.current).toBe('three')
    expect(t.text()).toBe('one\ntwo\nthree')
  })

  it('strips colours, cursor moves and titles, even split across chunks', () => {
    expect(run('\x1b[32mINFO\x1b[0m ok\n').text()).toBe('INFO ok\n')
    expect(run('a\x1b[1', ';32mb\x1b', '[0mc').text()).toBe('abc')
    expect(run('\x1b]0;title\x07x\x1b]2;t\x1b\\y').text()).toBe('xy')
    expect(run('\x1b(Bplain\x1b[?25l').text()).toBe('plain')
  })

  it('overwrites the line on \\r, so progress bars show their latest state', () => {
    expect(run(' 10%', '\r 50%', '\r100%\n', 'next').text()).toBe('100%\nnext')
    expect(run('downloading 12345\rdone\n').text()).toBe('doneloading 12345\n')
    expect(run('line\r\nnext').text()).toBe('line\nnext')
  })

  it('handles erase-line and backspace', () => {
    expect(run('downloading 12345\r\x1b[2Kdone\n').text()).toBe('done\n')
    expect(run('abcdef\r\x1b[Kxy').text()).toBe('xy')
    expect(run('abc\b\bX').text()).toBe('aXc')
  })

  it('drops old lines past the size cap and counts them', () => {
    const t = new Terminal(100)
    for (let i = 0; i < 50; i++) t.write(`line ${String(i).padStart(3, '0')}\n`)
    expect(t.text().length).toBeLessThanOrEqual(100)
    expect(t.lines.at(-1)).toBe('line 049')
    expect(t.dropped + t.lines.length).toBe(50)
    expect(t.lineCount).toBe(51)
  })

  it('wraps a line that never ends instead of growing it forever', () => {
    const t = new Terminal(800)
    t.write('x'.repeat(500))
    expect(t.current.length).toBeLessThanOrEqual(100)
    expect(t.text().length).toBeLessThanOrEqual(800)
  })

  it('resets', () => {
    const t = run('a\nb')
    t.reset()
    expect(t.text()).toBe('')
    expect(t.dropped).toBe(0)
  })
})
