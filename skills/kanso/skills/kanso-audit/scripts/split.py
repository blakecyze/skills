"""Splits source files into removable pieces. Text in, a tree of Nodes out; touches no files.

Python goes through `ast`. Brace languages go through one masking pass (strings and comments blanked,
same length) and a statement splitter. Anything else is left to whole hunks.
"""

import ast
import re
from bisect import bisect_right
from dataclasses import dataclass, field
from pathlib import PurePath

LANGS = {'.py': 'py', '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.mts': 'js', '.cts': 'js', '.tsx': 'js',
         '.go': 'go', '.rs': 'rust', '.java': 'java', '.kt': 'kotlin', '.swift': 'swift', '.dart': 'dart', '.cs': 'cs', '.php': 'php'}
HUNKS_ONLY = {'.rb', '.ex', '.exs', '.lua', '.c', '.cc', '.cpp', '.h', '.hpp', '.m', '.mm', '.scala', '.pl'}
TESTS = re.compile(r'(^|/)(tests?|__tests__|specs?|e2e|testing|fixtures|__mocks__|\w+Tests)/|(^|/)(test_[^/]*|conftest)\.py$|[._-](test|spec|stories|bench)\.\w+$|_test\.\w+$|Tests?\.(swift|java|kt|cs|php)$')
named_tests = set()   # names of files the check command runs, whatever they are called
LOG = re.compile(r'(await\s+)?(self\.|this\.)?_?(console|logger|logging|log|Log|Logger|print|println|eprintln!|println!|debugPrint|NSLog|os_log|warnings|fmt\.Print\w*|debug!|info!|warn!|error!|trace!|tracing::\w+!|error_log|System\.(out|err))\b\s*[.(]|(\w+\s+)*_?(logger|log|LOG|LOGGER)\s*=')


def is_test(path):
    return bool(TESTS.search(path)) or PurePath(path).name in named_tests


@dataclass
class Node:
    kind: str                # function, guard, branch, catch, loop, case, statement
    start: int               # offsets of the text the edit replaces
    end: int
    new: str = ''
    title: str = ''
    at: int = 0              # offset of the first code character, for the line number
    trap: tuple = None       # (offset, text): makes a function fail as soon as it runs
    name: str = ''
    kids: list = field(default_factory=list)


@dataclass
class Func:
    name: str
    start: int
    end: int
    body: tuple
    params: str
    method: bool = False
    exported: bool = False
    decorated: bool = False


@dataclass
class Source:
    path: str
    text: str
    lang: str
    mask: str = ''
    nodes: list = field(default_factory=list)
    funcs: list = field(default_factory=list)
    inert: list = field(default_factory=list)   # (start, end) of imports, types and logging: never a unit
    catches: list = field(default_factory=list)  # (offset, what it catches, body, guarded code)
    problem: str = ''

    def __post_init__(self):
        self.starts = [0] + [m.end() for m in re.finditer('\n', self.text)]

    def line(self, offset):
        return bisect_right(self.starts, offset)

    def span(self, first, last):
        """Offsets of whole lines, 1-based and inclusive."""
        return self.starts[first - 1], self.starts[last] if last < len(self.starts) else len(self.text)


def short(text, n=56):
    text = ' '.join(text.split())
    return text if len(text) <= n else text[:n - 3] + '...'


def parse(path, text):
    lang = LANGS.get(PurePath(path).suffix.lower(), '')
    src = Source(path, text, lang)
    if lang == 'py':
        src.mask = mask_python(text)
        try:
            Python(src).run()
        except (SyntaxError, ValueError, RecursionError) as error:
            src.problem = f'this Python cannot parse it ({short(str(error), 60)})'
    elif lang:
        src.mask = mask_braces(text, lang)
        Braces(src).run()
    else:
        src.mask = text
    return src


# ---------------------------------------------------------------- Python

PY_TOKEN = re.compile(r'#[^\n]*|(?i:\b[rbuft]{1,2})?(\'\'\'|""")(?:\\.|(?!\1).)*\1|(?i:\b[rbuft]{1,2})?(["\'])(?:\\.|(?!\2)[^\\\n])*\2', re.S)


