# sparkman-fan: SparkMan's fan controller on a Raspberry Pi Pico (MicroPython 1.29+).
#
# Three 4-pin PWM front fans, and the rack fan (four 120 mm fans on one splitter on the rack's
# roof, driven as one channel), all on their own 12 V supply, grounds common with the Pico.
# PWM is open-drain: a PIO program only ever pulls the line low or lets go, and the
# fan's own pull-up takes it high, so the Pico never drives a fan input.
# Tach is open-collector, pulled up by the Pico's internal pull-up, 2 pulses per turn.
# The rack fan's splitter ties its fans' tach lines together: the line is low while any of them
# is, so as their phases drift it can sit low for seconds. Its RPM is therefore read from the time
# between the ends of its real lows (one fan's pulse period), not from an edge count.
# A DS18B20 rack-air probe (1-Wire, pull-up on its adapter board, 3.3 V) may sit on PROBE:
# it is found by a scan every 10 s, so one plugged in later shows up without a reboot.
#
# USB serial, newline-delimited JSON:
#   host -> Pico  {"duty":[40,55,70],"rack":40}  every second; 0-100 per front fan, and the rack fan
#                                              ("rack" is optional: without it the rack fan keeps its speed)
#                 {"cmd":"maint"}              reboot without the controller, to a free REPL
#                 {"cmd":"tach-test","ch":1,"s":30}  hold that fan's tach line low for s seconds (max 60;
#                                              ch 0-2 the front fans, 3 the rack fan): it reads 0 RPM
#                                              while still spinning, to test stall alerts
#   Pico -> host  {"rpm":[...],"duty":[...],"rackRpm":900,"rackDuty":40,"rackTempC":24.5,
#                  "rackProbe":"28ff...","fw":"sparkman-fan 0.2.0","failsafe":false}
#                 every second and after each command; rackTempC and rackProbe (the probe's
#                 1-Wire ROM id) are null while no probe answers
# No valid command for 10 s: every fan, the rack fan too, 100% and "failsafe":true until the next one.
# On boot every fan runs 100%. The hardware watchdog resets a hung Pico, which
# releases the pins, which runs the fans at 100%.

import json, os, select, sys, time
from array import array
import machine, rp2
from machine import Pin

FW = 'sparkman-fan 0.2.0'
# (PWM pin, tach pin) per fan
FANS = ((21, 20), (22, 19), (16, 17))   # right, middle, left as you face the rack
RACK = (14, 15)          # the rack fan (PWM, tach): its own channel, not a fourth front fan
RACK_HOLD_MS = 8_000     # the rack tach may sit still this long while the fans turn (seen: 2.4 s)
RACK_PIO_HZ = 288_000    # lowends below: a real tach low lasts 1 ms or more
RACK_MAX_PERIOD_US = 200_000   # slower than 150 RPM counts as stopped
PROBE = 13               # DS18B20 rack-air probe data line
PROBE_EVERY_MS = 1_000   # one conversion per second; a 12-bit one needs 750 ms
PROBE_SCAN_MS = 10_000   # look for a probe this often while none answers
PROBE_FAILS = 3          # failed reads in a row before the probe counts as gone
PERIOD = 2500            # PIO loop counts per PWM period: 2 cycles each at 125 MHz = 25 kHz
WATCHDOG_MS = 10_000
REPORT_MS = 1_000
# a 1,700 RPM fan pulses every ~17 ms; anything much closer is PWM crosstalk on the tach line
TACH_MIN_US = 2_000
MAINT = 'maint.flag'


@rp2.asm_pio(set_init=rp2.PIO.IN_LOW)
def odpwm():
    # x = low counts (the latest from the FIFO, or the last one), isr = period
    pull(noblock)
    mov(x, osr)
    mov(y, isr)
    set(pindirs, 0)          # release: the fan pulls it high
    label('loop')
    jmp(x_not_y, 'skip')
    set(pindirs, 1)          # from here to the end of the period: pull low
    label('skip')
    jmp(y_dec, 'loop')


