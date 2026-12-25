"""Cheap facts about added code that need no test run. Each fact is (kind, path, line, text)."""

import difflib
import json
import re
import subprocess
import time
from collections import Counter, defaultdict
from pathlib import PurePath

from split import LANGS, close_of, is_test, parse, short

DOCS = re.compile(r'\.(md|mdx|txt|rst|lock|map|svg|snap|csv)$|(^|/)(package-lock\.json|pnpm-lock\.yaml|go\.sum|CHANGELOG[^/]*|LICENSE[^/]*)$|\.min\.\w+$')
ENTRY = re.compile(r'(^|/)(page|layout|route|loading|error|global-error|not-found|template|default|middleware|proxy|instrumentation|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image|setup|manage|wsgi|asgi|settings|urls|admin|models|migrations/.*)\.\w+$|(^|/)(pages|routes|api|migrations|bin|scripts|commands|plugins|hooks/hooks)/|\.config\.\w+$|\.d\.ts$|(^|/)\+(page|layout|server)|(^|/)\.')
CONVENTION = re.compile(r'(main|init|handler|default|setup|teardown|register|activate|deactivate|config|metadata|viewport|revalidate|dynamic|runtime|loader|action|meta|links|headers|middleware|matcher|GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|generate[A-Z]\w+|get(Server|Static)\w+|on[A-Z]\w+|test\w*|Test\w*|Benchmark\w*|Example\w*|__\w+__)$')
WHY = re.compile(r'(?://|/\*|#)\s*(.+)')
ATTEMPT = re.compile(r'parse|JSON|\bURL\(|decode|[sS]torage|\bstat|exists|access\b|\bimport\b|require\(|clipboard|\.play\(|vibrate|PointerCapture|unlink|rmdir|\brm\(|mkdir|kill|close\(|abort|fullscreen|wakeLock', re.I)  # trying is the only way to ask
LITERAL = re.compile(r'(true|false|True|False|null|None|undefined|nil|-?\d[\d_.]*|"[^"]*"|\'[^\']*\')$')
WORD = re.compile(r'[A-Za-z_$][\w$]*')
TOKEN = re.compile(r'[A-Za-z_$][\w$]*|\d[\w.]*|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|`[^`]*`|=>|[=!<>]=+|&&|\|\||\?\?|\?\.|\S')
RESERVED = set('if else elif for while return function const let var def class try catch except finally throw raise new await async in of is not and or None True False null undefined true false this self import from with as lambda yield break continue switch case default do typeof instanceof func fn nil mut pub impl match'.split())


def grep(root, names):
    """Every whole-word appearance of the names in tracked and untracked files: name -> [(path, line)]."""
    found = defaultdict(set)
    names = sorted(names)
    if names:
        done = subprocess.run(['git', '-C', str(root), '-c', 'core.quotepath=off', 'grep', '-Iz', '-n', '-o', '-w', '-F', '--untracked', '--no-color', '-f', '-'], input='\n'.join(names), capture_output=True, text=True, errors='replace')
        for row in done.stdout.split('\n'):
            parts = row.split('\0')
            if len(parts) == 3 and not DOCS.search(parts[0]):
                found[parts[2]].add((parts[0], int(parts[1])))
    return found


def body_of(source, func):
    """Where a function's code starts and ends, past a Python docstring."""
    a, b = func.body
    doc = re.match(r'\s*[rRuU]?("""|\'\'\').*?\1[ \t]*\n?|\s*[rRuU]?(["\'])(?:\\.|(?!\2)[^\\\n])*\2[ \t]*\n', source.text[a:b], re.S) if source.lang == 'py' else None
    return (a + doc.end(), b) if doc and source.text[a + doc.end():b].strip() else (a, b)


