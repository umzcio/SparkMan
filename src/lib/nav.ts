import type { ComponentType } from 'react'
import { SparkCodeMark } from '@/components/sparkcode-mark'
import { Bell, Boxes, ChartColumn, Fan, HardDrive, House, KeyRound, Network, PackageCheck, Plug, ScrollText, Server, Settings, SquareTerminal, Timer, type LucideIcon } from 'lucide-react'

export type NavPath = '/' | '/nodes' | '/cooling' | '/network' | '/storage' | '/gateway' | '/deployments' | '/benchmarks' | '/usage' | '/keys' | '/logs' | '/jobs' | '/alerts' | '/updates' | '/settings' | '/sparkcode'

export interface NavItem {
  to: NavPath
  label: string
  icon: LucideIcon | ComponentType<{ className?: string }>
  /** other words to find it by */
  also?: string
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

export const NAV_GROUPS: NavGroup[] = [
  { label: 'Fleet', items: [{ to: '/', label: 'Overview', icon: House }, { to: '/nodes', label: 'Nodes', icon: Server }, { to: '/cooling', label: 'Cooling', icon: Fan }, { to: '/network', label: 'Network', icon: Network }, { to: '/storage', label: 'Storage', icon: HardDrive }] },
  {
    label: 'AI Gateway',
    items: [
      { to: '/gateway', label: 'Endpoint', icon: Plug },
      { to: '/deployments', label: 'Deployments', icon: Boxes },
      { to: '/benchmarks', label: 'Benchmarks', icon: Timer },
      { to: '/usage', label: 'Usage', icon: ChartColumn },
      { to: '/keys', label: 'API Keys', icon: KeyRound },
    ],
  },
  { label: 'Observe', items: [{ to: '/logs', label: 'Logs', icon: ScrollText }, { to: '/jobs', label: 'Jobs', icon: SquareTerminal }, { to: '/alerts', label: 'Alerts', icon: Bell }] },
  { label: 'Maintain', items: [{ to: '/updates', label: 'Updates', icon: PackageCheck }, { to: '/settings', label: 'Settings', icon: Settings }] },
  { label: 'Agents', items: [{ to: '/sparkcode', label: 'SparkCode', icon: SparkCodeMark, also: 'claude codex omp antigravity kimi grok agents sessions' }] },
]