class Fan:
    def __init__(self, i, pwm, tach):
        self.pwm = pwm
        self.duty = 100
        self.count = 0
        self.last_us = 0
        self.sm = None
        self.tach = Pin(tach, Pin.IN, Pin.PULL_UP)
        self._arm()
        self.hold_until = None
        self.i = i
        self.release()

    def _arm(self):
        self.tach.irq(self._pulse, Pin.IRQ_FALLING)

    def _pulse(self, _):
        now = time.ticks_us()
        if time.ticks_diff(now, self.last_us) >= TACH_MIN_US:
            self.count += 1
        self.last_us = now

    def release(self):
        # 100%: no PWM at all, the line floats high
        if self.sm:
            self.sm.active(0)
            self.sm = None
        Pin(self.pwm, Pin.IN)

    def set(self, duty):
        duty = max(0, min(100, int(duty)))
        if duty == self.duty and (self.sm or duty == 100):
            return
        self.duty = duty
        if duty == 100:
            self.release()
            return
        low = PERIOD * (100 - duty) // 100
        if not self.sm:
            self.sm = rp2.StateMachine(self.i, odpwm, freq=125_000_000, set_base=Pin(self.pwm))
            self.sm.put(PERIOD)
            self.sm.exec('pull()')
            self.sm.exec('mov(isr, osr)')
            self.sm.put(low)
            self.sm.active(1)
        else:
            self.sm.put(low)

    def hold_tach(self, ms):
        # pulling the open-collector line low is what the fan does itself on every pulse: no contention
        self.tach.irq(None)
        self.tach.init(Pin.OUT, value=0)
        self.hold_until = time.ticks_add(time.ticks_ms(), ms)

    def release_tach(self):
        self.tach.init(Pin.IN, Pin.PULL_UP)
        self._arm()
        self.hold_until = None

    def rpm(self, ms):
        n, self.count = self.count, 0
        return n * 30_000 // ms   # 2 pulses per turn


@rp2.asm_pio()
def lowends():
    # raise irq 0 at the end of every low that held for 32 x 9 cycles (1 ms at RACK_PIO_HZ);
    # a crosstalk blip lets go within microseconds and starts the wait over
    label('top')
    wait(0, pin, 0)
    set(x, 31)
    label('low')
    jmp(pin, 'top')
    jmp(x_dec, 'low') [7]
    wait(1, pin, 0)
    irq(rel(0))


class RackFan(Fan):
    """The rack fan. Its splitter ties the fans' tach lines together, so the line is low while any
    of them is: as their phases drift it can sit low for seconds, and its own PWM, in the same
    cable, puts microsecond spikes on it while it is high, so an edge count reads wrong. What stays
    clean is the end of each real low (milliseconds long, driven hard): a PIO program on the second
    PIO block flags those, and the RPM is 30e6 / the typical time between them over the last three
    reports, held up to RACK_HOLD_MS while the line sits still."""

    def __init__(self, i, pwm, tach):
        self.periods = array('I', [0] * 128)
        self.recent = []
        self.n = 0
        self.rose = 0
        self.last_rpm = 0
        self.good_at = time.ticks_ms()
        self.ends = None
        super().__init__(i, pwm, tach)

    def _arm(self):
        if self.ends is None:
            self.ends = rp2.StateMachine(4, lowends, freq=RACK_PIO_HZ, in_base=self.tach, jmp_pin=self.tach)
            self.ends.irq(self._end, hard=True)
            self.ends.active(1)

    def _end(self, _):
        # a hard interrupt: no allocation in here
        now = time.ticks_us()
        dt = time.ticks_diff(now, self.rose)
        self.rose = now
        if dt <= RACK_MAX_PERIOD_US and self.n < 128:
            self.periods[self.n] = dt
            self.n += 1

    def stop(self):
        if self.ends:
            self.ends.active(0)

    def rpm(self, ms):
        n, self.n = self.n, 0
        now = time.ticks_ms()
        # the last three reports: a sparse second (the line sat low through some ends) can't halve it
        self.recent = self.recent[-2:] + [self.periods[:n]]
        if n >= 2:
            # a missed end only ever doubles an interval, so take the lower third, not the median
            got = sorted(x for w in self.recent for x in w)
            self.last_rpm = 30_000_000 // got[len(got) // 3]   # 2 pulses per turn
            self.good_at = now
        elif time.ticks_diff(now, self.good_at) >= RACK_HOLD_MS:
            self.last_rpm = 0
        return self.last_rpm


