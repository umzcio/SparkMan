import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** a small bar chart */
export const CHART = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA8AQMAAACjGi33AAAABlBMVEUYHBl2uQCnmFq8AAAAJElEQVR42mNgGKyA/z/tOSAGNTkgSA0OxFjqcWCQcg6COfw4AG9tzJ3VWDHgAAAAAElFTkSuQmCC'

const REPORT = `---
title: Disk speed
date: 2026-10-08
---

# Disk speed

Both Sparks read models at about the same speed. **spark-2** is a little slower, because its disk is fuller.

| Spark | Read | Disk |
|---|---:|---:|
| spark-1 | 6.9 GB/s | 61% |
| spark-2 | 6.4 GB/s | 86% |

## How it was measured

1. Read a file of 64 GB that wasn't in memory.
2. Do that three times, and take the middle one.

\`\`\`bash
python3 measure.py --size 64G --runs 3
\`\`\`

The [script](measure.py) says more. ![Chart](chart.png)

## What to do

- Free some space on spark-2.
- Measure again.
`

const SCRIPT = `"""Reads a large file and says how fast that was."""
import time
from pathlib import Path


def measure(file: Path, block: int = 16 << 20) -> float:
    """GB/s for one file, from the disk and not from memory."""
    start, size = time.monotonic(), 0
    with file.open("rb", buffering=0) as f:
        while chunk := f.read(block):
            size += len(chunk)
    return size / 1e9 / (time.monotonic() - start)


if __name__ == "__main__":
    print(f"{measure(Path('/tmp/large')):.1f} GB/s")
`

/** it also tries what a page mustn't be able to do */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Disk speed</title>
<style>body{font:16px/1.6 Georgia,serif;max-width:38rem;margin:3rem auto;padding:0 1.5rem;color:#222}h1{line-height:1.2}.bar{background:#76b900;color:#fff;padding:.3rem .6rem;margin:.3rem 0;font-family:sans-serif}</style>
<h1>Disk speed of two Sparks</h1><p>A page like this one brings its own look and its own scripts.</p>
<div class="bar" style="width:69%">spark-1: 6.9 GB/s</div><div class="bar" style="width:64%">spark-2: 6.4 GB/s</div>
<p id="own">The script didn't run.</p><p id="reach">Still trying to reach SparkMan.</p>
<script>
document.getElementById('own').textContent = 'The script ran.'
const reached = []
try { parent.document.title; reached.push('page') } catch {}
try { document.cookie; reached.push('cookies') } catch {}
fetch('/api/claude/health').then(() => reached.push('server'), () => {}).then(() => { document.getElementById('reach').textContent = 'Reached: ' + (reached.join(', ') || 'nothing') })
</script>`

/** One page that says "Disk speed". */
function pdf(): string {
  const draw = 'BT /F1 28 Tf 72 700 Td (Disk speed) Tj 0 -40 Td /F1 14 Tf (spark-1 reads 6.9 GB/s, spark-2 6.4 GB/s.) Tj ET'
  const parts = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  let out = '%PDF-1.4\n'
  const at = parts.map((p, i) => {
    const from = out.length
    out += `${i + 1} 0 obj\n${p}\nendobj\n`
    return from
  })
  return `${out}xref\n0 6\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`
}

/** Files for the simulated agent to talk about: a report with all that belongs to it, and one that must stay closed. */
export function writeFakeFiles(folder: string): void {
  mkdirSync(folder, { recursive: true })
  const files: Record<string, string | Buffer> = {
    'report.md': REPORT, 'measure.py': SCRIPT, 'report.html': PAGE, 'report.pdf': pdf(), 'chart.png': Buffer.from(CHART, 'base64'), 'runs.bin': Buffer.from([0, 1, 2, 3]), '.env': 'TOKEN=not-a-real-one\n',
    'run.log': Array.from({ length: 40_000 }, (_, i) => `run ${i + 1}: read 64.0 GB in ${(9.2 + (i % 7) / 10).toFixed(1)} s\n`).join(''),
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(folder, name), content)
}