def blank(match):
    s = match[0]
    return ' ' * len(s) if s[0] == '#' or s[:2] in ('//', '/*') else s[0] + '_' * (len(s) - 2) + s[-1]


def mask_python(text):
    return PY_TOKEN.sub(blank, text)


class Python:
    def __init__(self, src):
        self.s = src

    def run(self):
        tree = ast.parse(self.s.text)
        self.s.nodes = self.block(tree.body, None)

    def lines(self, node):
        first = min([node.lineno] + [d.lineno for d in getattr(node, 'decorator_list', [])])
        return first, node.end_lineno

    def title(self, node):
        return short(self.s.text[slice(*self.s.span(node.lineno, node.lineno))])

    def at(self, node):
        return self.s.span(node.lineno, node.lineno)[0] + len(re.match(r'[ \t]*', self.s.text[self.s.span(node.lineno, node.lineno)[0]:])[0])

    def node(self, kind, n, first, last, new=None):
        start, end = self.s.span(first, last)
        pad = re.match(r'[ \t]*', self.s.text[start:])[0]
        return Node(kind, start, end, f'{pad}pass\n' if new is None else new, self.title(n), self.at(n))

    def block(self, body, parent):
        out = []
        for i, n in enumerate(body):
            first, last = self.lines(n)
            shares_line = (i and body[i - 1].end_lineno == first) or (i + 1 < len(body) and body[i + 1].lineno == last) or (parent is not None and getattr(parent, 'lineno', 0) == first)
            made = None if shares_line else self.one(n, first, last, parent)
            if made:
                out.append(made)
        return out

    def one(self, n, first, last, parent):
        s = self.s
        text = s.text[slice(*s.span(n.lineno, last))].strip()
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            return self.function(n, first, last, parent)
        if isinstance(n, ast.ClassDef):
            bases = {getattr(b, 'id', getattr(b, 'attr', '')) for b in n.bases}
            if bases & {'Protocol', 'TypedDict'}:
                s.inert.append(s.span(first, last))
                return None
            made = self.node('class', n, first, last)
            made.name, made.kids = n.name, self.block(n.body, n)
            return made
        constant = isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)
        bare = isinstance(n, ast.AnnAssign) and n.value is None
        dunder = isinstance(n, ast.Assign) and getattr(n.targets[0], 'id', '').startswith('__')
        entry = isinstance(n, ast.If) and re.search(r'__name__|TYPE_CHECKING', self.title(n))
        if isinstance(n, (ast.Import, ast.ImportFrom, ast.Pass, ast.Global, ast.Nonlocal)) or constant or bare or dunder or entry or LOG.match(text):
            s.inert.append(s.span(first, last))
            return None
        if isinstance(n, ast.If):
            leaves = len(n.body) == 1 and isinstance(n.body[0], (ast.Return, ast.Raise, ast.Continue, ast.Break)) and not n.orelse
            made = self.node('guard' if leaves else 'branch', n, first, last)
            made.kids = [] if leaves else self.block(n.body, n) + self.orelse(n)
            return made
        if isinstance(n, ast.Try) or type(n).__name__ == 'TryStar':
            return self.attempt(n, first, last)
        made = self.node('loop' if isinstance(n, (ast.For, ast.AsyncFor, ast.While)) else 'statement', n, first, last)
        for name in ('body', 'orelse'):
            if isinstance(getattr(n, name, None), list):
                made.kids += self.block(getattr(n, name), n)
        for case in getattr(n, 'cases', []):
            top = case.pattern.lineno
            kid = self.node('case', case.pattern, top, case.body[-1].end_lineno, '')
            kid.kids = self.block(case.body, None)
            made.kids.append(kid)
        return made

    def orelse(self, n):
        if not n.orelse:
            return []
        first = n.orelse[0]
        top = self.s.text[slice(*self.s.span(first.lineno, first.lineno))].lstrip()
        if isinstance(first, ast.If) and top.startswith('elif'):
            kid = self.node('branch', first, first.lineno, first.body[-1].end_lineno, '')
            kid.kids = self.block(first.body, first)
            return [kid] + self.orelse(first)
        line = first.lineno
        while line > n.lineno and not re.match(r'\s*else\s*:', self.s.text[self.s.starts[line - 1]:]):
            line -= 1
        kid = self.node('branch', first, line, n.orelse[-1].end_lineno, '')
        kid.title, kid.at = 'else', self.s.starts[line - 1]
        kid.kids = self.block(n.orelse, None if line != first.lineno else first)
        return [kid]

    def attempt(self, n, first, last):
        """Dropping the handlers is the simplification worth testing. Dropping the work inside is not."""
        s, kids = self.s, self.block(n.body, n)
        for h in n.handlers:
            what = ast.unparse(h.type) if h.type else ''
            a, b = s.starts[h.lineno - 1], s.span(1, h.end_lineno)[1]
            s.catches.append((a, what, s.text[a + s.mask[a:b].index(':') + 1:b], s.text[slice(*s.span(n.body[0].lineno, n.body[-1].end_lineno))]))
        made = self.node('statement', n, first, last)
        made.title, made.kids = 'try ' + self.title(n.body[0]), kids
        if n.handlers and n.body[0].lineno > n.lineno:
            keep_from = s.span(n.body[0].lineno, n.body[-1].end_lineno)
            pad = re.match(r'[ \t]*', s.text[s.span(first, first)[0]:])[0]
            tail = ''
            if n.orelse:
                tail += s.text[slice(*s.span(n.orelse[0].lineno, n.orelse[-1].end_lineno))]
            head = f'{pad}if True:\n'
            if n.finalbody:
                head = f'{pad}try:\n'
                tail += f'{pad}finally:\n' + s.text[slice(*s.span(n.finalbody[0].lineno, n.finalbody[-1].end_lineno))]
            made.kids.append(Node('catch', *s.span(first, last), head + s.text[slice(*keep_from)] + tail, 'except ' + (ast.unparse(n.handlers[0].type) if n.handlers[0].type else ''), s.starts[n.handlers[0].lineno - 1]))
        return made

    def function(self, n, first, last, parent):
        s = self.s
        body = n.body[1:] if isinstance(n.body[0], ast.Expr) and isinstance(n.body[0].value, ast.Constant) else n.body
        method = isinstance(parent, ast.ClassDef)
        line_start = s.span(n.lineno, n.lineno)[0]
        open_at = s.mask.index('(', line_start)
        s.funcs.append(Func(n.name, *s.span(first, last), s.span(n.body[0].lineno, last), s.text[open_at + 1:close_of(s.mask, open_at)], method, not n.name.startswith('_') and parent is None, bool(n.decorator_list)))
        trivial = not body or all(isinstance(b, (ast.Pass, ast.Raise)) or isinstance(b, ast.Expr) and isinstance(b.value, ast.Constant) for b in body)
        if trivial:
            s.inert.append(s.span(first, last))
            return None
        made = self.node('function', n, first, last)
        made.name, made.title = n.name, f'function {n.name}'
        if body[0].lineno > n.lineno:
            top = min([body[0].lineno] + [d.lineno for d in getattr(body[0], 'decorator_list', [])])
            start = s.starts[top - 1]
            made.trap = (start, re.match(r'[ \t]*', s.text[start:])[0] + 'raise RuntimeError("earn: this ran")\n')
        made.kids = self.block(body, n)
        if len(body) == 1 and len(made.kids) == 1 and made.kids[0].kind == 'statement' and not made.kids[0].kids:
            made.kids = []  # a one-statement body is already covered by the trap
        return made


