import { siAlmalinux, siAlpinelinux, siApple, siArchlinux, siDebian, siFedora, siLinux, siNixos, siOpensuse, siRaspberrypi, siRedhat, siRockylinux, siUbuntu, type SimpleIcon } from 'simple-icons'
import { cn } from '@/lib/utils'

const SYSTEMS: Record<string, { icon: SimpleIcon; name: string }> = {
  macos: { icon: siApple, name: 'macOS' },
  ubuntu: { icon: siUbuntu, name: 'Ubuntu' },
  debian: { icon: siDebian, name: 'Debian' },
  raspbian: { icon: siRaspberrypi, name: 'Raspberry Pi OS' },
  fedora: { icon: siFedora, name: 'Fedora' },
  arch: { icon: siArchlinux, name: 'Arch Linux' },
  alpine: { icon: siAlpinelinux, name: 'Alpine Linux' },
  nixos: { icon: siNixos, name: 'NixOS' },
  rhel: { icon: siRedhat, name: 'Red Hat' },
  rocky: { icon: siRockylinux, name: 'Rocky Linux' },
  almalinux: { icon: siAlmalinux, name: 'AlmaLinux' },
}
const LINUX = { icon: siLinux, name: 'Linux' }
const systemOf = (os: string) => SYSTEMS[os] ?? (os.startsWith('opensuse') ? { icon: siOpensuse, name: 'openSUSE' } : LINUX)

export const systemName = (os: string): string => systemOf(os).name

/** `active`: an agent works there or waits for somebody. */
export type HostState = 'active' | 'online' | 'offline'
const COLORS: Record<HostState, string> = { active: 'text-brand', online: 'text-foreground', offline: 'text-muted-foreground/60' }

/** The logo of a host's system, in the color of what goes on there. */
export function HostMark({ os, state, className }: { os: string; state: HostState; className?: string }) {
  const { icon, name } = systemOf(os)
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label={`${name}, ${state}`} className={cn('size-3.5 shrink-0 fill-current transition-colors', COLORS[state], className)}>
      <title>{`${name}, ${state}`}</title>
      <path d={icon.path} />
    </svg>
  )
}

/** A host by its name, with that logo. */
export function HostTag({ name, os, state, className }: { name: string; os: string; state: HostState; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-md border px-1.5 text-[11px] leading-4.5 font-normal text-muted-foreground', className)}>
      <HostMark os={os} state={state} className="size-3" />
      <span className="max-w-32 truncate">{name}</span>
    </span>
  )
}