class Probe:
    """The DS18B20 on PROBE. Never blocks the loop: it starts a conversion, reads it on a
    later pass at least PROBE_EVERY_MS on, and starts the next; each step takes a few ms."""

    def __init__(self, pin):
        self.ds = None
        self.rom = None
        self.temp = None
        self.fails = 0
        self.started = None
        self.first = False
        self.next_scan = time.ticks_ms()
        try:
            import onewire, ds18x20
            self.ds = ds18x20.DS18X20(onewire.OneWire(Pin(pin)))
        except Exception as e:
            sys.stdout.write('sparkman-fan: no 1-Wire support (%s), rack probe off\n' % e)

    def id(self):
        return ''.join('%02x' % b for b in self.rom) if self.rom else None

    def poll(self, now):
        if not self.ds:
            return
        try:
            if self.rom is None:
                if time.ticks_diff(now, self.next_scan) < 0:
                    return
                self.next_scan = time.ticks_add(now, PROBE_SCAN_MS)
                roms = [r for r in self.ds.scan() if r[0] == 0x28]   # 0x28: the DS18B20 family
                if not roms:
                    return
                self.rom, self.fails, self.first = roms[0], 0, True
            elif self.started is not None:
                if time.ticks_diff(now, self.started) < PROBE_EVERY_MS:
                    return
                t = self.ds.read_temp(self.rom)
                # 85.0 is the power-on value, read before any conversion finished
                if -55 <= t <= 125 and not (self.first and t == 85.0):
                    self.temp = round(t, 2)
                self.first = False
                self.fails = 0
            self.ds.convert_temp()
            self.started = now
        except Exception:
            # no presence pulse, a CRC error, a loose wire
            self.started = None
            self.fails += 1
            if self.fails >= PROBE_FAILS:
                self.rom = None
                self.temp = None
                self.next_scan = now


def main():
    fans = [Fan(i, p, t) for i, (p, t) in enumerate(FANS)]
    rack = RackFan(len(FANS), *RACK)
    every = fans + [rack]
    probe = Probe(PROBE)
    wdt = machine.WDT(timeout=8_000)
    poll = select.poll()
    poll.register(sys.stdin, select.POLLIN)
    line = ''
    failsafe = True
    last_cmd = time.ticks_ms()
    last_report = time.ticks_ms()
    rpm = [0, 0, 0]
    rack_rpm = 0

    def report():
        sys.stdout.write(json.dumps({
            'rpm': rpm, 'duty': [f.duty for f in fans],
            'rackRpm': rack_rpm, 'rackDuty': rack.duty, 'rackTempC': probe.temp, 'rackProbe': probe.id(),
            'fw': FW, 'failsafe': failsafe,
        }) + '\n')

    try:
        while True:
            wdt.feed()
            if poll.poll(50):
                ch = sys.stdin.read(1)
                if ch in '\r\n':
                    if line:
                        try:
                            msg = json.loads(line)
                        except ValueError:
                            msg = None
                        if isinstance(msg, dict):
                            d = msg.get('duty')
                            if isinstance(d, list) and len(d) == len(fans) and all(isinstance(x, (int, float)) for x in d):
                                for f, x in zip(fans, d):
                                    f.set(x)
                                r = msg.get('rack')
                                if isinstance(r, (int, float)):
                                    rack.set(r)
                                failsafe = False
                                last_cmd = time.ticks_ms()
                                report()
                            elif msg.get('cmd') == 'tach-test' and msg.get('ch') in (0, 1, 2, 3):
                                every[msg['ch']].hold_tach(1000 * max(1, min(60, int(msg.get('s', 30)))))
                            elif msg.get('cmd') == 'maint':
                                for f in every:
                                    f.release()
                                open(MAINT, 'w').close()
                                machine.reset()
                        line = ''
                elif len(line) < 200:
                    line += ch
            now = time.ticks_ms()
            probe.poll(now)
            for f in every:
                if f.hold_until is not None and time.ticks_diff(now, f.hold_until) >= 0:
                    f.release_tach()
            if not failsafe and time.ticks_diff(now, last_cmd) > WATCHDOG_MS:
                failsafe = True
                for f in every:
                    f.set(100)
            elapsed = time.ticks_diff(now, last_report)
            if elapsed >= REPORT_MS:
                last_report = now
                rpm = [f.rpm(elapsed) for f in fans]
                rack_rpm = rack.rpm(elapsed)
                report()
    finally:
        # Ctrl-C or a crash: let go of every PWM line (100%), the rack fan's too
        for f in every:
            f.release()
            if f.hold_until is not None:
                f.release_tach()
        rack.stop()


if MAINT in os.listdir():
    os.remove(MAINT)
    for p, _ in FANS + (RACK,):
        Pin(p, Pin.IN)
    print('sparkman-fan: maintenance boot, controller not started')
else:
    main()