class Facts:
    def __init__(self, root, changes, sources):
        self.root, self.changes, self.cache = root, changes, dict(sources)
        self.files = [c for c in changes if c.path in sources]
        self.out, self.notes = [], []
        self.funcs = [(c, f) for c in self.files for f in sources[c.path].funcs if self.is_new(c, f.start, f.end)]
        self.live = [(c, f) for c, f in self.funcs if not is_test(c.path) and not re.search(rf'\b{re.escape(f.name)}\b', c.old or '')]
        # A changed signature counts too, because options are often bolted on to something that already existed.
        self.signed = [(c, f) for c in self.files if not is_test(c.path) for f in c.src.funcs if c.src.line(f.start) in c.new]
        self.exports = [(c, m[1], c.src.starts[n - 1] + m.start(1)) for c in self.files if c.src.lang == 'js' and not is_test(c.path) for n in sorted(c.new)
                        for m in [re.match(r'export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|class|type|interface|enum|function\*?)\s+([\w$]+)', c.src.mask[c.src.starts[n - 1]:c.src.starts[n - 1] + 200])] if m and not re.search(rf'\b{re.escape(m[1])}\b', c.old or '')]
        self.hits = grep(root, {f.name for _, f in self.live + self.signed} | {name for _, name, _ in self.exports} | set(self.bases()))

    def is_new(self, change, start, end):
        s = change.src
        return all(n in change.new for n in range(s.line(start), s.line(max(start, end - 1)) + 1) if re.search(r'\w', s.mask[slice(*s.span(n, n))]))

    def source(self, path):
        if path not in self.cache:
            try:
                self.cache[path] = parse(path, (self.root / path).read_text(encoding='utf-8'))
            except (OSError, UnicodeDecodeError):
                self.cache[path] = None
        return self.cache[path]

    def refs(self, name, lang):
        """[(kind, path, offset)] where kind is def, import, code, string or other. Comments do not count."""
        out = []
        for path, line in sorted(self.hits[name]):
            if PurePath(path).suffix not in LANGS:
                out.append(('other', path, line))
                continue
            if LANGS[PurePath(path).suffix] != lang:
                continue
            s = self.source(path)
            if s is None or line > len(s.starts):
                continue
            a, b = s.span(line, line)
            for m in re.finditer(r'(?<![\w$])' + re.escape(name) + r'(?![\w$])', s.text[a:b]):
                at = a + m.start()
                if s.mask[at] == ' ':
                    continue
                if s.mask[at:at + len(name)] != name:
                    if self.names_it(s, at, name) and not is_test(path):
                        out.append(('string', path, at))
                elif any(f.name == name and f.start <= at and not re.search(r'\W' + re.escape(name) + r'\b|^' + re.escape(name) + r'\b', s.mask[f.start:at]) for f in s.funcs) or re.search(r'\b(class|interface|type|enum|const|let|var|def|func|fn|function\*?)\s+$', s.mask[a:at]):
                    out.append(('def', path, at))
                elif any(i <= at < j and re.match(r'(import|from|use|export\s*[{*])\b|export', s.mask[i:j].lstrip()) for i, j in s.inert):
                    out.append(('import', path, at))
                else:
                    out.append(('code', path, at))
        return out

    @staticmethod
    def names_it(s, at, name):
        """Inside quotes, only the bare name or an interpolation is a use. Prose that mentions it is not."""
        a, b = at, at + len(name)
        while a and s.mask[a - 1] == '_':
            a -= 1
        while b < len(s.mask) and s.mask[b] == '_':
            b += 1
        return s.text[a:b] == name or bool(re.search(r'\{[^}]*$', s.text[a:at]))

    def add(self, kind, path, line, text):
        self.out.append((kind, path, line, text))

    def where(self, path, offset):
        return f'{path}:{self.source(path).line(offset) if PurePath(path).suffix in LANGS else offset}'

    def run(self):
        for step in (self.swallowed, self.unused, self.calls, self.one_implementation, self.copies, self.leftovers, self.dependencies):
            step()
        return self.out

    # ---- errors that vanish

    def swallowed(self):
        for c in self.files:
            if is_test(c.path):
                continue
            s = c.src
            loose = [(m.start() + 1, '', m[1], s.text[max(0, m.start() - 160):m.start()]) for m in re.finditer(r'\.catch\(\s*(?:\(\w*\)|\w+)\s*=>\s*(\{[^{}]*\}|null|undefined)\s*\)', s.text) if s.mask[m.start()] == '.'] if s.lang == 'js' else []
            for at, what, inside, guarded in s.catches + [(at, what, text.strip('{}'), tried) for at, what, text, tried in loose]:
                if s.line(at) not in c.new:
                    continue
                if s.lang == 'py' and what.split('.')[-1] not in ('', 'Exception', 'BaseException'):
                    continue  # a named exception is a decision
                body = re.sub(r'(?m)(//|#).*$|/\*[\s\S]*?\*/', '', inside).strip()
                comment = WHY.search(inside)
                if comment and len(comment[1].split()) >= 4:
                    continue  # somebody gave a reason
                if ATTEMPT.search(guarded.strip().split('\n')[0]) and guarded.strip().count('\n') < 5:
                    continue
                top = max((f.start for f in s.funcs if f.start <= at < f.end), default=at)
                if re.search(r'\b(null|None|undefined|false|empty|never (throws|rejects|raises)|best.effort|ignor\w+)\b', ' '.join(re.findall(r'(?:\*|//|#|""").*', s.text[max(0, top - 400):top] if s.lang != 'py' else s.text[top:top + 400]))):
                    continue  # the function says that it does this
                rest = re.sub(r'(?m)^\s*(console|logger|logging|log|print|self\.log\w*|this\.log\w*)[.\w]*\(.*\);?\s*$', '', body).strip().rstrip(';')
                if rest == body.rstrip(';') and not body:
                    says = 'is empty'
                elif re.fullmatch(r'pass|continue|return|(return\s+)?(None|null|undefined|nil|False|false|0|-1|\[\s*\]|\{\s*\}|""|\'\')', rest):
                    says = f'turns every failure into `{short(rest, 24)}`'
                elif not rest and s.lang != 'py':
                    says = 'only logs, then carries on as if it worked'
                else:
                    continue
                self.add('defensive theatre', c.path, s.line(at), f'catch {says}')

    # ---- who uses it

    def unused(self):
        manifest = ''.join(p.read_text(errors='replace') for p in [self.root / 'package.json', *self.root.glob('*/package.json'), *self.root.glob('*/*/package.json')] if p.is_file() and 'node_modules' not in p.parts)
        seen = set()
        names = [(c, f.name, f.start) for c, f in self.live if not f.method and not f.decorated and not (f.exported and c.src.lang not in ('js', 'py'))] + self.exports
        local, dead, tests = [], [], []
        for c, name, at in names:
            if (c.path, name) in seen or CONVENTION.match(name) or ENTRY.search(c.path) or PurePath(c.path).stem in ('index', 'main', '__init__', '__main__') or re.search(r'[/"]' + re.escape(PurePath(c.path).stem) + r'(\.\w+)?"', manifest):
                continue
            seen.add((c.path, name))
            uses = [r for r in self.refs(name, c.src.lang) if r[0] != 'def']
            if not uses and self.by_path(c, at):
                continue
            line = c.src.line(at)
            if not uses:
                dead.append((c.path, line, name))
            elif all(k != 'other' and is_test(p) for k, p, _ in uses):
                tests.append((c.path, line, name))
            elif all(p == c.path for _, p, _ in uses) and re.match(r'export\s+(async\s+)?(function|const|let|class)', s_line(c.src, at)):
                local.append((c.path, line, name))
        starred = {c.path for c in self.files if c.src.lang == 'js' and self.barrel(c.path)}
        for path, line, name in dead:
            if path not in starred:
                self.add('unused', path, line, f'nothing refers to `{name}`')
        for path, line, name in tests:
            if path not in starred:
                self.add('unused', path, line, f'only tests use `{name}`')
        for path in dict.fromkeys(p for p, _, _ in local if p not in starred):
            mine = [(l, n) for p, l, n in local if p == path]
            self.add('unused', path, mine[0][0], 'exported, but only this file uses ' + ', '.join(f'`{n}`' for _, n in mine[:5]) + (f' and {len(mine) - 5} more' if len(mine) > 5 else ''))

    def by_path(self, c, at):
        """A default export is used under whatever name the importer picks, so look for the file instead."""
        if not re.search(r'export\s+default|module\.exports|export\s*\{[^}]*\bas default', c.src.mask):
            return False
        stem = PurePath(c.path).stem
        return subprocess.run(['git', '-C', str(self.root), 'grep', '-qE', '--untracked', f'''["'/]{re.escape(stem)}(\\.[a-z]+)?["']''', '--', '*.[jt]s', '*.[jt]sx', '*.[mc]js', '*.vue', '*.svelte', '*.astro', '*.html', '*.json', '*.mdx'], capture_output=True).returncode == 0

    def barrel(self, path):
        """`export * from './this-file'` makes everything in it public, so silence says nothing."""
        stem = PurePath(path).stem
        return subprocess.run(['git', '-C', str(self.root), 'grep', '-qE', '--untracked', r'export \* (as [A-Za-z0-9_]+ )?from .*[/"' + "'" + ']' + re.escape(stem) + r'(\.[a-z]+)?["' + "'" + ']'], capture_output=True).returncode == 0

    # ---- how it is called

    def calls(self):
        """Thin helpers with one caller, options nobody sets, options everybody sets the same way."""
        defined = Counter(f.name for s in self.cache.values() if s for f in s.funcs)
        for c, f in self.signed:
            if f.decorated or f.method or CONVENTION.match(f.name) or defined[f.name] > 1:
                continue
            used = [r for r in self.refs(f.name, c.src.lang) if r[0] in ('code', 'string', 'other')]
            sites = [self.site(f.name, p, at) for k, p, at in used if k == 'code']
            if not used or len(sites) != len(used) or None in sites:
                continue  # passed around as a value, or named somewhere we cannot read
            live = [(s, r) for s, r in zip(sites, used) if not is_test(r[1])]
            a, b = body_of(c.src, f)
            inside = c.src.mask[a:b].strip()
            jsx = f.name[:1].isupper()
            if len(live) == 1 and (c, f) in self.live and not jsx and not re.match(r'use[A-Z]', f.name) and len(inside.split('\n')) == 1 and inside.count(';') <= 1 and re.fullmatch(r'(return\s+)?(await\s+)?[\w$.]+\([\w$.,\s]*\);?', inside):
                self.add('premature abstraction', c.path, c.src.line(f.start), f'`{f.name}` only wraps `{short(re.sub("^return ", "", c.src.text[a:b].strip()), 40)}` for one caller, {self.where(live[0][1][1], live[0][1][2])}')
            before = next((g.params for g in parse(c.path, c.old).funcs if g.name == f.name), '') if c.old else ''
            self.options(c, f, sites, [s for s, _ in live], set(WORD.findall(before)))

    def site(self, name, path, at):
        """Arguments at a call: (positional, named, open-ended). None when this is not a plain call."""
        s = self.source(path)
        after = s.mask[at + len(name):]
        gap = len(after) - len(after.lstrip())
        begin = at + len(name) + gap
        if s.mask[begin:begin + 1] == '<' and s.lang == 'js':
            generic = re.compile(r'<[\w\s,.<>\[\]|"\']*>\s*(?=\()').match(s.mask, begin)
            begin = generic.end() if generic else begin
        if s.mask[begin:begin + 1] == '(':
            inner = begin + 1, close_of(s.mask, begin)
            args = [x for x in split_commas(s.text, s.mask, *inner)]
            open_ended = any(x.startswith(('*', '...')) for x in args)
            named = {}
            if s.lang == 'py':
                named = {m[1]: m[2].strip() for x in args for m in [re.match(r'(\w+)\s*=(?!=)(.*)', x, re.S)] if m}
                args = [x for x in args if not re.match(r'\w+\s*=(?!=)', x)]
            return args, named, open_ended
        if s.mask[at - 1:at] == '<' and s.lang == 'js':
            end, depth = begin, 0
            while end < len(s.mask) and (depth or s.mask[end] != '>' or s.mask[end - 1] == '='):
                depth += (s.mask[end] in '{([') - (s.mask[end] in '})]')
                end += 1
            tag = s.text[at + len(name):end]
            keys = {m[1]: m[2] or 'true' for m in re.finditer(r'([\w$-]+)(?:\s*=\s*("[^"]*"|\'[^\']*\'|\{))?', re.sub(r'\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}', '{', tag))}
            if s.mask[end - 1] != '/':
                keys['children'] = '{'
            return ['{}'], {'jsx': keys}, '{...' in tag.replace(' ', '')
        if s.mask[max(0, at - 2):at] == '</':
            return 'closing'
        return None

    def options(self, c, f, sites, live, before):
        sites = [s for s in sites if s != 'closing']
        live = [s for s in live if s != 'closing']
        if not live or any(s[2] for s in sites):
            return
        line = c.src.line(f.start)
        mask = f.params
        params = split_commas(f.params, re.sub(r'"[^"\n]*"|\'[^\'\n]*\'', lambda m: '_' * len(m[0]), mask), 0, len(mask))
        if any(p.startswith(('*args', '**', '...')) or re.match(r'\*\w', p) for p in params):
            return
        never, same, index = [], [], 0
        for p in params:
            if p in ('*', '/'):
                continue
            if p.startswith('{') and c.src.lang == 'js':
                never += self.keys(p, index, sites)
                index += 1
                continue
            m = re.match(r'([\w$]+)\s*(\?)?\s*(?::[^=]*(?:=>[^=]*)?)?(=(?!>)\s*(.*))?$', p, re.S)
            if not m or c.src.lang not in ('py', 'js'):
                index += 1
                continue
            given = [s[1].get(m[1]) if m[1] in s[1] else (s[0][index] if index < len(s[0]) else None) for s in sites]
            if (m[2] or m[3]) and not any(given):
                never.append(m[1])
            values = {v for v in given}
            value = next(iter(values)) if len(values) == 1 else None
            if value and LITERAL.match(value) and len(live) >= (2 if re.match(r'(true|false|null|none|undefined)$', value, re.I) else 3):
                same.append((m[1], f'`{m[1]}` is `{short(value, 20)}`'))
            index += 1
        n = len(live)
        never = [x for x in never if x not in before]
        same = [text for x, text in same if x not in before]
        if never:
            self.add('premature abstraction', c.path, line, f'`{f.name}`: ' + ', '.join(f'`{x}`' for x in never) + f' never passed ({n} caller{"s" * (n != 1)})')
        if same:
            self.add('premature abstraction', c.path, line, f'`{f.name}`: ' + ', '.join(same) + f' at all {n} callers')

    def keys(self, pattern, index, sites):
        """Optional keys of a destructured options object that no caller sets."""
        inner = pattern[1:close_of(pattern, 0)]
        optional = [m[1] for part in split_commas(inner, inner, 0, len(inner)) for m in [re.match(r'([\w$]+)\s*(?::\s*[\w$]+\s*)?=', part)] if m]
        given = set()
        for args, named, _ in sites:
            if 'jsx' in named:
                given |= set(named['jsx'])
            elif index < len(args):
                arg = args[index]
                if not arg.startswith('{') or '...' in arg:
                    return []
                given |= {m[0] for part in split_commas(arg, arg, 1, close_of(arg, 0)) for m in [WORD.match(part.strip('"\' '))] if m}
        return [k for k in optional if k not in given]

    def bases(self):
        """New interfaces, protocols and abstract classes: name -> (change, offset)."""
        return {m[1]: (c, m.start(1)) for c in self.files if not is_test(c.path) for m in re.finditer(r'(?m)^\s*(?:export\s+|public\s+)*(?:interface|protocol|abstract class)\s+(\w+)|^class\s+(?P<py>\w+)\((?:\w+\.)?(?:ABC|Protocol)\b', c.src.mask) if m[1] and c.src.line(m.start(1)) in c.new}

    def one_implementation(self):
        for name, (c, at) in self.bases().items():
            uses = [(p, o) for k, p, o in self.refs(name, c.src.lang) if k in ('code', 'other', 'string')]
            if len(uses) == 1 and PurePath(uses[0][0]).suffix in LANGS:
                s = self.source(uses[0][0])
                if re.search(r'\b(class|struct)\b[^{;]*\b(extends|implements)\b[^{;]*$|\bclass\s+\w+[^{;]*:[^{;]*$', s.mask[max(0, uses[0][1] - 200):uses[0][1]]):
                    self.add('premature abstraction', c.path, c.src.line(at), f'`{name}` has one implementation, {self.where(*uses[0])}, and no other use')

    # ---- helpers that already exist

    def copies(self):
        fresh = []
        for c, f in self.live:
            shape = self.shape(c.src, f)
            if len(shape) >= 12:
                fresh.append((c, f, shape, Counter(zip(shape, shape[1:], shape[2:]))))
        if not fresh:
            return
        kinds = {c.src.lang for c, _, _, _ in fresh}
        listed = subprocess.run(['git', '-C', str(self.root), 'ls-files', '-coz', '--exclude-standard'], capture_output=True, text=True, errors='replace').stdout.split('\0')
        paths = [p for p in dict.fromkeys(listed) if LANGS.get(PurePath(p).suffix) in kinds and not is_test(p) and not DOCS.search(p)]
        homes = {PurePath(c.path).parts[0] for c in self.files}
        paths.sort(key=lambda p: PurePath(p).parts[0] not in homes)
        began, best = time.monotonic(), {}
        for n, path in enumerate(paths):
            if time.monotonic() - began > 10:
                self.notes.append(f'looked for existing copies in {n} of {len(paths)} files (10 s limit)')
                break
            s = self.source(path)
            for g in s.funcs if s and len(s.text) < 400_000 else []:
                shape = self.shape(s, g)
                if len(shape) < 12:
                    continue
                grams = Counter(zip(shape, shape[1:], shape[2:]))
                for i, (c, f, mine, my_grams) in enumerate(fresh):
                    if c.path == path and f.start <= g.start < f.end or not 0.7 < len(mine) / len(shape) < 1.43 or c.src.lang != s.lang:
                        continue
                    if (path, g.start) > (c.path, f.start) and any(c2.path == path and f2.start == g.start for c2, f2, _, _ in fresh):
                        continue  # both are new: report the pair once
                    if 2 * sum((grams & my_grams).values()) / (len(mine) + len(shape) - 4) < 0.6:
                        continue
                    # Short helpers look alike by chance, so below 24 tokens only a true copy counts.
                    ratio = difflib.SequenceMatcher(None, mine, shape, False).ratio() if min(len(mine), len(shape)) >= 24 else float(mine == shape)
                    if ratio >= 0.86 and ratio > best.get(i, (0,))[0]:
                        best[i] = ratio, path, g.start, g.name
        reported = []
        for i, (ratio, path, at, name) in best.items():
            c, f, _, _ = fresh[i]
            if any(c.path == p and a <= f.start < b for p, a, b in reported):
                continue  # inside a function that is itself a copy
            reported.append((c.path, f.start, f.end))
            self.add('duplicate', c.path, c.src.line(f.start), f'`{f.name}` closely matches ({ratio:.0%}) `{name}`, {self.where(path, at)}')

    def shape(self, s, f):
        """Tokens of a function with its own name and locals made anonymous; what it calls and compares stays."""
        a, b = body_of(s, f)
        text = ''.join(' ' if m == ' ' else t for t, m in zip(s.text[a:b], s.mask[a:b])) if s.lang else ''
        whole = f.params + ' ' + text
        local = set(re.findall(r'(?:^|[,({\s])(\w+)\s*(?=[,:=)}?]|$)', f.params)) | set(re.findall(r'\b(?:const|let|var|val|for|as|mut)\s+\(?(\w+)', text)) | set(re.findall(r'(?m)^\s*(\w+)\s*(?::[^=\n]+)?(?:=(?!=)|:=)', text)) | set(re.findall(r'[(,]\s*(\w+)\s*(?=[,)][^;\n]*=>)|\b(\w+)\s*=>', text) and [x for m in re.finditer(r'\(?([\w\s,]+)\)?\s*=>', text) for x in WORD.findall(m[1])])
        tokens = TOKEN.findall(whole)
        return ['f' if t == f.name else 'v' if t in local and t not in RESERVED else t for t in tokens]

    # ---- traces of the writing process

    def leftovers(self):
        for c in self.files:
            s, steps = c.src, []
            for n in sorted(c.new):
                a, b = s.span(n, n)
                if re.match(r'\s*(//|#)\s*(step\s*\d+\b|now,? (we|do|let)\b|as requested\b)', s.text[a:b], re.I) and not s.mask[a:b].strip():
                    steps.append(n)
            if steps:
                self.add('step-marker comment', c.path, steps[0], short(s.text[slice(*s.span(steps[0], steps[0]))]) + (f' and {len(steps) - 1} more' if len(steps) > 1 else ''))
            if is_test(c.path):
                self.empty_tests(c)
                continue
            for m in re.finditer(r'(?m)^[ \t]*(?:const |let |var |val )?([\w$]+)[ \t]*(?::[^=\n]+)?(?::=|=(?!=))[^\n]*\n[ \t]*return[ \t]+\1[ \t]*;?[ \t]*$', s.mask):
                first = s.line(m.start())
                scope = max((f.start for f in s.funcs if f.start <= m.start() < f.end), default=0)
                if first in c.new and first + 1 in c.new and len(re.findall(r'(?<![\w$.])' + re.escape(m[1]) + r'(?![\w$])', s.mask[scope:m.end()])) == 2 and close_of('(' + m[0], 0) >= len(m[0]):
                    self.add('filler variable', c.path, first, f'`{m[1]}` is named only to be returned on the next line')

    def empty_tests(self, c):
        s = c.src
        checks = re.compile(r'\b(assert\w*|expect\w*|should\w*|raises|warns|verify\w*|check\w*|fail\w*|t\.\w+|Assert\w*|XCTAssert\w*|require\.\w+|toMatch\w*|throws|rejects|approx|snapshot)\b', re.I)
        if s.lang == 'py':
            tests = [(f.name, f.start, f.body[0], f.end) for f in s.funcs if f.name.startswith('test')]
        elif s.lang == 'js':
            tests = [(short(s.text[m.end():m.end() + 60].split('\n')[0].split(',')[0], 44), m.start(), m.end(), close_of(s.mask, m.end() - 1)) for m in re.finditer(r'(?m)^\s*(?:it|test)\(', s.mask)]
        else:
            tests = []
        for name, at, a, b in tests:
            line = s.line(at + len(s.mask[at:]) - len(s.mask[at:].lstrip()))
            if line in c.new and s.mask[a:b].strip() and not checks.search(s.mask[a:b]):
                self.add('fake test coverage', c.path, line, f'{name} has no assertion, so it can only fail by crashing')

    # ---- packages

    def dependencies(self):
        for c in self.changes:
            name = PurePath(c.path).name
            if name == 'package.json':
                try:
                    new, old = json.loads(c.text or '{}'), json.loads(c.old or '{}')
                except ValueError:
                    continue
                added = [d for d in new.get('dependencies', {}) if d not in {**old.get('dependencies', {}), **old.get('devDependencies', {}), **old.get('peerDependencies', {})}]
                pattern = '''["']{}(/[^"']*)?["']'''
                modules = {d: d for d in added if not d.startswith('@types/')}
            elif name == 'pyproject.toml' or re.match(r'requirements.*\.txt$', name):
                entry = re.compile(r'^\s*"?([A-Za-z][\w.-]*)(?:\[[^\]]*\])?\s*(?:[<>=~!]=?[^=]|"?,?\s*$|\s*=\s*["{])')
                skip = {'name', 'version', 'python', 'description', 'requires-python', 'readme', 'license'}
                before = {m[1].lower() for l in (c.old or '').split('\n') for m in [entry.match(l)] if m}
                lines = [c.text.split('\n')[n - 1] for n in sorted(c.new) if n <= len(c.text.split('\n'))]
                modules = {m[1]: m[1].lower().replace('-', '_') for l in lines for m in [entry.match(l)] if m and m[1].lower() not in before | skip}
                pattern = r'^[[:space:]]*(import|from)[[:space:]]+{}([^A-Za-z0-9_]|$)'
            else:
                continue
            for package, module in modules.items():
                done = subprocess.run(['git', '-C', str(self.root), 'grep', '-nIE', '--untracked', pattern.replace('{}', re.escape(module)), '--', '.', ':!*package.json', ':!*lock*', ':!*.md'], capture_output=True, text=True, errors='replace').stdout.splitlines()
                files = sorted({row.split(':')[0] for row in done})
                if len(files) == len(done) == 1 and c.old is not None:
                    where, n, row = done[0].split(':', 2)
                    names = set(WORD.findall(re.sub(r'["\'].*', '', row))) - {'import', 'from', 'const', 'type', 'require', 'as', 'await', 'let'}
                    s = self.source(where) if PurePath(where).suffix in LANGS else None
                    if s and names and sum(len(re.findall(rf'(?<![\w$]){re.escape(x)}(?![\w$])', s.mask)) - 1 for x in names) <= 1:
                        self.add('new dependency', c.path, self.line_of(c, package), f'`{package}` is used once, in {where}:{n}')
                elif not files and pattern.startswith('['):
                    self.add('new dependency', c.path, self.line_of(c, package), f'`{package}` is never imported')

    def line_of(self, c, text):
        return next((n for n in sorted(c.new) if text in c.text.split('\n')[n - 1]), 1)


def s_line(s, offset):
    return s.mask[slice(*s.span(s.line(offset), s.line(offset)))]


def split_commas(text, mask, a, b):
    out, depth, start = [], 0, a
    for i in range(a, b):
        ch = mask[i]
        depth += (ch in '([{') - (ch in ')]}')
        if ch == ',' and not depth:
            out.append(text[start:i].strip())
            start = i + 1
    return [x for x in out + [text[start:b].strip()] if x]