def close_of(mask, i):
    depth = 0
    for j in range(i, len(mask)):
        if mask[j] in '([{':
            depth += 1
        elif mask[j] in ')]}':
            depth -= 1
            if not depth:
                return j
    return len(mask)


# ---------------------------------------------------------------- brace languages

CHAR = r"'(?:\\[^\n]{1,8}?|[^\\'\n])'"
COMMENT = r'//[^\n]*|/\*.*?(?:\*/|\Z)'
STRINGS = {
    'go': r'`[^`]*`|"(?:\\.|[^"\\\n])*"|' + CHAR,
    'rust': r'\bb?r(#*)".*?"\1|"(?:\\.|[^"\\])*"|' + CHAR,
    'java': r'""".*?"""|"(?:\\.|[^"\\\n])*"|' + CHAR,
    'kotlin': r'""".*?"""|"(?:\\.|[^"\\\n])*"|' + CHAR,
    'swift': r'#*""".*?"""#*|"(?:\\\((?:[^()\n]|\([^()\n]*\))*\)|\\.|[^"\\\n])*"',
    'dart': r"r?'''.*?'''|" + r'r?""".*?"""|"(?:\\.|[^"\\\n])*"|' + r"'(?:\\.|[^'\\\n])*'",
    'cs': r'\$?@"(?:""|[^"])*"|""".*?"""|"(?:\\.|[^"\\\n])*"|' + CHAR,
    'php': r'"(?:\\.|[^"\\])*"|' + r"'(?:\\.|[^'\\])*'|#(?!\[)[^\n]*",
}
REGEX = re.compile(r'/(?![/*>])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n\[])+/[a-z]*')


