/** The answer to one question: which options, by their place, and words of one's own. */
export interface Picked {
  options: number[]
  words?: string
}

/** What was picked on the card. */
export const picks = (questions: { question: string; multiSelect: boolean; options: { label: string }[] }[], answers: Record<string, unknown>): Picked[] =>
  questions.map((q) => {
    let left = (typeof answers[q.question] === 'string' ? (answers[q.question] as string) : '').trim()
    const options: number[] = []
    // the choices stand in front, joined with commas, and can have some in them
    for (;;) {
      const rest = left
      const hit = q.options
        .map(({ label }, n) => ({ label, n }))
        .filter((o) => !options.includes(o.n) && (rest === o.label || (q.multiSelect && rest.startsWith(`${o.label}, `))))
        .sort((a, b) => b.label.length - a.label.length)[0]
      if (!rest || !hit) return { options, ...(rest ? { words: rest } : {}) }
      options.push(hit.n)
      left = rest.slice(hit.label.length).replace(/^, /, '')
    }
  })
