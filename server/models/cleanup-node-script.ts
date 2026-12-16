/**
 * Python the cleanup command runs on a node (`python3 -c <script>`, request as JSON on stdin, one JSON reply on
 * stdout). Commands:
 *   scan    find model folders (roots, explicit paths, optional home scan) and describe each: content files with
 *           stat keys, HF snapshots and stray files, pin, and the bytes a deletion would really free (hard links)
 *   hash    sha256 of the given files, 8 at a time (niced), following symlinks
 *   inuse   what running containers mount, and folders open in readable processes
 *   grep    lines in launcher folders that contain any of the given names, plus path-like tokens
 *   delete  re-check a folder's stat keys, then remove it (the caller has just verified it)
 * Only `delete` changes anything, and it refuses a folder whose files changed since the caller looked.
 */
export const CLEANUP_NODE_SCRIPT = String.raw`
import json, os, re, shutil, stat, subprocess, sys, time

REQ = json.load(sys.stdin)
HOME = os.path.expanduser('~')
PIN = REQ.get('pin', '.sparkman-keep')
WEIGHT = re.compile(r'(\.safetensors|\.gguf)$|^pytorch_model.*\.bin$|^consolidated.*\.pth$')
SKIP = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', 'site-packages', '.npm', '.cargo', '.rustup',
        '.triton', '.nv', 'snap', '.local', '.vscode-server', '.cursor-server'}
HF_KEEP = {'refs', '.no_exist', '.locks', 'trees'}

def out(v):
    sys.stdout.write(json.dumps(v))
    sys.stdout.flush()

def expand(p):
    for pre in ('~', '$HOME', '$' + '{HOME}'):
        if p == pre:
            return HOME
        if p.startswith(pre + '/'):
            return os.path.join(HOME, p[len(pre) + 1:])
    return p

def bookkeeping(rel):
    base = rel.rsplit('/', 1)[-1]
    return rel == PIN or rel == '.copied' or base.startswith('SHA256SUMS') or rel.startswith('.cache/huggingface/')

def is_hf_repo(d):
    return os.path.basename(d).startswith('models--') and os.path.isdir(os.path.join(d, 'snapshots'))

def has_weights(d):
    try:
        for e in os.scandir(d):
            if WEIGHT.search(e.name) and e.is_file():
                return True
    except OSError:
        pass
    return False

def find_dirs(root, maxdepth, found):
    def walk(d, depth):
        if is_hf_repo(d):
            found.append(d)
            return
        if depth > 0 and has_weights(d):
            found.append(d)
            return
        if depth >= maxdepth:
            return
        try:
            subs = [e.path for e in os.scandir(d) if e.is_dir(follow_symlinks=False) and e.name not in SKIP]
        except OSError:
            return
        for s in sorted(subs):
            walk(s, depth + 1)
    if os.path.isdir(root) and not os.path.islink(root):
        walk(root, 0)

def owner_unit(p):
    """a path a launcher names -> the model folder holding it, or None"""
    p = os.path.normpath(expand(p))
    if not p.startswith('/'):
        return None
    parts = p.split('/')
    for i in range(len(parts), 1, -1):
        if parts[i - 1].startswith('models--'):
            d = '/'.join(parts[:i])
            return d if is_hf_repo(d) else None
    if os.path.isfile(p) and WEIGHT.search(os.path.basename(p)):
        p = os.path.dirname(p)
    if os.path.isdir(p) and (has_weights(p) or is_hf_repo(p)):
        return p
    return None

def skey(st):
    return [st.st_size, str(st.st_mtime_ns), str(st.st_ctime_ns), st.st_ino]

def content(base, follow):
    """regular files under base (symlinks to files followed) -> [rel, size, mtime_ns, ctime_ns, ino]; problems"""
    files, problems = [], []
    for dp, dns, fns in os.walk(base):
        for dn in list(dns):
            if os.path.islink(os.path.join(dp, dn)):
                problems.append('symlinked folder ' + os.path.relpath(os.path.join(dp, dn), base))
                dns.remove(dn)
        for fn in fns:
            fp = os.path.join(dp, fn)
            rel = os.path.relpath(fp, base)
            try:
                st = os.stat(fp) if follow else os.lstat(fp)
            except OSError:
                problems.append('broken link ' + rel)
                continue
            if not stat.S_ISREG(st.st_mode):
                problems.append('not a regular file ' + rel)
                continue
            if bookkeeping(rel):
                continue
            files.append([rel] + skey(st))
    files.sort()
    return files, problems

def fingerprint(p):
    """sha256 over every entry's lstat and stat keys: a write, add, remove or rename under p (or in a file a link points to) changes it"""
    import hashlib
    h = hashlib.sha256()
    for dp, dns, fns in sorted(os.walk(p)):
        for fn in sorted(fns + dns):
            fp = os.path.join(dp, fn)
            # size, mtime and inode; not ctime or link count, which change when a hard-linked sibling is removed
            try:
                a = skey(os.lstat(fp))[:2] + [skey(os.lstat(fp))[3]]
            except OSError:
                a = None
            try:
                b = skey(os.stat(fp))[:2] + [skey(os.stat(fp))[3]]
            except OSError:
                b = None
            h.update(json.dumps([os.path.relpath(fp, p), a, b]).encode())
    return h.hexdigest()

def space(p):
    """lstat walk: bytes freed by removing p alone, unique apparent bytes, shared inodes, newest atime"""
    inodes, extra, newest = {}, 0, 0
    for dp, dns, fns in os.walk(p):
        try:
            extra += os.lstat(dp).st_blocks * 512
        except OSError:
            pass
        for fn in fns + [d for d in dns if os.path.islink(os.path.join(dp, d))]:
            try:
                st = os.lstat(os.path.join(dp, fn))
            except OSError:
                continue
            if stat.S_ISREG(st.st_mode):
                k = '%d:%d' % (st.st_dev, st.st_ino)
                r = inodes.get(k)
                if r is None:
                    inodes[k] = r = [st.st_nlink, st.st_blocks * 512, 0, st.st_size]
                r[2] += 1
                newest = max(newest, st.st_atime)
            else:
                extra += st.st_blocks * 512
    own = extra + sum(b for n, b, c, s in inodes.values() if n == 1)
    alone = extra + sum(b for n, b, c, s in inodes.values() if c >= n)
    shared = [[k, n, b, c] for k, (n, b, c, s) in inodes.items() if n > 1]
    return {'ownBytes': own, 'freedAlone': alone, 'apparent': sum(s for n, b, c, s in inodes.values()),
            'shared': shared, 'lastRead': int(newest)}

def describe(p, via):
    d = {'path': p, 'via': via, 'kind': 'hf' if is_hf_repo(p) else 'plain', 'symlink': os.path.islink(p),
         'pinned': os.path.exists(os.path.join(p, PIN)), 'problems': []}
    if d['symlink']:
        return d
    # a copy in progress (the deploy step writes <dir>.part and renames it after its check)
    for dp, dns, fns in os.walk(p):
        part = [x for x in dns + fns if x.endswith('.part') or '.sparkman-removing-' in x]
        if part:
            d['problems'].append('copy in progress: ' + os.path.relpath(os.path.join(dp, part[0]), p))
            break
    if p.endswith('.part'):
        d['problems'].append('copy in progress')
    d.update(space(p))
    d['fingerprint'] = fingerprint(p)
    if d['kind'] == 'hf':
        snaps, referenced = [], set()
        sd = os.path.join(p, 'snapshots')
        for rev in sorted(os.listdir(sd)):
            rd = os.path.join(sd, rev)
            if not os.path.isdir(rd):
                d['problems'].append('stray file snapshots/' + rev)
                continue
            files, probs = content(rd, True)
            snaps.append({'rev': rev, 'files': files})
            d['problems'] += ['snapshots/%s: %s' % (rev, x) for x in probs]
            for dp, dns, fns in os.walk(rd):
                for fn in fns:
                    referenced.add(os.path.realpath(os.path.join(dp, fn)))
        d['snapshots'] = snaps
        for e in os.scandir(p):
            if e.name in ('snapshots', 'blobs') or e.name in HF_KEEP:
                continue
            d['problems'].append('stray ' + e.name)
        bd = os.path.join(p, 'blobs')
        if os.path.isdir(bd):
            orphans = [e.name for e in os.scandir(bd) if os.path.realpath(e.path) not in referenced]
            if orphans:
                d['problems'].append('%d blob(s) no snapshot uses (e.g. %s)' % (len(orphans), orphans[0][:24]))
    else:
        d['files'], probs = content(p, True)
        d['problems'] += probs
    return d

def scan():
    found = []
    for r in REQ.get('roots', []):
        find_dirs(expand(r), 4, found)
    if REQ.get('scanHome'):
        find_dirs(HOME, 7, found)
        find_dirs('/var/tmp', 4, found)
    via = {f: 'scan' for f in found}
    for t in REQ.get('paths', []):
        u = owner_unit(t)
        if u and u not in via:
            via[u] = 'launcher path'
    units = sorted(set(os.path.normpath(u) for u in via))
    top = []
    for u in units:
        if not any(u.startswith(t + '/') for t in top):
            top.append(u)
    st = os.statvfs(HOME)
    manifest = {}
    if REQ.get('manifest'):
        try:
            with open(expand(REQ['manifest'])) as f:
                manifest = json.load(f).get('copies') or {}
        except (OSError, ValueError):
            pass
    out({'home': HOME, 'disk': {'size': st.f_blocks * st.f_frsize, 'free': st.f_bavail * st.f_frsize},
         'manifest': manifest, 'folders': [describe(u, via.get(u, 'scan')) for u in top]})

def hash_files():
    paths = REQ['files']
    res, errs = {}, []
    if paths:
        cmd = ['nice', '-n', '10', 'ionice', '-c2', '-n7', 'xargs', '-0', '-P', str(REQ.get('parallel', 8)), '-n', '4', 'sha256sum', '--']
        r = subprocess.run(cmd, input=b'\0'.join(p.encode() for p in paths), capture_output=True)
        for line in r.stdout.decode('utf-8', 'replace').splitlines():
            if line.startswith('\\') or len(line) < 67:
                continue
            res[line[66:]] = line[:64]
        if r.returncode != 0:
            errs.append(r.stderr.decode('utf-8', 'replace')[-400:])
    for p in paths:
        try:
            st = os.stat(p)
            if p in res:
                res[p] = [res[p]] + skey(st)
        except OSError:
            res.pop(p, None)
    out({'hashes': res, 'errors': errs})

def inuse():
    mounts, err = [], None
    docker = REQ.get('docker', 'docker')
    try:
        r = subprocess.run([docker, 'ps', '-q'], capture_output=True, text=True, timeout=30)
        if r.returncode != 0:
            err = (r.stderr.strip() or 'docker ps failed')[:300]
        else:
            ids = r.stdout.split()
            if ids:
                r = subprocess.run([docker, 'inspect'] + ids, capture_output=True, text=True, timeout=60)
                if r.returncode != 0:
                    err = (r.stderr.strip() or 'docker inspect failed')[:300]
                else:
                    for c in json.loads(r.stdout):
                        for m in c.get('Mounts') or []:
                            if m.get('Source'):
                                mounts.append({'container': c.get('Name', '').lstrip('/'), 'source': m['Source']})
    except Exception as e:
        err = str(e)[:300]
    folders = REQ.get('folders', [])
    procs = {}
    me = os.getpid()
    for pid in os.listdir('/proc'):
        if not pid.isdigit() or int(pid) == me:
            continue
        seen = set()
        try:
            seen.add(os.readlink('/proc/%s/cwd' % pid))
        except OSError:
            pass
        try:
            for fd in os.listdir('/proc/%s/fd' % pid):
                try:
                    seen.add(os.readlink('/proc/%s/fd/%s' % (pid, fd)))
                except OSError:
                    pass
        except OSError:
            pass
        try:
            with open('/proc/%s/maps' % pid) as f:
                for line in f:
                    i = line.find('/')
                    if i > 0:
                        seen.add(line[i:].strip())
        except OSError:
            pass
        for f in folders:
            if any(s == f or s.startswith(f + '/') for s in seen):
                try:
                    name = open('/proc/%s/comm' % pid).read().strip()
                except OSError:
                    name = '?'
                procs.setdefault(f, []).append('%s (pid %s)' % (name, pid))
    out({'mounts': mounts, 'dockerError': err, 'procs': procs})

# prose and records, not configuration: docs, licenses, changelogs, logs, patches
DOC = re.compile(r'\.(md|rst|log|patch|diff|html)$|^(README|LICENSE|NOTICE|CREDITS|CHANGELOG|AUTHORS)', re.I)
DOC_DIRS = {'docs', 'logs', '.github'}

PATH_RE = re.compile(r'(?<![\w$.])(?<![\w$.]-)((?:~|\$HOME|\$\{HOME\}|/[A-Za-z0-9._+-]+)(?:/[A-Za-z0-9._+-]+)+)')

def generic_paths():
    return {'/', '/home', '/tmp', '/var', '/var/tmp', '/usr', '/opt', '/etc', '/srv', '/mnt', '/data', '/root', HOME,
            HOME + '/models', HOME + '/.cache', HOME + '/.cache/huggingface', HOME + '/.cache/huggingface/hub',
            HOME + '/.local', HOME + '/.config'}

def follow_target(t, generic):
    """a path a recipe names -> a recipe folder to read too (scripts it calls or sources, folders it cd's to);
    only under the home folder, never a model folder or a generic root"""
    p = os.path.normpath(expand(t))
    if not p.startswith(HOME + '/'):
        return None
    if not os.path.exists(p):
        p = os.path.dirname(p)  # a file the recipe writes or builds from a variable: its folder
    if os.path.isfile(p):
        p = os.path.dirname(p)  # a script it calls: read the folder the script lives in
    if p in generic or not os.path.isdir(p) or os.path.islink(p):
        return None
    if os.path.relpath(p, HOME).startswith('.'):
        return None  # dot folders (keys, caches, app state) hold no recipes
    if '/models--' in p or has_weights(p) or is_hf_repo(p):
        return None
    return p

def read_text(fp):
    """the file's lines without whole-line comments (#, //), or None for binaries, docs and big files"""
    if WEIGHT.search(os.path.basename(fp)) or DOC.search(os.path.basename(fp)):
        return None
    try:
        if os.path.getsize(fp) > 4 << 20:
            return None
        with open(fp, 'rb') as f:
            data = f.read()
    except OSError:
        return None
    if b'\0' in data[:8192]:
        return None
    return '\n'.join(l for l in data.decode('utf-8', 'replace').splitlines() if not l.lstrip().startswith(('#', '//')))

def names_in(line, name):
    """the same rule as namesIn() on the SparkMan side: a whole name; a plain word only as a path component"""
    before = '(?<=/)' if re.fullmatch('[A-Za-z]+', name) else r'(?<![A-Za-z0-9_.+])(?<![A-Za-z0-9_.+]-)'
    return re.search(before + re.escape(name) + r'(?![A-Za-z0-9_+-]|\.[A-Za-z0-9])', line) is not None

def grep():
    """per launcher folder: its text files plus the folders its paths lead to (2 hops, up to 20 folders), searched
    for the given names; returns the hits, every path-like token, and the folders followed"""
    pats = [p for p in REQ.get('patterns', []) if p]
    generic = generic_paths()
    hits, bydir, followed, nfiles, truncated = [], {}, {}, 0, []
    cap = REQ.get('maxFiles', 40000)
    for d in REQ['dirs']:
        tokens = bydir.setdefault(d, set())
        top = expand(d)
        if not os.path.isdir(top):
            hits.append({'dir': d, 'missing': True})
            continue
        todo, seen, counts, n = [(top, 0)], [top], {}, 0
        while todo:
            root, hop = todo.pop(0)
            new = set()
            for dp, dns, fns in os.walk(root):
                # model folders hold configs and tokenizers, not recipes: don't read them
                dns[:] = [x for x in dns if x not in SKIP and x not in DOC_DIRS and not os.path.islink(os.path.join(dp, x))
                          and not is_hf_repo(os.path.join(dp, x)) and not has_weights(os.path.join(dp, x))]
                if dp[len(root):].count('/') >= 6:
                    dns[:] = []
                for fn in fns:
                    fp = os.path.join(dp, fn)
                    text = read_text(fp)
                    if text is None:
                        continue
                    nfiles += 1
                    n += 1
                    if n > cap:
                        break
                    for m in PATH_RE.finditer(text):
                        new.add(m.group(1))
                    shown = os.path.relpath(fp, top) if fp.startswith(top + '/') else '~/' + os.path.relpath(fp, HOME) if fp.startswith(HOME + '/') else fp
                    for p in pats:
                        if p in text and counts.get(p, 0) < 5:
                            for line in text.splitlines():
                                if p in line and names_in(line, p):
                                    hits.append({'dir': d, 'file': shown, 'pattern': p, 'line': line.strip()[:300]})
                                    counts[p] = counts.get(p, 0) + 1
                                    break
                if n > cap:
                    break
            tokens |= new
            if n > cap:
                truncated.append(d)  # read only part: the caller can't rule anything out for this launcher
                break
            if hop >= 2:
                continue
            for t in sorted(new):
                f = follow_target(t, generic)
                if f and len(seen) < 20 and not any(f == x or f.startswith(x + '/') for x in seen):
                    seen.append(f)
                    todo.append((f, hop + 1))
        followed[d] = ['~/' + os.path.relpath(x, HOME) for x in seen[1:]]
    out({'hits': hits, 'tokens': {d: sorted(t)[:5000] for d, t in bydir.items()}, 'followed': followed, 'truncated': truncated, 'files': nfiles})

def delete():
    p = REQ['path']
    if not os.path.isdir(p) or os.path.islink(p):
        return out({'ok': False, 'error': 'not a folder'})
    if os.path.exists(os.path.join(p, PIN)):
        return out({'ok': False, 'error': 'pinned'})
    if fingerprint(p) != REQ['fingerprint']:
        return out({'ok': False, 'error': 'changed since the check'})
    before = os.statvfs(p)
    tmp = '%s.sparkman-removing-%d' % (p, int(time.time()))
    os.rename(p, tmp)
    shutil.rmtree(tmp)
    os.sync()
    after = os.statvfs(os.path.dirname(p))
    out({'ok': True, 'freeBefore': before.f_bavail * before.f_frsize, 'freeAfter': after.f_bavail * after.f_frsize})

{'scan': scan, 'hash': hash_files, 'inuse': inuse, 'grep': grep, 'delete': delete}[REQ['cmd']]()
`