def mask_braces(text, lang):
    if lang == 'js':
        return mask_js(text)
    return re.sub(COMMENT + '|' + STRINGS[lang], lambda m: ' ' * len(m[0]) if m[0][0] == '#' and lang == 'php' else re.sub(r'\S', ' ', m[0]) if m[0][:2] in ('//', '/*') else blank(m), text, flags=re.S)


def mask_js(text):
    """Templates nest, a slash may start a regex, and JSX text holds stray quotes, so this one walks."""
    out, i, n, last = list(text), 0, len(text), ''

    def template(j):
        """j is just past a backtick; returns the offset past the closing one."""
        while j < n and text[j] != '`':
            if text[j] == '\\':
                j += 2
            elif text.startswith('${', j):
                j, depth = j + 2, 1
                while j < n and depth:
                    if text[j] == '`':
                        j = template(j + 1)
                        continue
                    if text[j] in '"\'':
                        m = re.compile(r'(["\'])(?:\\.|(?!\1)[^\\\n])*\1').match(text, j)
                        j = m.end() if m else j + 1
                        continue
                    depth += {'{': 1, '}': -1}.get(text[j], 0)
                    j += 1
            else:
                j += 1
        return min(j + 1, n)

    def fill(a, b, char, ends=False):
        for k in range(a + ends, b - ends):
            if char == '_' or text[k] != '\n':
                out[k] = char
    quoted = re.compile(r'(["\'])(?:\\.|(?!\1)[^\\\n])*\1', re.S)
    while i < n:
        c = text[i]
        if c == '/' and text[i + 1:i + 2] in ('/', '*') and not (last == ':' and text[i + 1] == '/' and text[i - 1] == ':'):
            end = text.find('\n', i) if text[i + 1] == '/' else text.find('*/', i + 2) + 2
            end = n if end < i + 2 else end
            fill(i, end, ' ')
        elif c in '"\'' and quoted.match(text, i):
            end = quoted.match(text, i).end()
            fill(i, end, '_', True)
            last = c
        elif c == '`':
            end = template(i + 1)
            fill(i, end, '_', True)
            last = c
        elif c == '/' and (last in '=(,:[!&|?{};+-*%~^\n' or re.search(r'\b(return|typeof|case|in|of)\s*$', text[max(0, i - 12):i])) and REGEX.match(text, i):
            end = REGEX.match(text, i).end()
            fill(i, end, '_', True)
            last = '/'
        else:
            last = last if c.isspace() else c
            end = i + 1
        i = end
    return ''.join(out)


