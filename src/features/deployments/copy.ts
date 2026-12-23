import { toast } from 'sonner'

/** Copy something short to the clipboard, and say what it was. */
export async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value)
    toast.success(`Copied ${value}`)
  } catch {
    toast.error('Clipboard unavailable in this browser')
  }
}
