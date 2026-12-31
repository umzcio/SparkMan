import { useFailures, useNodes, useSetFailures } from '@/api/hooks'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Group, Row } from './row'

const NONE = '__none__'

/** Things to break, to see offline, error and incident states. */
export function Simulator() {
  const nodes = useNodes()
  const failures = useFailures()
  const setFailures = useSetFailures()
  return (
    <Group foot="Everything goes back to normal when the page is loaded again.">
      <Row label="Take a node offline" htmlFor="sim-offline" hint="Stops its heartbeat; alerts, the rack and deployments react.">
        <Select value={failures.data?.nodeOffline ?? NONE} onValueChange={(v) => setFailures.mutate({ nodeOffline: v === NONE ? null : v })}>
          <SelectTrigger id="sim-offline" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>None</SelectItem>
            {nodes.data?.map((n) => (
              <SelectItem key={n.id} value={n.id}>
                {n.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row label="Gateway 5xx errors" htmlFor="sim-5xx" hint="About 10% of gateway requests fail.">
        <Switch id="sim-5xx" checked={failures.data?.gatewayErrors ?? false} onCheckedChange={(v) => setFailures.mutate({ gatewayErrors: v })} />
      </Row>
      <Row label="Xid storm on gx10-03" htmlFor="sim-xid" hint="GPU Xid errors flood the logs and open an incident.">
        <Switch id="sim-xid" checked={failures.data?.xidStorm ?? false} onCheckedChange={(v) => setFailures.mutate({ xidStorm: v })} />
      </Row>
      <Row label="Disconnect the Pico" htmlFor="sim-pico" hint="The fan controller stops answering; after 10 s its watchdog runs every fan at 100%.">
        <Switch id="sim-pico" checked={failures.data?.picoDisconnected ?? false} onCheckedChange={(v) => setFailures.mutate({ picoDisconnected: v })} />
      </Row>
      <Row label="Stall a fan" htmlFor="sim-stall" hint="Its tach reads 0 RPM while driven, as if a cable came loose.">
        <Select value={failures.data?.fanStalled ?? NONE} onValueChange={(v) => setFailures.mutate({ fanStalled: v === NONE ? null : v })}>
          <SelectTrigger id="sim-stall" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>None</SelectItem>
            {['fan-1', 'fan-2', 'fan-3'].map((id, i) => (
              <SelectItem key={id} value={id}>Fan {i + 1}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row label="Fail API requests" htmlFor="sim-api" hint="Every fleet request errors, to check loading and retry states.">
        <Switch id="sim-api" checked={failures.data?.apiErrors ?? false} onCheckedChange={(v) => setFailures.mutate({ apiErrors: v })} />
      </Row>
    </Group>
  )
}
