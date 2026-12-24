/** Text as stored with a result or shown to a model: values of anything named like a key, token, secret or password,
 * and strings shaped like API keys, are replaced, so it never carries a credential. */
export function redactSecrets(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/^(\s*(?:export\s+)?(?:[A-Za-z_][A-Za-z0-9_]*)?(?:KEY|TOKEN|SECRET|PASS(?:WORD)?|AUTH)[A-Za-z0-9_]*\s*=\s*).+$/i, '$1<redacted>'))
    .join('\n')
    .replace(/\b(hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g, '<redacted>')
    .replace(/(--(?:api-key|token|hf-token)[= ])(\S+)/gi, '$1<redacted>')
}

/** The same for free text, such as log lines and what a job prints, where they can be anywhere in a line. */
export function redactFreeText(text: string): string {
  return redactSecrets(text)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <redacted>')
    .replace(/(["']?\b[\w-]*(?:api[_-]?key|access[_-]?key|secret|password|passwd|auth[_-]?token|access[_-]?token|(?:hf|api|bearer)[_-]token)["']?\s*[:=]\s*["']?)(?!<)[^\s"',;&]{4,}/gi, '$1<redacted>')
    .replace(/([?&](?:key|token|sig|signature)=)[^\s&"']+/gi, '$1<redacted>')
    .replace(/(:\/\/[^\s/:@]+:)[^\s/@]+@/g, '$1<redacted>@')
}
