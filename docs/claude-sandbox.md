# Claude's sandbox on Ubuntu

*Run commands in a sandbox* (new Claude session, Advanced) uses Claude Code's own sandbox. A command in it can change files
only in the session's folder, asks before it reaches a website, and can't reach local services or Unix sockets (Docker, tmux).
It can still read most files on the host.

On Linux it needs `bwrap` and `socat`:

```sh
sudo apt install bubblewrap socat
```

On Ubuntu 24.04 and later every command can still fail with
`apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted …)`. Ubuntu's AppArmor rule for
`/usr/bin/bwrap` takes away a right the sandbox needs
([anthropics/claude-code#43454](https://github.com/anthropics/claude-code/issues/43454)). The way below leaves that rule alone
and gives Claude Code a copy of `bwrap` with a rule of its own. Checked on Ubuntu 26.04 with Claude Code 2.1.358.

1. The copy:

   ```sh
   sudo install -D -m 755 /usr/bin/bwrap /usr/local/lib/sparkman/sandbox/bwrap
   ```

2. Its rule, in `/etc/apparmor.d/sparkman-bwrap` (`<abi/4.0>` on Ubuntu 24.04):

   ```
   abi <abi/5.0>,
   include <tunables/global>

   profile sparkman-bwrap /usr/local/lib/sparkman/sandbox/bwrap flags=(unconfined) {
     userns,
   }
   ```

   ```sh
   sudo apparmor_parser -r /etc/apparmor.d/sparkman-bwrap
   ```

3. Tell Claude Code, in `/etc/claude-code/managed-settings.json`. This file applies to every Claude on the host; the setting
   matters only to sessions with the sandbox on. If the file exists, add to it.

   ```json
   { "sandbox": { "bwrapPath": "/usr/local/lib/sparkman/sandbox/bwrap" } }
   ```

The copy isn't updated with the `bubblewrap` package. SparkMan says so next to the switch when the two differ; do step 1 again
then.

To undo it, delete the file from step 3 (or its `bwrapPath`), run `sudo apparmor_parser -R /etc/apparmor.d/sparkman-bwrap`,
and delete the rule and the copy.