MODS = r'(?:(?:@[\w.]+(?:\([^)]*\))?|#\[[^\]]*\]|export|default|public|private|protected|internal|fileprivate|open|static|final|abstract|override|async|suspend|inline|readonly|pub(?:\([\w ]+\))?|unsafe|const(?=\s+fn)|mutating|virtual|sealed|partial|data|external|declare|lateinit|operator|required|convenience|nonisolated)\s+)*'
ENTRY_POINT = re.compile(r'if\b.*(process\.argv\[1\]|import\.meta\.(main|url)|require\.main)')
INERT = re.compile(MODS + r'(import|package|using\s+[\w.]+\s*;|use\s|mod\s+\w+\s*;|namespace\s+[\w.\\]+\s*;|interface|type\s+\w+|typealias|protocol|trait|annotation|declare|case\s|#if|#else|#endif|<\?php)\b|export\s*(\*|\{|type\b)|<\?php|[\'"`]_*[\'"`];?\s*$|return;?\s*$|break;?\s*$')
CONTAINER = re.compile(MODS + r'(?:class|extension|impl|object|mod|actor|record|namespace|module|companion object|enum class|enum|struct)\b[^=;(]*')
FUNC = {
    'js': re.compile(r'(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)|(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+?)?=\s*(?:async\s*)?(?=function\b|\(|[\w$]+\s*=>|<)'),
    'go': re.compile(r'func\s*(?:\([^)]*\)\s*)?(\w+)'),
    'rust': re.compile(MODS + r'fn\s+(\w+)'),
    'swift': re.compile(MODS + r'(?:func\s+(\w+)|(init)[?!]?\s*\(|var\s+(\w+)\s*:[^={]+(?=\{))'),
    'kotlin': re.compile(MODS + r'fun\s+(?:<[^>]*>\s*)?(?:[\w.<>?]+\.)?(\w+)'),
    'php': re.compile(MODS + r'function\s+&?(\w+)'),
}
MEMBER = re.compile(MODS + r'(?:get\s+|set\s+|\*\s*)?(?:[\w$<>\[\],.?]+\s+)*([#\w$]+)\s*(?:<[^>{(]*>)?\s*\(')
KEYWORD = re.compile(r'(if|for|foreach|while|switch|try|do|else|return|throw|await|yield|new|match|when|guard|defer|loop|select|go|catch|finally|with|using|lock|repeat|unless|assert|typeof|delete|case|default|super|this|let|const|var|val)\b')
TRAPS = {'js': 'throw new Error("earn: this ran");', 'go': 'panic("earn: this ran")', 'rust': 'panic!("earn: this ran");', 'swift': 'fatalError("earn: this ran")', 'dart': "if (true) throw 'earn: this ran';",
         'java': 'if (true) throw new RuntimeException("earn: this ran");', 'kotlin': 'if (true) throw RuntimeException("earn: this ran")', 'cs': 'if (true) throw new System.Exception("earn: this ran");', 'php': 'throw new \\Exception("earn: this ran");'}
STRICT = {'java', 'dart', 'cs', 'php', 'rust'}
LEAVES = re.compile(r'(return|throw|continue|break|panic|raise|fatalError|die|exit)\b')
CONTINUES = re.compile(r'\.(?!\.)|\?|:|&&|\|\||[+*/%=|&,)\]<>{]|-(?!-)|(else|catch|finally|instanceof|in|as|is|where|satisfies|extends|implements)\b')


class Braces:
    def __init__(self, src):
        self.s, self.m, self.lang = src, src.mask, src.lang
        self.pair, self.opener, self.outer, stack = {}, {}, {}, []
        for match in re.finditer(r'[()\[\]{}]', self.m):
            c, i = match[0], match.start()
            if c in '([{':
                self.outer[i] = stack[-1] if stack else -1
                stack.append(i)
            else:
                want = '([{'[')]}'.index(c)]
                if any(self.m[j] == want for j in stack[-6:]):
                    while self.m[stack[-1]] != want:
                        stack.pop()
                    self.opener[i] = stack[-1]
                    self.pair[stack.pop()] = i

    def run(self):
        self.s.nodes = self.block(0, len(self.m), 'top')

    # ---- finding statements

    def skip(self, i, end):
        while i < end and (self.m[i].isspace() or self.m[i] == ';'):
            i += 1
        return i

    def statements(self, start, end):
        i = self.skip(start, end)
        while i < end:
            stop = self.statement_end(i, end)
            yield i, stop
            i = self.skip(max(stop, i + 1), end)

    def statement_end(self, start, end):
        i, m = start, self.m
        while i < end:
            c = m[i]
            if c in '([{' and i in self.pair:
                i = self.pair[i] + 1
                continue
            if c == ';':
                return i + 1
            if c == '\n' and self.finished(start, i, end):
                return i
            i += 1
        return len(m[:end].rstrip()) if start < len(m[:end].rstrip()) else end

    def finished(self, start, i, end):
        done = self.m[start:i].rstrip()
        after = self.m[i:min(end, i + 400)].lstrip()
        if re.match(r'(else|catch|finally|on\s+\w+)\b', after) and done.endswith('}') or done.startswith('do') and after.startswith('while'):
            return False
        if self.lang in STRICT:
            return done.endswith('}') and not re.match(r'[.,;)?]', after) or self.lang == 'php' and done.startswith('<?php')
        if CONTINUES.match(after) or re.search(r'(=>|[,(\[{=+*/%&|<:.~^]|(?<!-)-|\belse|\breturn(?=\s*\())$', done):
            return False
        if re.fullmatch(r'(@[\w.]+(\(.*\))?\s*)+', done, re.S):
            return False
        head = re.match(r'(?:\}?\s*else\s+)?(if|for|while)\s*\(', done)
        return not (head and self.lang == 'js' and self.pair.get(start + head.end() - 1) == start + len(done) - 1)

    # ---- turning statements into nodes

    def whole_lines(self, a, b):
        """Widens to whole lines, taking the comment directly above. None when the lines hold other code too."""
        first, last = self.s.line(a), self.s.line(max(a, b - 1))
        start, end = self.s.span(first, last)
        if self.m[start:a].strip() or self.m[b:end].strip():
            return None
        while first > 1:
            above = slice(*self.s.span(first - 1, first - 1))
            if self.m[above].strip() or not self.s.text[above].strip():
                break
            first -= 1
        return self.s.span(first, last)

    def block(self, start, end, where):
        out = []
        for a, b in self.statements(start, end):
            made = self.one(a, b, where)
            if made:
                out.append(made)
        return out

    def one(self, a, b, where):
        s, text = self.s, self.m[a:b]
        lines = self.whole_lines(a, b)
        if CONTAINER.match(text) and '{' in text:
            head = CONTAINER.match(text)
            if 'cfg(test)' in head[0] or re.search(r'\b(enum|struct)\b', head[0]) and self.lang in ('js', 'rust', 'cs', 'go'):
                s.inert.append((a, b))
                return None
            brace = a + text.index('{')
            if brace in self.pair and lines:
                made = Node('class', *lines, '', short(s.text[a:brace]), a)
                made.kids = self.block(brace + 1, self.pair[brace], 'class')
                return made
        if INERT.match(text) or LOG.match(s.text[a:b]) or ENTRY_POINT.match(s.text[a:b]) or not lines:
            s.inert.append((a, b))
            return None
        func = self.function(a, b, where, lines)
        if func is not None:
            return func or None
        if where == 'class' and ('=' not in text or self.lang not in ('js', 'php')):
            s.inert.append((a, b))   # a field declaration
            return None
        made = Node('statement', *lines, '', short(s.text[a:b].split('\n')[0]), a)
        word = re.match(r'\w*', text)[0]
        if word == 'if':
            return self.branch(made, a, b)
        if word == ('do' if self.lang == 'swift' else 'try'):
            return self.attempt(made, a, b)
        if word == 'guard':
            made.kind = 'guard'
            return made
        if word in ('switch', 'select'):
            brace = text.find('{')
            if brace >= 0 and a + brace in self.pair:
                made.kind, made.kids = 'branch', self.cases(a + brace + 1, self.pair[a + brace])
            return made
        if word in ('for', 'while', 'loop', 'repeat', 'foreach'):
            made.kind = 'loop'
        for brace in self.code_blocks(a, b):
            made.kids += self.block(self.inside(brace), self.pair[brace], 'code')
        return made

    def inside(self, brace):
        """Past the opening brace, and past closure parameters such as `{ item in`."""
        head = re.compile(r'\{[^\n{}]*?(\bin|->)[ \t]*\n').match(self.m, brace) if self.lang in ('swift', 'kotlin') else None
        return head.end() - 1 if head else brace + 1

    def code_blocks(self, a, b):
        """Opening braces of the outermost code blocks in a statement, leaving out object literals."""
        i = a
        while i < b:
            if self.m[i] == '{' and i in self.pair:
                if self.is_code(a, i):
                    yield i
                    i = self.pair[i]
            i += 1

    def is_code(self, a, i):
        before = self.m[max(a, i - 200):i].rstrip()
        if re.search(r'(=>|\b(else|do|try|catch|finally|loop|unsafe|defer|repeat))$', before):
            return True
        if self.lang in ('java', 'kotlin', 'swift') and before.endswith('->'):
            return True
        if self.lang == 'go':
            return bool(re.search(r'\bfunc\s*\([^{}]*$', before)) or bool(re.match(r'(for|if|switch)\b', self.m[a:i]) and self.top_level(a, i))
        if self.lang in ('swift', 'kotlin'):
            return bool(re.search(r'[\w)>]$', before)) and not re.search(r'\bstruct\b', before)
        if self.lang == 'rust':
            return bool(re.search(r'\|$', before)) or bool(re.match(r'(for|if|while)\b', self.m[a:i]) and self.top_level(a, i))
        return before.endswith(')')

    def top_level(self, a, i):
        return self.outer.get(i, -1) < a

    def function(self, a, b, where, lines):
        """A Node, False for a declaration without a body worth testing, None when this is not a function."""
        s, text = self.s, self.m[a:b]
        pattern = FUNC.get(self.lang)
        match = pattern.match(text) if pattern else None
        member = where == 'class' and self.lang in ('js', 'java', 'dart', 'cs')
        if not match and (member or self.lang in ('java', 'dart', 'cs') and where == 'top'):
            match = None if KEYWORD.match(text) else MEMBER.match(text)
        if not match:
            return None
        name = next((g for g in match.groups() if g), '')
        tail = a + len(text.rstrip('; \n'))
        brace = self.opener.get(tail - 1, -1)
        brace = brace if brace > a and self.m[brace] == '{' else None
        paren = self.m.find('(', a + match.end() - match[0].endswith('('), b)
        arrow = -1
        if self.lang == 'js' and match[0].rstrip().endswith(('=', 'async')):
            rest = a + match.end()
            if not self.m.startswith('function', rest):
                after = self.pair.get(paren, b) if self.m[rest] in '(<' else rest
                found = re.compile(r'[)\w$]+\s*(:[^;]*?)?=>').match(self.m, after)
                if not found:
                    return None   # an ordinary value in brackets
                arrow = found.end()
                paren = paren if self.m[rest] in '(<' else -1
                if brace is not None and self.m[arrow:brace].strip():
                    brace = None   # the body is an expression that happens to end in a brace
        params = s.text[paren + 1:self.pair[paren]] if paren in self.pair and (brace is None or paren < brace) else ''
        exported = bool(re.match(r'export\b|pub\b|public\b', text)) or self.lang == 'go' and name[:1].isupper()
        body_at = brace + 1 if brace is not None else max(arrow, a)
        s.funcs.append(Func(name, a, b, (body_at, tail - (brace is not None)), params, where == 'class' or self.lang == 'go' and bool(re.match(r'func\s*\(', text)), exported, text[0] in '@#'))
        made = Node('function', *lines, '', f'function {name}', a, name=name)
        if brace is None:
            if arrow < 0:
                s.inert.append((a, b))
                return False   # abstract, overload or expression body
            return made
        if not self.m[brace + 1:self.pair[brace]].strip():
            s.inert.append((a, b))
            return False
        if name not in ('constructor', 'init'):  # `super()` must come first in some of these
            made.trap = (brace + 1, ' ' + TRAPS[self.lang] + ('' if s.text[brace + 1:brace + 2] == '\n' else '\n'))
        made.kids = self.block(brace + 1, self.pair[brace], 'code')
        if len(made.kids) == 1 and made.kids[0].kind == 'statement' and not made.kids[0].kids:
            made.kids = []
        return made

    def branch(self, made, a, b):
        """if, else if, else. Each later arm can go on its own."""
        kids, i, previous = [], a, None
        for brace in [o for o in self.code_blocks(a, b) if self.top_level(a, o)]:
            close = self.pair[brace] + 1
            body = self.block(brace + 1, close - 1, 'code')
            if previous is None:
                kids += body
            else:
                at = previous + len(self.m[previous:]) - len(self.m[previous:].lstrip())
                kids.append(Node('branch', previous, close, '', short(self.s.text[at:brace]), at, kids=body))
            previous = close
        only = self.m[a:b].count('{') <= 1 and not re.search(r'\belse\b', self.m[a:b])
        inner = [t for t in self.statements(previous and self.m.index('{', a) + 1 or b, previous - 1 if previous else b)] if only and previous else []
        one_line = re.match(r'if\s*\(', self.m[a:b]) and not previous and (a + self.m[a:b].index('(')) in self.pair and self.m[self.pair[a + self.m[a:b].index('(')] + 1:b].strip()
        leaves = only and (len(inner) == 1 and LEAVES.match(self.m[inner[0][0]:]) or one_line and LEAVES.match(one_line))
        made.kind = 'guard' if leaves else 'branch'
        made.kids = [] if leaves else kids
        return made

    def cases(self, start, end):
        labels, i = [], start
        for a, b in [(m.start(1), m.end()) for m in re.finditer(r'\n[ \t]*((?:case\b[^\n]*?|default\s*):)', self.m[:end]) if m.start() >= start - 1]:
            if self.top_level(start, a):
                labels.append((a, b))
        out, first = [], None
        for (a, b), after in zip(labels, [l[0] for l in labels[1:]] + [end]):
            first = a if first is None else first
            if not self.m[b:after].strip():
                continue   # falls through to the next label
            a, first = first, None
            tail = b + len(self.m[b:after].rstrip())
            lines = self.whole_lines(a, tail)
            if lines:
                out.append(Node('case', *lines, '', short(self.s.text[a:b]), a, kids=self.block(b, after, 'code')))
        return out

    def attempt(self, made, a, b):
        s, blocks = self.s, [o for o in self.code_blocks(a, b) if self.top_level(a, o)]
        kids, catch_from, catch_to, finally_at = [], None, None, None
        for n, brace in enumerate(blocks):
            close = self.pair[brace]
            if n == 0:
                kids = self.block(brace + 1, close, 'code')
                first_close = close
                continue
            head = self.m[self.pair[blocks[n - 1]] + 1:brace]
            if 'finally' in head:
                finally_at = self.pair[blocks[n - 1]] + 1
                continue
            catch_from, catch_to = catch_from or self.pair[blocks[n - 1]] + 1, close + 1
            at = self.pair[blocks[n - 1]] + 1 + len(head) - len(head.lstrip())
            s.catches.append((at, head.strip(), s.text[brace + 1:close], s.text[blocks[0] + 1:first_close]))
        if blocks:
            made.title = short('try ' + s.text[blocks[0] + 1:first_close].strip().split('\n')[0])
        made.kids = kids
        if catch_from and self.lang not in ('swift', 'kotlin'):
            at = s.catches[-1][0] if len(blocks) == 2 else catch_from
            keep = 'try' if finally_at else ''
            kept = s.text[a + 3:catch_from] if not keep else s.text[a:catch_from]
            made.kids = kids + [Node('catch', a, catch_to, kept.lstrip(), short(s.text[at:].split('{')[0]), at)]
        return made
