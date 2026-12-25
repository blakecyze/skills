"""Decides which small bugs to plant in a source file. Pure text in, list of Mutant out; touches no files.

Python goes through `ast`. Everything else goes through one tokeniser that knows each language's strings,
comments, interpolation, regex literals and JSX, plus just enough structure to tell a type from a value.
"""

import ast
import re
from bisect import bisect_right
from dataclasses import dataclass

LANGS = {
    '.py': 'py', '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'ts',
    '.dart': 'dart', '.swift': 'swift', '.go': 'go', '.rs': 'rust', '.kt': 'kotlin', '.java': 'java', '.rb': 'ruby', '.php': 'php',
}
COMPILED = {'go', 'rust', 'java', 'kotlin', 'swift'}


@dataclass
class Func:
    name: str
    start: int
    end: int
    probe: tuple = None  # (start, end, text): makes the function throw as soon as it is called


@dataclass
class Mutant:
    start: int
    end: int
    new: str
    op: str
    hint: str
    rank: int
    line: int = 0
    func: Func = None

    def apply(self, src):
        return src[:self.start] + self.new + src[self.end:]


# ---------------------------------------------------------------- noise filters

LOG = re.compile(r'^(console|logger|logging|log|_log|_logger|Log|Logger|os_log|NSLog|print|println|eprintln|debugPrint|puts|warn|error_log|var_dump|fmt|debug|trace|info|tracing|System)$')
STYLE = re.compile(r'(width|height|padding|margin|radius|opacity|z_?index|duration|delay|timeout|interval|gap|font_?size|weight|spacing|stroke|blur|elevation|debounce|throttle|indent|_ms|(?-i:Ms))$', re.I)
TIMERS = re.compile(r'^(setTimeout|setInterval|sleep|delay|debounce|throttle|wait|Duration|EdgeInsets|SizedBox|BorderRadius|stringify|padding|frame|usleep|dumps|asyncAfter)$')
ERRORS = re.compile(r'(Error|Exception|Fail|Failure|panic|fatalError|precondition|assert|invariant|expect|bail|anyhow|raise|require|check)$')
SWAPS = {'min': 'max', 'max': 'min', 'floor': 'ceil', 'ceil': 'floor', 'some': 'every', 'every': 'some', 'any': 'all', 'all': 'any'}
FLIP = {'<': '<=', '<=': '<', '>': '>=', '>=': '>', '==': '!=', '!=': '==', '===': '!==', '!==': '===', 'is': 'is not', 'is not': 'is', 'in': 'not in', 'not in': 'in'}
MATHS = {'+': '-', '-': '+', '*': '/', '/': '*', '%': '*', '//': '*', '+=': '-=', '-=': '+=', '*=': '/=', '/=': '*='}


# Dropping a store to one of these seldom shows: caches, timer handles, looks. Constructors are left out because every use would crash.
IDLE = re.compile(r'cache|memo|timer|displayName|className|\bstyle\b', re.I)
BUILDS = {'__init__', '__new__', '__post_init__', '__construct', 'constructor', 'init', 'initialize', 'initState', 'setUp'}
TEARDOWN = re.compile(r'^(_*(close|dispose|destroy|teardown|tear_down|shutdown|clean_?up|del|exit|aexit)_*|deinit|tearDown|componentWillUnmount|disconnectedCallback|onDestroy|ngOnDestroy)$', re.I)
NOTHING = {'None', 'null', 'nil', 'undefined'}
TRIMS = {'strip', 'lstrip', 'rstrip', 'trim', 'trimStart', 'trimEnd', 'trimLeft', 'trimRight', 'trim_start', 'trim_end', 'stripLeading', 'stripTrailing', 'trimmingCharacters', 'chomp', 'TrimSpace', 'ltrim', 'rtrim'}
CASES = {'lower', 'upper', 'casefold', 'toLowerCase', 'toUpperCase', 'toLocaleLowerCase', 'toLocaleUpperCase', 'lowercase', 'uppercase', 'lowercased', 'uppercased', 'to_lowercase', 'to_uppercase',
         'to_ascii_lowercase', 'to_ascii_uppercase', 'downcase', 'upcase', 'ToLower', 'ToUpper', 'strtolower', 'strtoupper', 'mb_strtolower', 'mb_strtoupper'}
TIDIES = {  # method names per language; Go and PHP call functions instead
    'py': 'strip lstrip rstrip lower upper casefold', 'js': 'trim trimStart trimEnd trimLeft trimRight toLowerCase toUpperCase toLocaleLowerCase toLocaleUpperCase',
    'dart': 'trim trimLeft trimRight toLowerCase toUpperCase', 'java': 'trim strip stripLeading stripTrailing toLowerCase toUpperCase', 'kotlin': 'trim trimStart trimEnd lowercase uppercase',
    'swift': 'trimmingCharacters lowercased uppercased', 'rust': 'trim trim_start trim_end to_lowercase to_uppercase to_ascii_lowercase to_ascii_uppercase', 'ruby': 'strip lstrip rstrip chomp downcase upcase',
    'go': 'TrimSpace ToLower ToUpper', 'php': 'trim ltrim rtrim strtolower strtoupper mb_strtolower mb_strtoupper',
}
TIDIES = {k: set(v.split()) for k, v in {**TIDIES, 'ts': TIDIES['js']}.items()}


def tidy_hint(name, value):
    return HINT['space' if name in TRIMS else 'case'].format(short(value, 40))


def redundant(name, after, caller):
    """The next step ignores the difference anyway: `int(s.strip())`, `s.strip().split()`, `s.lower().title()`."""
    if name in TRIMS:
        return caller in ('int', 'float', 'Decimal', 'Number', 'parseInt', 'parseFloat', 'BigInt') or after in ('split', 'to_i', 'to_f', 'isBlank')
    return after in CASES | {'title', 'capitalize'}


def short(text, n=48):
    text = ' '.join(text.split())
    return text if len(text) <= n else text[:n - 1] + '…'


def compare_hint(op, a, b):
    a, b = short(a, 40), short(b, 40)
    if op in ('<', '<=', '>', '>='):
        return f'assert the outcome when `{a}` is exactly `{b}`'
    if op in ('in', 'not in'):
        return f'one case where `{b}` holds `{a}` and one where it does not, asserting each outcome'
    return f'one case where `{a}` matches `{b}` and one where it does not, asserting each outcome'


def number_hint(other, text):
    return f'assert the outcomes when `{short(other, 40)}` is {text} and when it is {bump(text)}'


def logic_hint(a, b):
    return f'a case where only one of `{short(a, 36)}` and `{short(b, 36)}` holds'


HINT = {
    'negate': 'one case for each side of `{}`, asserting what differs between them',
    'number': 'assert the exact value it leads to, not only its type or that it exists',
    'maths': 'assert the exact value, with inputs that tell the two operators apart',
    'return': 'assert on what {} returns',
    'empty': 'assert what {} changes: the visible effect, not that it ran',
    'call': 'assert the effect of `{}`: what would a user or caller miss without it?',
    'state': 'assert what `{}` holds afterwards, starting from a different value',
    'space': 'give `{}` stray characters at its ends and assert the outcome',
    'case': 'give `{}` in the other letter case and assert the outcome',
    'throw': 'feed it the bad input and assert that it fails, with this error',
    'bool': 'assert the behaviour this `{}` switches on or off',
    'text': 'assert the exact text or the branch that depends on it',
    'list': 'assert the contents, not only that a list came back',
    'await': 'make `{}` slow or make it reject, then assert the order or the outcome',
    'catch': 'make the guarded call fail and assert what the caller or user gets',
    'swap': 'assert with inputs where `{}` and `{}` give different answers',
}


def bump(text):
    """A number literal, plus one. None when the literal is not a plain decimal."""
    m = re.fullmatch(r'(\d[\d_]*)(\.\d+)?([a-zA-Z]\w*)?', text)
    if not m or re.match(r'0[xXbBoO\d]', text) or (m[3] and re.match(r'[eE]\d', m[3])):
        return None
    return f'{int(m[1].replace("_", "")) + 1}{m[2] or ""}{m[3] or ""}'


# ---------------------------------------------------------------- Python

def plant_python(src):
    mark = src.startswith('\ufeff')
    tree = ast.parse(src[mark:])
    raw = src[mark:].split('\n')
    starts, total = [], int(mark)
    for text in raw:
        starts.append(total)
        total += len(text) + 1

    def at(line, col):
        text = raw[line - 1]
        return starts[line - 1] + (col if text.isascii() else len(text.encode()[:col].decode()))
    span = lambda n: (at(n.lineno, n.col_offset), at(n.end_lineno, n.end_col_offset))
    text = lambda n: src[slice(*span(n))]
    out, funcs = [], []

    def add(start, end, new, op, hint, rank):
        out.append(Mutant(start, end, new, op, hint, rank))

    def between(a, b, pattern):
        """Finds an operator in the gap between two nodes, ignoring comments."""
        s, e = span(a)[1], span(b)[0]
        gap = re.sub(r'#[^\n]*', lambda m: ' ' * len(m[0]), src[s:e])
        m = re.search(pattern, gap)
        return (s + m.start(), s + m.end()) if m else None

    def callee(n):
        f = n.func
        return f.attr if isinstance(f, ast.Attribute) else getattr(f, 'id', '')

    def is_log(n):
        if isinstance(n, ast.Expr):
            n = n.value
        if not isinstance(n, ast.Call):
            return False
        root = n.func
        while isinstance(root, ast.Attribute):
            if LOG.match(root.attr) and isinstance(root.value, ast.Name) and root.value.id == 'self':
                return True
            root = root.value
        return bool(LOG.match(getattr(root, 'id', '')))

    OPS = {ast.Lt: '<', ast.LtE: '<=', ast.Gt: '>', ast.GtE: '>=', ast.Eq: '==', ast.NotEq: '!=', ast.Is: 'is', ast.IsNot: 'is not', ast.In: 'in', ast.NotIn: 'not in',
           ast.Add: '+', ast.Sub: '-', ast.Mult: '*', ast.Div: '/', ast.FloorDiv: '//', ast.Mod: '%'}

    def same_at_boundary(n, parent):
        """`a if a < b else b` and `if x > best: best = x` give the same answer either way at the boundary."""
        pair = {ast.dump(n.left), ast.dump(n.comparators[0])}
        load = lambda x: ast.dump(x).replace('Store()', 'Load()')
        if isinstance(parent, ast.IfExp):
            return {load(parent.body), load(parent.orelse)} == pair
        if isinstance(parent, ast.If) and len(parent.body) == 1 and not parent.orelse and isinstance(parent.body[0], ast.Assign):
            return {load(parent.body[0].targets[0]), load(parent.body[0].value)} == pair
        return False

    def has_op(n):
        return isinstance(n, (ast.Compare, ast.BoolOp)) or (isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not)) or (isinstance(n, ast.Constant))

    def own(fn, kinds):
        """Nodes of these kinds that belong to fn itself, not to functions inside it."""
        todo, found = list(fn.body), []
        while todo:
            n = todo.pop()
            if isinstance(n, kinds):
                found.append(n)
            if not isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
                todo.extend(ast.iter_child_nodes(n))
        return found

    def state_change(n):
        """`self.coupon = None`, `self.items[sku] = 3` and `del self.items[sku]`, inside a function."""
        targets = n.targets if isinstance(n, (ast.Assign, ast.Delete)) else [n.target]
        if len(targets) != 1 or not isinstance(targets[0], (ast.Attribute, ast.Subscript)):
            return
        root, name, inside = targets[0], text(targets[0]), [f.name for f in funcs if f.start <= span(n)[0] < f.end]
        while isinstance(root, (ast.Attribute, ast.Subscript, ast.Call)):
            root = root.func if isinstance(root, ast.Call) else root.value
        if not inside or inside[-1] in BUILDS or IDLE.search(name) or STYLE.search(name) or LOG.match(getattr(root, 'id', '')):
            return
        if TEARDOWN.match(inside[-1]) and not isinstance(n, ast.Delete) and text(n.value) in NOTHING:
            return
        add(*span(n), 'pass', 'drop state change', HINT['state'].format(short(name, 40)), 1)

    def visit(n, parent, quiet):
        """quiet: inside log arguments, error messages or timer arguments, where literals are noise."""
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            body = n.body[1:] if ast.get_docstring(n, clean=False) is not None else n.body
            if body:
                s = span(body[0])[0]
                if isinstance(body[0], (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and body[0].decorator_list:
                    s = at(body[0].decorator_list[0].lineno, body[0].decorator_list[0].col_offset - 1)
                col = body[0].col_offset
                sep = '; ' if body[0].lineno == n.lineno else '\n' + raw[body[0].lineno - 1][:col]
                fn = Func(n.name, span(n)[0], span(n)[1], (s, s, f'raise RuntimeError("litmus probe"){sep}'))
                funcs.append(fn)
                trivial = all(isinstance(b, (ast.Pass, ast.Return, ast.Raise)) or is_log(b) or (isinstance(b, ast.Expr) and isinstance(b.value, ast.Constant)) for b in body)
                if not trivial and n.name != '__init__' and not own(n, (ast.Yield, ast.YieldFrom)) and not any(r.value for r in own(n, ast.Return)):
                    add(s, s, f'return{sep}', 'return early', HINT['empty'].format(f'`{n.name}`'), 2)
            for child in [*n.args.defaults, *[d for d in n.args.kw_defaults if d], *n.body]:
                visit(child, n, quiet)
            return
        if isinstance(n, (ast.Import, ast.ImportFrom, ast.Global, ast.Nonlocal)):
            return
        if isinstance(n, ast.If) and re.search(r'TYPE_CHECKING|__name__|version_info|sys\.platform|os\.name', text(n.test)):
            return
        if isinstance(n, ast.ExceptHandler) and n.type and re.search(r'ImportError|ModuleNotFoundError', text(n.type)):
            return
        if isinstance(n, ast.ClassDef):
            for child in n.body:
                visit(child, n, quiet)
            return
        if isinstance(n, ast.AnnAssign):
            if n.value:
                state_change(n)
                visit(n.value, n, quiet or bool(STYLE.search(text(n.target))))
            return
        if isinstance(n, ast.Assign) and any(re.fullmatch(r'__\w+__', text(t)) for t in n.targets):
            return
        if isinstance(n, ast.JoinedStr):
            return  # positions inside f-strings are unreliable before Python 3.12
        if isinstance(n, (ast.Assign, ast.Delete)):
            state_change(n)

        if isinstance(n, ast.Compare):
            left = n.left
            for op, right in zip(n.ops, n.comparators):
                sign = OPS[type(op)]
                where = between(left, right, re.escape(sign).replace(r'\ ', r'\s+') if sign[0] in '<>=!' else r'\b' + sign.replace(' ', r'\s+') + r'\b')
                if where and not (sign in '<=>=' and sign[0] in '<>' and len(n.ops) == 1 and same_at_boundary(n, parent)):
                    add(*where, FLIP[sign], 'boundary' if sign[0] in '<>' else 'flip comparison', compare_hint(sign, text(left), text(right)), 0 if sign[0] in '<>' else 1)
                left = right
        elif isinstance(n, ast.BoolOp):
            word, other = ('and', 'or') if isinstance(n.op, ast.And) else ('or', 'and')
            for a, b in zip(n.values, n.values[1:]):
                where = between(a, b, rf'\b{word}\b')
                if where:
                    add(*where, other, 'swap and/or', logic_hint(text(a), text(b)), 1)
        elif isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not):
            add(span(n)[0], span(n.operand)[0] if src[span(n)[0]:span(n.operand)[0]].count('(') == 0 else span(n)[0] + 3, '', 'drop not', HINT['negate'].format(short(text(n.operand))), 1)
        elif isinstance(n, (ast.If, ast.IfExp)) and not has_op(n.test):
            s, e = span(n.test)
            add(s, e, f'(not ({src[s:e]}))', 'negate condition', HINT['negate'].format(short(src[s:e])), 1)
        elif isinstance(n, ast.BinOp) and type(n.op) in OPS:
            sign = OPS[type(n.op)]
            stringy = any(isinstance(x, (ast.JoinedStr, ast.List, ast.Tuple)) or (isinstance(x, ast.Constant) and isinstance(x.value, (str, bytes))) for x in (n.left, n.right))
            where = between(n.left, n.right, re.escape(sign))
            if where and not stringy and not quiet:
                add(*where, MATHS[sign], 'swap maths', HINT['maths'], 1)
        elif isinstance(n, ast.AugAssign) and type(n.op) in OPS and OPS[type(n.op)] + '=' in MATHS:
            sign = OPS[type(n.op)] + '='
            where = between(n.target, n.value, re.escape(sign))
            if where and not isinstance(n.value, (ast.JoinedStr, ast.List)) and not (isinstance(n.value, ast.Constant) and isinstance(n.value.value, str)):
                add(*where, MATHS[sign], 'swap maths', HINT['maths'], 1)
        elif isinstance(n, ast.Return) and n.value and not isinstance(n.value, ast.Constant):
            add(*span(n.value), 'None', 'drop return value', HINT['return'].format(f'`{funcs_at(span(n)[0])}`'), 2)
        elif isinstance(n, ast.Raise) and not isinstance(parent, ast.ExceptHandler):
            add(*span(n), 'pass', 'remove raise', HINT['throw'], 1)
        elif isinstance(n, ast.ExceptHandler) and not all(isinstance(b, ast.Pass) or is_log(b) for b in n.body):
            add(span(n.body[0])[0], span(n.body[-1])[1], 'pass', 'empty except body', HINT['catch'], 1)
        elif isinstance(n, ast.Expr) and isinstance(n.value, (ast.Call, ast.Await)):
            call = n.value.value if isinstance(n.value, ast.Await) else n.value
            if is_log(call):
                return
            if isinstance(call, ast.Call) and not (isinstance(call.func, ast.Attribute) and isinstance(call.func.value, ast.Call) and callee(call.func.value) == 'super'):
                add(*span(n), 'pass', 'remove call', HINT['call'].format(short(text(call), 40)), 1)
        elif isinstance(n, ast.Constant):
            v = n.value
            if isinstance(v, bool):
                add(*span(n), str(not v), 'swap true/false', HINT['bool'].format(v), 2)
            elif isinstance(v, (int, float)) and not quiet:
                new = bump(text(n))
                if new:
                    beside = parent.comparators[0] if isinstance(parent, ast.Compare) and parent.left is n else parent.left if isinstance(parent, ast.Compare) else None
                    add(*span(n), new, 'off by one', number_hint(text(beside), text(n)) if beside else HINT['number'], 3)
            elif isinstance(v, str) and v and not quiet and isinstance(parent, (ast.Compare, ast.Return, ast.IfExp)) and n.lineno == n.end_lineno:
                add(*span(n), "''", 'empty string', HINT['text'], 4)
        elif isinstance(n, (ast.List, ast.Dict, ast.Set, ast.Tuple)) and isinstance(parent, (ast.Return, ast.Assign)) and getattr(n, 'elts', getattr(n, 'keys', None)) and isinstance(getattr(n, 'ctx', ast.Load()), ast.Load):
            if not (isinstance(parent, ast.Assign) and isinstance(n, ast.Tuple)) and not isinstance(parent, ast.Return):
                add(*span(n), {'List': '[]', 'Dict': '{}', 'Set': 'set()', 'Tuple': '()'}[type(n).__name__], 'empty collection', HINT['list'], 4)
        elif isinstance(n, ast.Await) and not isinstance(parent, ast.Return):
            add(span(n)[0], span(n.value)[0], '', 'drop await', HINT['await'].format(short(text(n.value), 40)), 2)
        elif isinstance(n, ast.Call) and callee(n) in SWAPS and n.args:
            name = callee(n)
            e = span(n.func)[1]
            add(e - len(name), e, SWAPS[name], 'swap function', HINT['swap'].format(name, SWAPS[name]), 2)
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in TIDIES['py'] and not n.keywords and not quiet:
            name, value = n.func.attr, n.func.value
            s, e = span(value)[1], span(n.func)[1]
            dot = re.search(rf'\s*\.\s*{name}$', src[s:e])
            after = parent.attr if isinstance(parent, ast.Attribute) and not n.args else ''
            if after == 'split' and re.match(r'\s*\.\s*split\s*\(\s*[^\s)]', src[span(n)[1]:]):
                after = ''  # split(",") keeps the spaces
            own_method = isinstance(value, ast.Name) and value.id in ('self', 'cls') or isinstance(value, ast.Attribute) and value.attr == 'str'
            if dot and not own_method and not redundant(name, after, callee(parent) if isinstance(parent, ast.Call) and not n.args else ''):
                add(s + dot.start(), span(n)[1], '', 'drop clean-up', tidy_hint(name, text(value)), 2)

        for field, value in ast.iter_fields(n):
            for child in value if isinstance(value, list) else [value]:
                if not isinstance(child, ast.AST) or field in ('annotation', 'returns', 'ops', 'op', 'ctx', 'slice' if isinstance(n, ast.Subscript) and re.match(r'[A-Z]', text(n.value)) else ''):
                    continue
                noisy = quiet
                if isinstance(n, ast.Call) and field in ('args', 'keywords'):
                    name = callee(n)
                    noisy = quiet or bool(TIMERS.match(name) or ERRORS.search(name)) or is_log(n)
                if isinstance(n, ast.keyword):
                    noisy = quiet or bool(STYLE.search(n.arg or ''))
                if isinstance(n, ast.Assign) and field == 'value':
                    noisy = quiet or bool(STYLE.search(text(n.targets[0])))
                visit(child, n, noisy)

    def funcs_at(pos):
        inside = [f for f in funcs if f.start <= pos < f.end]
        return inside[-1].name if inside else 'this module'

    for node in tree.body:
        visit(node, tree, False)

    return out, funcs


# ---------------------------------------------------------------- tokeniser

PUNCT = sorted('''>>>= === !== **= <<= >>= >>> &&= ||= ??= ... ..< ..= => == != <= >= && || ?? ?. ++ -- += -= *= /= %= &= |= ^= << >> ** -> :: := <=> =~ !~ &. .. ?: !!'''.split(), key=len, reverse=True)
BEFORE_EXPR = set('return typeof case in of delete void throw new else do yield await and or not if unless while until when guard raise puts'.split())
WORD = re.compile(r'[A-Za-z_$@\u0080-\uffff][\w$\u0080-\uffff]*')
NUMBER = re.compile(r'0[xXbBoO][\w]+|\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?[a-zA-Z]*\d*')


class Tok:
    __slots__ = ('kind', 'text', 'start', 'end', 'nl', 'sp', 'skip', 'attr')

    def __init__(self, kind, text, start, end, nl, sp, attr=None):
        self.kind, self.text, self.start, self.end, self.nl, self.sp, self.skip, self.attr = kind, text, start, end, nl, sp, False, attr

    def __repr__(self):
        return f'{self.kind}:{self.text}'


class Lexer:
    """Kinds: id, num, str, re, p (punctuation), virt (the edges of an interpolation), open (start of an interpolated string or JSX element)."""

    def __init__(self, src, lang, jsx):
        self.s, self.lang, self.jsx, self.i, self.out = src, lang, jsx, 0, []
        self.mark, self.attr = 0, None
        self.heredocs = []

    def emit(self, kind, start, text=None):
        gap = self.s[self.mark:start]
        self.out.append(Tok(kind, text if text is not None else self.s[start:self.i], start, self.i, '\n' in gap or not self.out, start > self.mark, self.attr))
        self.mark = self.i

    def operand(self):
        """Whether the last token ends a value, so that what follows is an operator."""
        if not self.out:
            return False
        t = self.out[-1]
        if t.kind == 'id':
            return t.text not in BEFORE_EXPR
        return t.kind in ('num', 'str', 're') or t.text in (')', ']', '}', '++', '--') and t.kind != 'open'

    def run(self):
        if self.lang == 'php':
            self.html()
        self.code(None)
        return self.out

    def html(self):
        m = re.compile(r'<\?(php|=)').search(self.s, self.i)
        self.i = m.end() if m else len(self.s)
        self.mark = self.i

    def code(self, closer):
        s, lang, depth = self.s, self.lang, 0
        while self.i < len(s):
            c, i = s[self.i], self.i
            if c in ' \t\r\n\f\v\u00a0\ufeff':
                if c == '\n' and self.heredocs:
                    self.i += 1
                    for word in self.heredocs:
                        m = re.compile(rf'^[ \t]*{word}\b', re.M).search(s, self.i)
                        self.i = m.end() if m else len(s)
                    self.heredocs = []
                    continue
                self.i += 1
                continue
            two = s[i:i + 2]
            if (two == '//' and lang != 'ruby') or (c == '#' and (lang == 'ruby' or lang == 'php' and two != '#[')) or (i == 0 and two == '#!'):
                self.i = s.find('\n', i) if '\n' in s[i:] else len(s)
                if lang == 'php' and '?>' in s[i:self.i]:
                    self.i = s.index('?>', i)
                continue
            if two == '/*' and lang != 'ruby':
                self.comment()
                continue
            if lang == 'ruby' and s.startswith('=begin', i) and (i == 0 or s[i - 1] == '\n'):
                e = s.find('\n=end', i)
                self.i = e + 5 if e >= 0 else len(s)
                continue
            if lang == 'php' and two == '?>':
                self.i += 2
                self.html()
                continue
            if self.string(c):
                continue
            if c.isdigit():
                m = NUMBER.match(s, i)
                self.i = m.end()
                self.emit('num', i)
                continue
            m = WORD.match(s, i)
            if m:
                self.i = m.end()
                if lang == 'ruby' and s[self.i:self.i + 1] in ('?', '!') and s[self.i:self.i + 2] not in ('!=', '!~'):
                    self.i += 1
                self.emit('id', i)
                continue
            if c == '/' and lang in ('js', 'ts', 'ruby', 'swift') and self.regex():
                continue
            if c == '<' and self.jsx and not self.operand() and re.match(r'<([A-Za-z_$][\w$.:-]*(?!\s*,|\s+extends\b)[\s/>]|>)', s[i:i + 80]):
                self.element()
                continue
            text = next((p for p in PUNCT if s.startswith(p, i)), c)
            if lang == 'go' and two == '<-':
                text = '<-'
            if text == '!!' and lang != 'kotlin' or text == '->' and lang in ('js', 'ts'):
                text = c
            if text == '?.' and s[i + 2:i + 3].isdigit():
                text = '?'
            if closer and depth == 0 and c == closer:
                return
            depth += (c in '([{') - (c in ')]}')
            self.i += len(text)
            self.emit('p', i, text)

    def comment(self):
        nested, depth = self.lang in ('dart', 'swift', 'rust', 'kotlin'), 0
        while self.i < len(self.s):
            two = self.s[self.i:self.i + 2]
            if two == '/*' and (nested or depth == 0):
                depth += 1
                self.i += 2
            elif two == '*/':
                depth -= 1
                self.i += 2
                if depth == 0:
                    return
            else:
                self.i += 1

    def nested(self, opener, closer):
        """An expression inside a string or JSX: emitted as ordinary tokens between virtual brackets."""
        start = self.i
        self.i += len(opener)
        self.emit('virt', start, '(')
        self.code(closer)
        start = self.i
        self.i += 1
        self.emit('virt', start, ')')

    def string(self, c):
        s, i, lang = self.s, self.i, self.lang
        raw, interp, quote = False, None, None
        if lang == 'rust':
            m = re.compile(r'(?:b|c)?r(#*)"').match(s, i)
            if m:
                e = s.find('"' + m[1], m.end())
                self.i = len(s) if e < 0 else e + 1 + len(m[1])
                self.emit('str', i)
                return True
            if c == "'":
                m = re.compile(r"'(\\u\{\w+\}|\\x\w\w|\\.|[^\\'])'").match(s, i)
                self.i = m.end() if m else i + 1
                if m:
                    self.emit('str', i)
                else:  # a lifetime
                    self.i = WORD.match(s, i + 1).end() if WORD.match(s, i + 1) else i + 1
                    self.emit('p', i)
                return True
            if c == 'b' and s[i + 1:i + 2] in ('"', "'"):
                self.i += 1
                return self.string(s[i + 1])
        if lang == 'swift' and c == '#':
            m = re.compile(r'(#+)"').match(s, i)
            if m:
                e = s.find('"' + m[1], m.end())
                self.i = len(s) if e < 0 else e + 1 + len(m[1])
                self.emit('str', i)
                return True
        if lang == 'dart' and c == 'r' and s[i + 1:i + 2] in ('"', "'") and not (i and (s[i - 1].isalnum() or s[i - 1] == '_')):
            raw, c, self.i = True, s[i + 1], i + 1
        if lang == 'php' and s.startswith('<<<', i):
            m = re.compile(r'<<<\s*["\']?(\w+)["\']?').match(s, i)
            if m:
                e = re.compile(rf'^[ \t]*{m[1]}\b', re.M).search(s, m.end())
                self.i = e.end() if e else len(s)
                self.emit('str', i)
                return True
        if lang == 'ruby':
            m = re.compile(r'<<[~-]?(["\']?)([A-Z_]\w*)\1').match(s, i)
            if m and not (self.operand() and s[i + 2] == ' '):
                self.heredocs.append(m[2])
                self.i = m.end()
                self.emit('str', i)
                return True
            m = re.compile(r'%[wWiIqQr]?([\[({<|!/])').match(s, i)
            if m and not self.operand():
                end, depth, self.i = {'[': ']', '(': ')', '{': '}', '<': '>'}.get(m[1], m[1]), 1, m.end()
                while self.i < len(s) and depth:
                    ch = s[self.i]
                    if ch == '\\':
                        self.i += 1
                    elif ch == end:
                        depth -= 1
                    elif ch == m[1]:
                        depth += 1
                    self.i += 1
                self.emit('str', i)
                return True
            m = re.compile(r':(?:"[^"\n]*"|[A-Za-z_]\w*[?!]?)').match(s, i)
            if m and (i == 0 or s[i - 1] != ':') and s[i + 1] != ':':
                self.i = m.end()
                self.emit('str', i)
                return True
        if c not in '"\'`' or (c == '`' and lang not in ('js', 'ts', 'go', 'ruby', 'php')) or (c == "'" and lang == 'swift'):
            if c == '`':  # Kotlin and Swift quote identifiers with backticks
                self.i = s.find('`', i + 1) + 1 or len(s)
                self.emit('id', i)
                return True
            return False
        quote = c * 3 if s.startswith(c * 3, self.i) and lang in ('dart', 'swift', 'kotlin', 'java') and c != '`' else c
        raw = raw or (lang == 'go' and c == '`') or (lang == 'kotlin' and quote == '"""')
        interp = {'js': '${' if c == '`' else None, 'ts': '${' if c == '`' else None, 'dart': '${' if not raw else None,
                  'swift': '\\(', 'kotlin': '${', 'ruby': '#{' if c != "'" else None}.get(lang)
        multiline = len(quote) == 3 or c == '`' or lang in ('rust', 'ruby', 'php')
        self.i += len(quote)
        opened = False
        while self.i < len(s):
            if s.startswith(quote, self.i):
                self.i += len(quote)
                break
            if interp and s.startswith(interp, self.i):
                if not opened:
                    end, self.i = self.i, i + len(quote)
                    self.emit('open', i)
                    self.i, opened = end, True
                self.nested(interp, ')' if lang == 'swift' else '}')
            elif s[self.i] == '\\' and not raw:
                self.i += 2
            elif s[self.i] == '\n' and not multiline:
                break
            else:
                self.i += 1
        self.i = min(self.i, len(s))
        if opened:
            self.emit('str', self.mark, 'interp')
        else:
            self.emit('str', i)
        return True

    def regex(self):
        s, i = self.s, self.i
        if self.operand():
            t = self.out[-1]
            if not (self.lang == 'ruby' and t.kind == 'id' and i > t.end and s[i + 1:i + 2] not in (' ', '=')):
                return False
        if self.lang == 'swift' and s[i + 1:i + 2] == ' ':
            return False
        m = re.compile(r'/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+/[a-z]*').match(s, i)
        if not m:
            return False
        self.i = m.end()
        self.emit('re', i)
        return True

    def element(self):
        """One JSX element. Tags and text are dropped; expressions inside braces are kept."""
        s, i = self.s, self.i
        self.i += 1
        self.emit('open', i)
        m = re.compile(r'[\w$.:-]*').match(s, self.i)
        self.i = m.end()
        outer = self.attr
        if s[self.i:self.i + 1] == '<':  # <List<Item> …>
            depth = 0
            while self.i < len(s):
                depth += (s[self.i] == '<') - (s[self.i] == '>')
                self.i += 1
                if depth == 0:
                    break
        name = None
        while self.i < len(s):
            c = s[self.i]
            if s.startswith('/>', self.i):
                self.i += 2
                self.attr = outer
                return self.emit('str', self.i - 1, 'jsx')
            if c == '>':
                self.i += 1
                break
            if c == '{':
                self.attr = name or outer
                self.nested('{', '}')
                self.attr = outer
            elif c in '"\'':
                self.i = s.find(c, self.i + 1) + 1 or len(s)
            elif s.startswith('/*', self.i):
                self.comment()
            else:
                m = re.compile(r'[\w$:-]+').match(s, self.i)
                if m:
                    name = m[0]
                    self.i = m.end()
                else:
                    self.i += 1
        while self.i < len(s):
            if s.startswith('</', self.i):
                self.i = s.find('>', self.i) + 1 or len(s)
                break
            if s[self.i] == '<' and re.match(r'<[\w$>]', s[self.i:self.i + 2]):
                self.element()
            elif s[self.i] == '{':
                self.nested('{', '}')
            else:
                self.i += 1
        self.mark = self.i
        self.emit('str', self.i, 'jsx')


# ---------------------------------------------------------------- structure over tokens

CONTROL = set('if for while switch catch when return with synchronized elseif foreach match using else do try function super this assert await throw guard in'.split())
MODIFIERS = set('public private protected internal static final abstract async override external const late factory synchronized default native open suspend inline operator virtual export get set readonly declare strictfp transient volatile required covariant sealed'.split())
ASI = {'js', 'ts', 'go', 'swift', 'kotlin', 'ruby'}
NOOP = {'js': 'void 0', 'ts': 'void 0', 'java': '{}', 'dart': '{}', 'kotlin': 'Unit', 'swift': '()', 'go': '', 'rust': '()', 'ruby': 'nil', 'php': 'null'}
THROW = {
    'js': 'throw new Error("litmus probe");', 'ts': 'throw new Error("litmus probe");', 'java': 'if (true) throw new RuntimeException("litmus probe");',
    'dart': "throw StateError('litmus probe');", 'kotlin': 'if (true) throw RuntimeException("litmus probe");', 'swift': 'fatalError("litmus probe");', 'go': 'panic("litmus probe");',
    'rust': 'if true { panic!("litmus probe"); }', 'ruby': 'raise "litmus probe";', 'php': 'throw new \\RuntimeException("litmus probe");',
}
CONTINUES = set('. ?. => = == === != !== < > <= >= && || ?? + - * / % , ? : | & ( [ :: -> ?: += -= *= /= &. ^ << >> ** instanceof in as is satisfies extends'.split())


def zero(lang, ret):
    """A plausible empty value for a declared return type, or None when unsure. '!' means negate the expression."""
    ret = re.sub(r'\s+', '', ret or '')
    m = re.fullmatch(r'(?:Future|FutureOr)<(.*)>', ret)
    if lang == 'dart' and m:
        ret = m[1]
    if lang == 'rust':
        m = re.fullmatch(r'(?:\w+::)*Result<(.*?)(?:,[^<>,]*)?>', ret)
        if m:
            inner = zero('rust', m[1])
            return 'Ok(())' if m[1] == '()' else f'Ok({inner})' if inner else None
        return 'Default::default()' if re.fullmatch(r"[iuf]\d+|[iu]size|bool|String|&('\w+)?(static)?str|(Vec|Option|HashMap|BTreeMap|HashSet)<.*>", ret) else None
    if re.fullmatch(r'bool(ean)?|Bool(ean)?', ret):
        return '!'
    if ret.endswith('?') and lang in ('dart', 'swift', 'kotlin'):
        return 'nil' if lang == 'swift' else 'null'
    if re.fullmatch(r'u?int(8|16|32|64)?|U?Int(8|16|32|64)?|long|short|byte|float(32|64)?|double|Float|Double|CGFloat|num|char|uint|rune', ret):
        return '0.0' if ret == 'Double' and lang == 'kotlin' else '0f' if ret == 'Float' and lang == 'kotlin' else '0'
    if ret in ('Long',) and lang == 'kotlin':
        return '0L'
    if ret in ('String', 'string'):
        return "''" if lang == 'dart' else '""'
    if lang == 'go' and re.match(r'\*|\[\]|map\[|error$|any$|interface', ret):
        return 'nil'
    if lang == 'java' and re.match(r'[A-Z]', ret):
        return 'null'
    if lang == 'dart' and re.match(r'(List|Iterable|Map|Set)\b', ret):
        return '{}' if ret[0] in 'MS' else '[]'
    if lang == 'swift' and ret.startswith('['):
        return '[:]' if ':' in ret else '[]'
    if lang == 'kotlin' and re.match(r'(List|Map|Set)<', ret):
        return f'empty{ret[:ret.index("<")]}()'
    return None


class Code:
    def __init__(self, src, lang, jsx):
        self.src, self.lang = src, lang
        self.t = Lexer(src, lang, jsx).run()
        self.funcs, self.out, self.declared = [], [], None
        self.pair, self.parent, self.braces = {}, [], {}
        stack = []
        for i, t in enumerate(self.t):
            closing = t.kind in ('p', 'virt') and t.text in (')', ']', '}')
            if closing and stack:
                self.pair[stack[-1]] = i
                self.pair[i] = stack.pop()
            self.parent.append(stack[-1] if stack else -1)
            if t.kind in ('p', 'virt') and t.text in ('(', '[', '{'):
                stack.append(i)
        self.ternaries()
        self.generics()
        for i, t in enumerate(self.t):
            if t.text == '{' and t.kind == 'p':
                self.braces[i] = self.brace_kind(i)
        if lang == 'ts':
            self.types()
        self.exclude()
        self.find_functions()

    # helpers: every index is safe to pass, out of range gives an empty token
    EMPTY = Tok('end', '', 0, 0, True, True)

    def tok(self, i):
        return self.t[i] if 0 <= i < len(self.t) else self.EMPTY

    def text(self, i):
        return self.tok(i).text if self.tok(i).kind in ('p', 'virt', 'id') else ''

    def is_operand(self, i):
        t = self.tok(i)
        return t.kind in ('num', 'str', 're') or (t.kind == 'id' and t.text not in BEFORE_EXPR) or (t.kind in ('p', 'virt') and t.text in (')', ']', '}', '++', '--'))

    def span(self, a, b):
        return self.src[self.t[a].start:self.t[b].end] if 0 <= a <= b < len(self.t) else ''

    def hide(self, a, b):
        for t in self.t[max(a, 0):b + 1]:
            t.skip = True

    def ternaries(self):
        """Pairs each ternary `?` with its `:`, so that other colons can be read as keys or types."""
        self.colon, open_at = {}, {}
        for i, t in enumerate(self.t):
            if t.kind != 'p':
                continue
            if t.text == '?' and t.sp and self.text(i + 1) not in (':', ',', ')', '=', '>', ';'):
                open_at.setdefault(self.parent[i], []).append(i)
            elif t.text == ':' and open_at.get(self.parent[i]):
                q = open_at[self.parent[i]].pop()
                self.colon[i], self.colon[q] = q, i
            elif t.text in (';', '}'):
                open_at.pop(self.parent[i], None)

    def generics(self):
        """Marks `<…>` that is a type argument list. What is left is a comparison."""
        self.generic = set()
        if self.lang in ('ruby', 'php', 'go'):
            return
        i = 0
        while i < len(self.t):
            t = self.t[i]
            if t.kind == 'p' and t.text == '<' and not (t.sp and self.tok(i + 1).sp):
                depth, j = 0, i
                while j < len(self.t):
                    x = self.t[j]
                    if x.kind == 'p' and x.text in ('<', '>', '>>', '>>>'):
                        depth += 1 if x.text == '<' else -len(x.text)
                        if depth <= 0:
                            break
                    elif x.kind == 'p' and x.text in ('(', '[', '{') and j in self.pair:
                        j = self.pair[j]
                    elif x.kind in ('open', 're') or (x.kind == 'p' and (x.text in (';', '&&', '||', ')', ']', '}', '==', '===', '+', '/', '%', '!=', '!==', '<=', '>=') or x.text == ':' and self.lang == 'dart')):
                        j = len(self.t)
                    j += 1
                if j < len(self.t) and depth <= 0:
                    for k in range(i, j + 1):
                        self.generic.add(k)
                        self.t[k].skip = True
                    i = j
            i += 1

    def brace_kind(self, i):
        """object, class, type or block."""
        p = i - 1
        while p in self.generic:
            p -= 1
        prev = self.tok(p)
        if self.lang in ('js', 'ts'):
            if prev.kind == 'virt' and prev.text == '(' or prev.text in ('(', ',', '=', '[', '?', '&&', '||', '??', 'return', 'default', '...', 'yield', 'await', 'typeof', 'new', '===', '+'):
                return 'object'
            if self.lang == 'ts' and i in self.generic:
                return 'type'
            if prev.text == ':' and prev.kind == 'p':
                k = p
                while k > 0 and self.text(k) not in (';', '{', '}'):
                    if self.text(k) in ('case', 'default'):
                        return 'block'
                    k -= 1
                return 'object'
        k = i - 1
        while k >= 0 and k > i - 60 and self.text(k) not in (';', '{', '}', '=>'):
            if self.t[k].text in ('class', 'struct', 'extension', 'protocol', 'trait', 'impl', 'object', 'enum', 'mixin', 'actor', 'module') and self.t[k].kind == 'id' and self.tok(k - 1).text != '.':
                return 'class'
            if self.t[k].text == 'interface':
                return 'type' if self.lang == 'ts' else 'class'
            if self.text(k) == ')':
                k = self.pair.get(k, k)
            k -= 1
        return 'block'

    # ---- TypeScript types

    def type_end(self, i):
        """Index just past the type that starts at token i."""
        while self.text(i) in ('|', '&', 'keyof', 'typeof', 'readonly', 'unique', 'infer', 'new', 'abstract', 'asserts', '-'):
            i += 1
        t = self.tok(i)
        if t.text in ('(', '[', '{') and i in self.pair:
            i = self.pair[i] + 1
            if t.text == '(' and self.text(i) == '=>':
                return self.type_end(i + 1)
        elif t.kind == 'p' and t.text == '<' and i in self.generic:
            while i in self.generic:
                i += 1
            return self.type_end(i)
        elif t.kind == 'open':
            i += 1
            while self.tok(i).kind not in ('str', 'end') or self.parent[min(i, len(self.t) - 1)] != self.parent[i - 1 if self.t[i - 1].kind == 'open' else i]:
                i += 1
            i += 1
        else:
            i += 1
        while i < len(self.t):
            x = self.t[i]
            if i in self.generic:
                i += 1
            elif x.kind == 'p' and x.text == '.':
                i += 2
            elif x.kind == 'p' and x.text == '[' and not x.nl and i in self.pair:
                i = self.pair[i] + 1
            elif x.kind == 'p' and x.text in ('|', '&'):
                return self.type_end(i + 1)
            elif x.text == 'is' and x.kind == 'id' and not x.nl:
                return self.type_end(i + 1)
            elif x.text == 'extends' and x.kind == 'id':
                i = self.type_end(i + 1)
                if self.text(i) == '?':
                    i = self.type_end(i + 1)
                    if self.text(i) == ':':
                        i = self.type_end(i + 1)
            else:
                break
        return i

    def types(self):
        i = 0
        while i < len(self.t):
            t = self.t[i]
            end = None
            starts = t.nl or self.text(i - 1) in ('export', 'declare', ';', '{', '}')
            if t.kind == 'id' and t.text == 'type' and starts and self.tok(i + 1).kind == 'id':
                j = i + 2
                while j in self.generic:
                    j += 1
                if self.text(j) == '=':
                    end = self.type_end(j + 1)
            elif t.kind == 'id' and t.text == 'interface' and starts and self.tok(i + 1).kind == 'id':
                j = i
                while j < len(self.t) and self.text(j) != '{':
                    j += 1
                end = self.pair.get(j, j) + 1
            elif t.kind == 'id' and t.text == 'declare' and starts and self.tok(i + 1).kind == 'id':
                j = i + 1
                while j < len(self.t) and not (self.t[j].nl or self.text(j) == ';'):
                    j = self.pair[j] + 1 if self.text(j) in ('{', '(') and j in self.pair else j + 1
                end = j
            elif t.kind == 'id' and t.text in ('as', 'satisfies') and self.is_operand(i - 1) and not t.nl and self.text(i - 1) != '.' and self.tok(i + 1).kind != 'end' and self.text(i + 1) not in (',', ')', '=', ';', ':', '.'):
                end = self.type_end(i + 1)
            elif t.kind == 'p' and t.text in (':', '?:') and i not in self.colon and self.annotates(i):
                end = self.type_end(i + 1)
            if end:
                self.hide(i, end - 1)
                i = end
            else:
                i += 1

    def annotates(self, i):
        if self.t[i].text == '?:' or self.text(i - 1) == '?':
            return True
        up = self.parent[i]
        if self.text(i - 1) == ')':
            return self.braces.get(up) != 'object' or self.text(self.pair.get(i - 1, 0) - 1) not in (',', '{') 
        if up >= 0 and self.t[up].kind == 'p' and self.t[up].text == '(':
            return True
        if up >= 0 and self.braces.get(up) == 'class':
            return True
        k = i - 1
        if self.text(k) in ('}', ']'):
            k = self.pair.get(k, k)
        if self.text(k) == '!':
            k -= 1
        return self.text(k - 1) in ('const', 'let', 'var') or (self.text(k - 1) == ',' and self.braces.get(up, 'block') == 'block')

    # ---- regions nobody should mutate

    def exclude(self):
        lang, n = self.lang, len(self.t)
        for i, t in enumerate(self.t):
            if t.attr in ('className', 'class', 'style', 'sx', 'key'):
                t.skip = True
            if t.kind == 'id' and t.text in ('import', 'use', 'package', 'part', 'library', 'namespace', 'require', 'require_relative', 'export') and t.nl and self.parent[i] == -1:
                j = i
                while j + 1 < n and self.text(j) != ';' and not (self.t[j + 1].nl and self.parent[j + 1] == -1 and self.text(j + 1) not in ('}', ')')):
                    j += 1
                if t.text != 'export' or lang == 'dart' or 'from' in [x.text for x in self.t[i:j + 1] if x.kind == 'id'] and self.text(i + 1) in ('{', '*', 'type'):
                    if not (t.text == 'use' and lang in ('js', 'ts')) and not (t.text == 'import' and self.text(i + 1) == '('):
                        self.hide(i, j)
            if t.kind == 'id' and t.text in ('require', 'import') and self.text(i + 1) == '(':
                self.hide(i, self.pair.get(i + 1, i))
            if t.kind == 'id' and t.text.startswith('@') and lang not in ('ruby', 'php'):  # annotations and decorators
                j = i
                while self.text(j + 1) == '.':
                    j += 2
                self.hide(i, self.pair.get(j + 1, j) if self.text(j + 1) == '(' else j)
            if lang in ('rust', 'php') and t.text == '#' and self.text(i + 1) in ('[', '!'):
                b = i + 1 if self.text(i + 1) == '[' else i + 2
                e = self.pair.get(b, b)
                self.hide(i, e)
                if re.search(r'\btest\b', self.span(b, e)):
                    j = e + 1
                    while j < n and self.text(j) not in ('{', ';'):
                        j = self.pair.get(j, j) + 1 if self.text(j) in ('(', '[') else j + 1
                    self.hide(i, self.pair.get(j, j))
            if t.kind == 'str' and t.nl and (self.text(i + 1) == ';' or self.tok(i + 1).nl) and re.match(r'.use \w+', t.text):
                t.skip = True
            if self.is_log(i):
                j = i
                while j < n and self.text(j) != '(':
                    j += 1
                self.hide(i, self.pair.get(j, i))
            if t.kind == 'id' and self.text(i + 1) == '(' or t.kind == 'id' and self.text(i + 1) == '!' and self.text(i + 2) in ('(', '['):
                a = i + 1 if self.text(i + 1) == '(' else i + 2
                quiet = {'num'} if TIMERS.match(t.text) else {'str'} if ERRORS.search(t.text) else set()
                if TIMERS.match(self.text(i - 2)) and self.text(i - 1) == '.':
                    quiet = {'num'}
                for x in self.t[a:self.pair.get(a, a)] if quiet else ():
                    x.skip = x.skip or x.kind in quiet
            if t.kind == 'num' and self.text(i - 1) in (':', '=') and (STYLE.search(self.tok(i - 2).text)):
                t.skip = True

    def is_log(self, i):
        t = self.t[i]
        if t.kind != 'id' or not LOG.match(t.text) or self.text(i - 1) in ('.', '?.', '->', '::', 'fn', 'func', 'function', 'fun', 'def', 'new'):
            return False
        nxt = self.text(i + 1)
        if t.text == 'System':
            return nxt == '.' and self.text(i + 2) in ('out', 'err')
        if nxt == '!':
            return self.text(i + 2) == '('
        if nxt in ('.', '::') and self.tok(i + 2).kind == 'id':
            return self.text(i + 3) in ('(', '!') and (t.text != 'fmt' or self.text(i + 2).startswith(('Print', 'Fprint')))
        return nxt == '(' and t.text not in ('log', 'info', 'debug', 'error', 'trace', 'fmt', 'warn')

    # ---- functions

    def find_functions(self):
        if self.lang == 'ruby':
            return self.ruby_functions()
        for i, t in enumerate(self.t):
            if t.kind == 'id' and t.text in ('func', 'fn', 'fun') and self.lang in ('go', 'rust', 'swift', 'kotlin') or t.kind == 'id' and t.text == 'function' and self.lang == 'php' or t.text == 'init' and self.lang == 'swift' and self.text(i + 1) in ('(', '?'):
                self.keyword_function(i)
            elif t.kind == 'p' and t.text == '{' and i in self.pair and self.lang in ('js', 'ts', 'java', 'dart') and self.braces.get(i) == 'block':
                self.braced_function(i)
            elif t.kind == 'p' and t.text == '=>' and self.lang in ('js', 'ts', 'dart') and not t.skip and self.text(i + 1) != '{':
                self.arrow(i)
        self.funcs.sort(key=lambda f: (f.start, -f.end))

    def add_func(self, name, start, body, end, ret=None, expr=False):
        if self.t[start].skip and self.t[body].skip:
            return
        f = Func(name, self.t[start].start, self.t[end].end)
        f.body, f.stop, f.ret, f.expr = body, end, ret, expr
        s = self.t[body].end
        if expr and self.lang == 'kotlin':
            f.probe = None
        elif expr and self.lang == 'dart':
            f.probe = (s, self.t[end].end, " throw StateError('litmus probe')")
        elif expr:
            f.probe = (s, self.t[end].end, ' (() => { throw new Error("litmus probe"); })()')
        else:
            f.probe = (s, s, ' ' + THROW[self.lang])
        self.funcs.append(f)

    def keyword_function(self, i):
        j, name = i + 1, 'closure'
        if self.lang == 'go' and self.text(j) == '(' and self.tok(self.pair.get(j, j) + 1).kind == 'id' and self.text(self.pair.get(j, j) + 2) in ('(', '['):
            j = self.pair[j] + 1
        if self.text(i) == 'init':
            name = 'init'
        elif self.tok(j).kind == 'id':
            name = self.t[j].text
            if self.lang == 'kotlin' and self.text(j + 1) == '.':
                name, j = self.text(j + 2), j + 2
            j += 1
        while j < len(self.t) and self.text(j) != '(':
            if self.text(j) in ('{', ';', '}'):
                return
            j += 1
        j = close = self.pair.get(j, len(self.t))
        while j < len(self.t) and self.text(j) not in ('{', ';', '}') and not (self.lang == 'kotlin' and self.text(j) == '='):
            if self.text(j) == '(' or self.text(j) == '[':
                j = self.pair.get(j, j)
            j += 1
        if self.text(j) == '=':
            return self.add_func(name, i, j, max(self.expr_end(j + 1), j), expr=True)
        if self.text(j) != '{' or j not in self.pair:
            return
        ret = re.sub(r'\bwhere\b.*', '', self.span(close + 1, j - 1), flags=re.S).strip()
        ret = re.sub(r'^(async|throws|rethrows|\s)*(->|:)?\s*', '', ret)
        self.add_func(name, i, j, self.pair[j], ret or 'void')

    def name_before(self, i):
        """The name a function expression is stored under, looking left from its first token."""
        i -= 1
        while self.text(i) in ('async', 'static', 'function', '*'):
            i -= 1
        while self.tok(i).skip and self.tok(i).kind != 'end' and self.lang == 'ts':
            i -= 1
        if self.text(i) in ('=', ':') and self.tok(i).kind == 'p':
            i -= 1
            while self.tok(i).skip and self.lang == 'ts' and self.tok(i).kind != 'end':
                i -= 1
            if self.tok(i).kind in ('id', 'str'):
                return self.t[i].text.strip('\'"')
        if self.tok(i).kind == 'virt' and self.t[i].attr:
            return self.t[i].attr
        up = self.parent[i + 1] if 0 <= i + 1 < len(self.t) else -1
        if up > 0 and self.t[up].text == '(' and self.t[up].kind == 'p':
            c = up - 1
            while c in self.generic:
                c -= 1
            if self.tok(c).kind == 'id' and self.t[c].text not in CONTROL:
                a = self.chain_back(c)
                if self.text(a - 1) == '=' and self.tok(a - 2).kind == 'id' and re.search(r'^(use|memo|forwardRef|debounce|throttle|cache|with|create)', self.t[c].text):
                    return self.t[a - 2].text
                first = self.tok(up + 1)
                return f'{short(self.span(a, c), 30)}({short(first.text, 24) if first.kind == "str" else "…"}) callback'
        return None

    def braced_function(self, b):
        j = b - 1
        while j > 0 and (self.t[j].skip and self.lang == 'ts' or self.text(j) in ('async', 'sync', '*')):
            j -= 1
        if self.text(j) == '=>':
            return self.arrow(j, b)
        if self.lang == 'java':
            k = j
            while k > 0 and (self.t[k].kind == 'id' or self.text(k) in (',', '.')):
                k -= 1
                if self.t[k + 1].text == 'throws':
                    j = k
                    break
        if self.lang == 'dart':  # constructor initialisers: Foo(this.a) : b = a, super(a) {
            k = j
            while k > 0 and self.text(k) not in (';', '{', '}'):
                if self.text(k) == ':' and self.text(k - 1) == ')' and k not in self.colon:
                    j = k - 1
                k = self.pair.get(k, k) - 1 if self.text(k) in (')', ']') else k - 1
        if self.text(j) != ')' or j not in self.pair:
            return
        p = self.pair[j]
        n = p - 1
        while n in self.generic:
            n -= 1
        word = self.tok(n)
        if word.kind == 'id' and word.text not in CONTROL and self.text(n - 1) not in ('new', '.', '?.') or self.lang == 'dart' and word.kind == 'id' and word.text not in CONTROL and self.text(n - 1) == '.':
            a = n - 1
            while a >= 0 and self.text(a) not in (';', '{', '}', '=', '(', ',', ':', ')') and not (self.t[a].skip and self.t[a].text.startswith('@')):
                a -= 1
            ret = ' '.join(x.text for x in self.t[a + 1:n] if x.text not in MODIFIERS and x.text != 'function')
            typed = self.lang in ('java', 'dart')
            self.add_func(word.text, a + 1 if a + 1 <= n else n, b, self.pair[b], re.sub(r'\s+', '', ret) or None if typed else None)
        elif word.text == 'function' or word.text == '*' or word.kind != 'id' or word.text in ('return', 'await'):
            name = self.name_before(n if word.text in ('function', '*') else p)
            if name:
                self.add_func(name, p, b, self.pair[b])

    def expr_end(self, i):
        """Last token of the expression starting at i."""
        j = i
        while j < len(self.t):
            x = self.t[j]
            if x.kind in ('p', 'virt') and x.text in (')', ']', '}', ';', ','):
                return j - 1
            if j > i and x.nl and self.lang in ASI and x.text not in CONTINUES and self.t[j - 1].text not in CONTINUES and x.kind != 'virt':
                return j - 1
            if x.kind in ('p', 'virt') and x.text in ('(', '[', '{'):
                if j not in self.pair:
                    return -1
                j = self.pair[j]
            j += 1
        return len(self.t) - 1

    def arrow(self, i, brace=None):
        if self.t[i].skip:
            return
        a = i - 1
        while a > 0 and (self.t[a].skip and self.lang == 'ts' and self.text(a) != ')' or self.text(a) == 'async'):
            a -= 1
        if self.text(a) == ')':
            a = self.pair.get(a, a)
        n, typed = a - 1, None
        while n in self.generic:
            n -= 1
        if self.lang == 'dart' and self.text(a - 1) == 'get' and self.tok(a).kind == 'id':
            name, typed = self.t[a].text, None
        elif self.lang == 'dart' and self.tok(n).kind == 'id' and self.t[n].text not in CONTROL and self.text(a) == '(':
            name, k = self.t[n].text, n - 1
            while k >= 0 and self.text(k) not in (';', '{', '}') and not self.t[k].text.startswith('@'):
                k -= 1
            typed = re.sub(r'\s+', '', ' '.join(x.text for x in self.t[k + 1:n] if x.text not in MODIFIERS)) or None
        else:
            name = self.name_before(a)
        if brace is not None:
            if name:
                self.add_func(name, a, brace, self.pair[brace])
            return
        end = self.expr_end(i + 1)
        if end <= i:
            return
        if name:
            self.add_func(name, a, i, end, typed, expr=True)
        s, e = self.t[i + 1].start, self.t[end].end
        if self.lang in ('js', 'ts') and not self.is_log(i + 1) and not (end == i + 1 and self.t[i + 1].text in ('null', 'undefined', 'false', 'true', '0')) and self.t[i + 1].text != 'void':
            is_call = self.text(end) == ')' and self.tok(i + 1).kind == 'id'
            hint = HINT['call'].format(short(self.src[s:e], 40)) if is_call and not name else HINT['return'].format(f'`{name}`' if name else 'this callback')
            self.add(i + 1, end, 'undefined', 'drop return value', hint, 2)

    def ruby_functions(self):
        stack = []
        for i, t in enumerate(self.t):
            if t.kind != 'id' or self.text(i - 1) in ('.', '&.', 'def'):
                continue
            if t.text in ('def', 'class', 'module', 'begin', 'case', 'for', 'while', 'until') or t.text in ('if', 'unless') and (t.nl or not self.is_operand(i - 1)):
                if t.text in ('while', 'until') and not t.nl:
                    continue
                stack.append(i)
            elif t.text == 'do':
                k = i
                while k > 0 and not self.t[k].nl:
                    k -= 1
                if self.t[k].text not in ('while', 'until', 'for'):
                    stack.append(i)
            elif t.text == 'end' and stack:
                s = stack.pop()
                if self.t[s].text == 'def':
                    k = s + 1
                    name = self.tok(k).text
                    while self.text(k + 1) == '.':
                        k += 2
                        name = self.t[k].text
                    head = self.pair.get(k + 1, k + 1) if self.text(k + 1) == '(' else k
                    while head + 1 < len(self.t) and not self.t[head + 1].nl:
                        head += 1
                    f = Func(name, self.t[s].start, t.end)
                    f.body, f.stop, f.ret, f.expr = head, i, None, False
                    f.probe = (self.t[head].end, self.t[head].end, '; raise "litmus probe"')
                    self.funcs.append(f)
        self.funcs.sort(key=lambda f: (f.start, -f.end))

    # ---- planting

    def add(self, a, b, new, op, hint, rank, end=None):
        """Replaces tokens a..b."""
        if any(x.skip for x in (self.t[a], self.t[b])):
            return
        self.out.append(Mutant(self.t[a].start, end or self.t[b].end, new, op, hint, rank))

    def chain_back(self, i):
        """First token of the operand that ends at i: `this.cart.items[0].price()`."""
        while i >= 0:
            if self.tok(i).kind == 'str' and self.t[i].text in ('interp', 'jsx'):
                return i
            if self.text(i) in (')', ']'):
                i = self.pair.get(i, i)
                if self.is_operand(i - 1) and not self.tok(i).nl and self.text(i - 1) not in CONTROL:
                    i -= 1
                    continue
                return i
            if self.text(i) == '!' and self.is_operand(i - 1):
                i -= 1
                continue
            if self.text(i - 1) in ('.', '?.', '::', '->', '&.', '!!'):
                i -= 2
                continue
            return i
        return 0

    def chain_end(self, i):
        while self.text(i) in ('-', '!', '&', '*', 'await', 'new', 'typeof'):
            i += 1
        i = self.pair.get(i, i) if self.text(i) in ('(', '[', '{') else i
        while True:
            n = self.text(i + 1)
            if n in ('.', '?.', '::', '->', '&.'):
                i += 2
            elif n in ('(', '[') and not self.tok(i + 1).nl:
                i = self.pair.get(i + 1, i + 1)
            elif i + 1 in self.generic:
                i += 1
            else:
                return min(i, len(self.t) - 1)

    def sides(self, i):
        return self.span(self.chain_back(i - 1), i - 1), self.span(i + 1, self.chain_end(i + 1))

    def conditions(self, i):
        """Both sides of && or ||, whole comparisons included."""
        a, b = self.chain_back(i - 1), self.chain_end(i + 1)
        if self.text(a - 1) in FLIP and a - 1 not in self.generic:
            a = self.chain_back(a - 2)
        if self.text(a - 1) == '!' and not self.is_operand(a - 2):
            a -= 1
        if self.text(b + 1) in FLIP and b + 1 not in self.generic:
            b = self.chain_end(b + 2)
        return self.span(a, i - 1), self.span(i + 1, b)

    def same_at_boundary(self, i):
        """`a < b ? a : b` and `if (x > best) best = x` do not depend on the equal case."""
        squash = lambda s: re.sub(r'\s+', '', s)
        a, b = map(squash, self.sides(i))
        q = self.chain_end(i + 1) + 1
        if self.text(q) == ')':
            q += 1
        if self.text(q) == '?' and q in self.colon:
            c = self.colon[q]
            return {squash(self.span(q + 1, c - 1)), squash(self.span(c + 1, self.chain_end(c + 1)))} == {a, b}
        if self.text(q) == '{':
            q += 1
        e = self.chain_end(q)
        return self.text(e + 1) == '=' and {squash(self.span(q, e)), squash(self.span(e + 2, self.chain_end(e + 2)))} == {a, b}

    def statement_start(self, i):
        t, prev = self.t[i], self.tok(i - 1)
        up = self.parent[i]
        if up >= 0 and (self.t[up].text != '{' or self.t[up].kind != 'p' or self.braces.get(up) != 'block'):
            return False
        if i == 0 or prev.kind == 'p' and prev.text in (';', '{', '}'):
            return True
        if prev.text == ')' and self.text(self.pair.get(i - 1, 0) - 1) in ('if', 'while', 'for') or prev.text in ('else', 'then', 'do') and prev.kind == 'id' and self.lang != 'kotlin':
            return True
        return t.nl and self.lang in ASI and prev.text not in CONTINUES and t.text not in CONTINUES

    def statement_end(self, i):
        """True when token i is the last of its statement."""
        nxt = self.tok(i + 1)
        if nxt.text == ';' and nxt.kind == 'p':
            return True
        if self.lang not in ASI:
            return False
        if self.lang == 'ruby' and nxt.text in ('if', 'unless'):
            return True
        return nxt.kind == 'end' or nxt.text == '}' or nxt.nl and nxt.text not in CONTINUES

    def in_for_header(self, i):
        up = self.parent[i]
        if self.lang == 'go':
            while i > 0 and not self.t[i].nl:
                i -= 1
            return self.t[i].text == 'for'
        return up >= 0 and self.t[up].text == '(' and self.text(up - 1) == 'for'

    def plant(self):
        lang = self.lang
        for i, t in enumerate(self.t):
            if t.skip:
                continue
            if t.kind == 'p':
                self.operator(i, t)
            elif t.kind == 'id':
                self.word(i, t)
            elif t.kind == 'num' and self.text(i - 1) != '.' and bump(t.text):
                left, right = self.text(i - 1) in FLIP and self.is_operand(i - 2), self.text(i + 1) in FLIP and i + 1 not in self.generic
                hint = number_hint(self.sides(i - 1)[0], t.text) if left else number_hint(self.sides(i + 1)[1], t.text) if right else HINT['number']
                self.add(i, i, bump(t.text), 'off by one', hint, 3)
            elif t.kind == 'str' and t.text not in ('interp', 'jsx') and len(t.text) > 2 and t.text[0] in '"\'' and lang != 'rust':
                near = self.text(i - 1), self.text(i + 1)
                branch = i - 1 in self.colon or near[1] == ':' and i + 1 in self.colon
                if near[0] in ('==', '===', '!=', '!==', 'return', '??') or near[1] in ('==', '===', '!=', '!==') or branch:
                    if self.statement_start(i) or not (lang in ('java', 'kotlin', 'swift', 'go') and t.text[0] == "'"):
                        self.add(i, i, t.text[0] * 2, 'empty string', HINT['text'], 4)
        for f in self.funcs:
            self.early_return(f)
        return self.out, self.funcs

    def operator(self, i, t):
        op, lang = t.text, self.lang
        binary = self.is_operand(i - 1)
        if i in self.generic:
            return
        if op in ('<', '>', '<=', '>=', '==', '!=', '===', '!==') and binary:
            if op in '<>' and not t.sp and self.tok(i + 1).sp or op in '<=>=' and op[0] in '<>' and self.same_at_boundary(i):
                return
            if self.lang == 'ruby' and self.text(i - 2) in ('class', 'def'):
                return
            a, b = self.sides(i)
            self.add(i, i, FLIP[op], 'boundary' if op[0] in '<>' else 'flip comparison', compare_hint(op, a, b), 0 if op[0] in '<>' else 1)
        elif op in ('&&', '||') and binary:
            self.add(i, i, '||' if op == '&&' else '&&', 'swap and/or', logic_hint(*self.conditions(i)), 1)
        elif op == '??' and lang in ('js', 'ts'):
            self.add(i, i, '&&', 'swap and/or', f'one case with `{short(self.sides(i)[0], 36)}` present and one with it missing', 2)
        elif op == '!' and not binary and not self.tok(i + 1).sp and self.text(i + 1) != '!' and self.text(i - 1) != '!' and self.tok(i + 1).kind != 'end' and self.text(i + 1) not in (')', '>', ',', ';'):
            self.add(i, i, '', 'drop not', HINT['negate'].format(short(self.span(i + 1, self.chain_end(i + 1)))), 1)
        elif op in MATHS and binary and op != '//':
            around = self.tok(i - 1), self.tok(i + 1)
            if any(x.kind in ('str', 'open') for x in around) or (op in '+-*/%' and t.sp != self.tok(i + 1).sp) or self.string_sum(i):
                return
            if lang in ('rust', 'swift', 'kotlin', 'dart', 'java') and op == '+' and self.text(i - 1) in (':', '>'):
                return
            self.add(i, i, MATHS[op], 'swap maths', HINT['maths'], 1)
        elif op in ('++', '--') and not self.in_for_header(i):
            self.add(i, i, '--' if op == '++' else '++', 'swap maths', HINT['maths'], 1)
        elif op == '?' and i in self.colon and lang != 'ruby':
            a = self.chain_back(i - 1)
            if self.text(a - 1) in ('(', ',', '=', 'return', ':', '=>', '{', '[', '?', '') and self.text(a) != '!' and self.tok(a).kind == 'id' and self.t[a].text not in ('true', 'false'):
                self.add(a, a, '!', 'negate condition', HINT['negate'].format(short(self.span(a, i - 1))), 1, end=self.t[a].start)
        elif op == '[' and lang in ('js', 'ts', 'dart', 'ruby', 'php') and not binary and self.text(i - 1) in ('=', 'return', '??', '(', ',', '=>') and self.pair.get(i, i) > i + 1:
            e = self.pair[i]
            if self.text(e + 1) not in ('=', '=>', 'of', 'in', ':', '(') and self.parent[i] != -1 or self.text(i - 1) == '=':
                self.add(i, e, '[]', 'empty collection', HINT['list'], 4)

    def string_sum(self, i):
        """True when this + or - sits in a run of additions that includes a string."""
        for step in (-1, 1):
            j = i
            for _ in range(8):
                j = self.chain_back(j - 1) if step < 0 else self.chain_end(j + 1)
                if self.tok(j).kind in ('str', 'open') or self.tok(self.chain_end(j) if step < 0 else j).kind == 'str':
                    return True
                if self.text(j + step) != '+':
                    break
                j += step
        return False

    def tidy(self, i, member):
        """`code.trim()` becomes `code`."""
        w, lang = self.t[i].text, self.lang
        call = self.text(i + 1) == '(' and i + 1 in self.pair
        end = self.pair[i + 1] if call else i
        if not call and (lang != 'ruby' or not member):
            return
        inner = self.span(i + 2, end - 1) if end > i + 2 else ''
        after = self.text(end + 2) if self.text(end + 1) in ('.', '?.', '&.') else ''
        if after == 'split' and (lang != 'ruby' or self.text(end + 3) == '('):
            after = ''
        if lang in ('go', 'php'):
            if not inner or any(self.text(k) == ',' and self.parent[k] == i + 1 for k in range(i + 2, end)):
                return
            if lang == 'php' and not member and self.text(i - 1) not in ('function', 'new'):
                self.add(i, end, inner, 'drop clean-up', tidy_hint(w, inner), 2)
            # the last use of a Go import cannot go: the file would not compile
            elif lang == 'go' and self.text(i - 2) == 'strings' and sum(x.text == 'strings' and x.kind == 'id' for x in self.t) > 1:
                self.add(i - 2, end, inner, 'drop clean-up', tidy_hint(w, inner), 2)
            return
        if not member or self.text(i - 2) in ('this', 'self', 'super') or inner and w != 'trimmingCharacters' and not inner.startswith('Locale'):
            return
        a = self.chain_back(i - 2)
        caller = self.text(a - 2) if self.text(a - 1) == '(' and self.text(end + 1) in (')', ',') and lang in ('js', 'ts') else ''
        if not redundant(w, after, caller):
            self.add(i - 1, end, '.to_string()' if lang == 'rust' and w in CASES else '', 'drop clean-up', tidy_hint(w, self.span(a, i - 2)), 2)

    def outer_state(self, i):
        """Whether the bare name at i is a field or a module variable, not a local one."""
        if self.lang not in ('js', 'ts', 'dart', 'java', 'swift', 'kotlin', 'go'):
            return False
        if self.declared is None:
            self.declared = {}
            for j, t in enumerate(self.t):
                p = self.tok(j - 1)
                if t.kind == 'id' and (p.text in ('var', 'let') if self.lang in ('js', 'ts', 'swift', 'kotlin', 'go') else
                                       p.kind == 'id' and p.text not in CONTROL | BEFORE_EXPR or j - 1 in self.generic or p.text == ']' or p.text == '?' and j - 1 not in self.colon):
                    self.declared.setdefault(t.text, []).append(j)
        pos, outer = self.t[i].start, False
        around = [f for f in self.funcs if f.start <= pos < f.end]
        for j in self.declared.get(self.t[i].text, ()):
            if any(f.start <= self.t[j].start < f.end for f in around):
                return False
            outer = outer or self.parent[j] == -1 or self.braces.get(self.parent[j]) == 'class'
        return outer

    def state_change(self, i, e):
        """The statement `this.coupon = null`, whose target is tokens i..e, or `delete this.items[sku]`."""
        f, name = self.enclosing(self.t[i].start), self.span(i, e)
        gone = self.text(i) == 'delete'
        if gone:
            name, j = self.span(i + 1, e), e
        else:
            j = e + 1
            while j == e + 1 or not self.statement_end(j) and self.text(j + 1) != '}':
                if j + 1 >= len(self.t) or self.text(j + 1) in (',', ')', ']', ';'):
                    return
                j = self.pair.get(j + 1, j + 1) if self.text(j + 1) in ('(', '[', '{') else j + 1
        if not f or f.name in BUILDS or self.lang in ('java', 'dart') and f.name[:1].isupper() or IDLE.search(name) or STYLE.search(name) or LOG.match(self.text(i)):
            return
        if TEARDOWN.match(f.name) and self.span(e + 2, j) in NOTHING or i == e and not name.startswith('@') and not self.outer_state(i):
            return
        if self.lang in ('java', 'dart') and self.text(j + 1) == ';':
            j += 1  # `if (a) {}; else` does not compile
        self.out.append(Mutant(self.t[i].start, self.t[j].end, NOOP[self.lang], 'drop state change', HINT['state'].format(short(name, 40)), 1))

    def word(self, i, t):
        w, lang = t.text, self.lang
        member = self.text(i - 1) in ('.', '?.', '::', '->', '&.')
        key = self.text(i + 1) == ':' and i + 1 not in self.colon and lang not in ('ruby',)
        if w in SWAPS and self.text(i + 1) == '(' and (member or lang == 'swift' and w in ('min', 'max')) and self.pair.get(i + 1, 0) > i + 2:
            self.add(i, i, SWAPS[w], 'swap function', HINT['swap'].format(w, SWAPS[w]), 2)
        if w in TIDIES[lang]:
            self.tidy(i, member)
        if member or key:
            return
        if w in ('true', 'false'):
            self.add(i, i, 'false' if w == 'true' else 'true', 'swap true/false', HINT['bool'].format(w), 2)
        elif w in ('if', 'elsif', 'unless', 'guard'):
            self.condition(i)
        elif w in ('and', 'or') and lang in ('ruby', 'php') and self.is_operand(i - 1):
            self.add(i, i, 'or' if w == 'and' else 'and', 'swap and/or', logic_hint(*self.conditions(i)), 1)
        elif w == 'return':
            self.returns(i)
        elif w in ('throw', 'raise') and self.statement_start(i) and lang not in ('go', 'rust'):
            j = i
            while j + 1 < len(self.t) and not self.statement_end(j):
                j = self.pair.get(j + 1, j + 1) if self.text(j + 1) in ('(', '[', '{') else j + 1
            up = self.parent[i]
            rethrow = up > 0 and (self.text(up - 1) == 'catch' or self.text(up - 1) == ')' and self.text(self.pair.get(up - 1, 0) - 1) == 'catch')
            guard = lang == 'swift' and up > 0 and self.text(up - 1) == 'else'  # a guard has to leave
            if not rethrow and not guard:
                self.add(i, j, NOOP[lang], f'remove {w}', HINT['throw'], 1)
        elif w == 'catch':
            b = i + 1
            while b < i + 40 and self.text(b) not in ('{', ';', '}'):
                b = self.pair.get(b, b) + 1 if self.text(b) == '(' else b + 1
            if self.text(b) == '{' and self.pair.get(b, b) > b + 1 and not all(x.skip or x.text == ';' for x in self.t[b + 1:self.pair[b]]):
                self.add(b, self.pair[b], '{}', 'empty catch body', HINT['catch'], 1)
        elif w == 'await' and lang in ('js', 'ts', 'dart') and self.text(i - 1) not in ('return', '=>', 'for'):
            self.add(i, i, '', 'drop await', HINT['await'].format(short(self.span(i + 1, self.chain_end(i + 1)), 40)), 2, end=self.tok(i + 1).start)
        if w not in CONTROL | {'super', 'return', 'throw', 'raise', 'new', 'case', 'def', 'fn', 'func', 'fun', 'function'} or w in ('await', 'this'):
            if self.statement_start(i):
                e = self.chain_end(i + 1 if w == 'delete' else i)
                if w == 'delete' and lang in ('js', 'ts') or self.text(e + 1) == '=' and self.tok(e + 1).kind == 'p':
                    self.state_change(i, e)
                elif self.text(e) == ')' and self.t[e].kind == 'p' and self.statement_end(e) and not self.is_log(i) and self.text(self.chain_back(e)) not in ('super', 'exit'):
                    inner = i + 1 if w == 'await' else i
                    if not self.is_log(inner):
                        self.add(i, e, NOOP[lang], 'remove call', HINT['call'].format(short(self.span(inner, e), 40)), 1)

    def condition(self, i):
        lang = self.lang
        if self.text(i + 1) == '(' and lang not in ('go', 'rust', 'swift', 'ruby'):
            a, b = i + 2, self.pair.get(i + 1, i) - 1
        else:
            a = b = i + 1
            while b < len(self.t) and self.text(b) not in ('{', 'then', 'else', ';', ':=') and not (lang == 'ruby' and self.t[b].nl):
                b = self.pair.get(b, b) + 1 if self.text(b) in ('(', '[') else b + 1
            if self.text(b) in (';', ':='):
                return
            b -= 1
        if b < a or self.text(a) in ('let', 'var', 'case', '#', '!') or b >= len(self.t):
            return
        depth = self.parent[a]
        for k in range(a, b + 1):  # an operator inside gets its own mutant
            if self.parent[k] == depth and self.text(k) in ('<', '>', '<=', '>=', '==', '!=', '===', '!==', '&&', '||', 'and', 'or', 'let', ',', 'case', '=', '??') and k not in self.generic:
                return
        cond = self.span(a, b)
        if cond in ('true', 'false'):
            return
        self.add(a, b, f'!({cond})', 'negate condition', HINT['negate'].format(short(cond)), 1)

    def enclosing(self, pos):
        inside = [f for f in self.funcs if f.start <= pos < f.end]
        return inside[-1] if inside else None

    def returns(self, i):
        lang, nxt = self.lang, self.tok(i + 1)
        if nxt.kind == 'end' or nxt.text in (';', '}') and nxt.kind == 'p' or nxt.nl and lang in ASI:
            return
        if nxt.text in ('null', 'nil', 'undefined', 'false', 'true', '0', '0L') and self.statement_end(i + 1):
            return
        j = i
        while j + 1 < len(self.t) and not self.statement_end(j):
            j = self.pair.get(j + 1, j + 1) if self.text(j + 1) in ('(', '[', '{') else j + 1
        f = self.enclosing(self.t[i].start)
        hint = HINT['return'].format(f'`{f.name}`' if f else 'this')
        if lang in ('js', 'ts', 'ruby', 'php'):
            new = {'js': 'undefined', 'ts': 'undefined', 'ruby': 'nil', 'php': 'null'}[lang]
        else:
            new = zero(lang, f.ret) if f else None
            if lang == 'go' and f and re.search(r',\s*error\)$|^\(?\w* ?error\)?$', f.ret or ''):  # report success instead of the error
                last = j
                while last > i + 1 and not (self.text(last - 1) == ',' and self.parent[last - 1] == self.parent[i]):
                    last -= 1
                if self.span(last, j) not in ('nil', '') and not (last == i + 1 and self.text(j) == ')' and ',' in f.ret):
                    self.add(last, j, 'nil', 'swallow error', HINT['throw'], 1)
                return
            if new == '!':
                if any(self.text(k) in FLIP or self.text(k) in ('&&', '||', '!') for k in range(i + 1, j + 1)):
                    return
                new = f'!({self.span(i + 1, j)})'
        if new and self.span(i + 1, j) != new:
            self.add(i + 1, j, new, 'drop return value', hint, 2)

    def early_return(self, f):
        """Switches a whole function off when nothing it returns would show that."""
        lang, inner = self.lang, self.t[f.body + 1:f.stop]
        if f.expr or f.name in ('init', 'constructor', 'closure') or lang == 'ruby' or not inner or all(x.skip or x.text == ';' for x in inner):
            return
        if lang == 'rust':
            new = 'return;' if f.ret == 'void' else zero('rust', f.ret) and f'return {zero("rust", f.ret)};'
            if f.ret != 'void' and len(inner) < 4:
                return
        elif lang in ('js', 'ts', 'php'):
            new = 'return;'
            for k in range(f.body + 1, f.stop):
                if self.t[k].text in ('return', 'yield') and self.t[k].kind == 'id' and self.enclosing(self.t[k].start) is f:
                    return
        else:
            if (f.ret or '').replace(' ', '') not in ('void', 'Void', '()', 'Unit', 'Future<void>'):
                return
            new = {'java': 'if (true) return;', 'kotlin': 'if (true) return;'}.get(lang, 'return;')
        if not new:
            return
        if len(inner) and self.t[f.body + 1].text in ('return', 'throw'):
            return
        s = self.t[f.body].end
        self.out.append(Mutant(s, s, ' ' + new, 'return early', HINT['empty'].format(f'`{f.name}`') if f.ret in (None, 'void') or 'void' in new or new.endswith('return;') else HINT['return'].format(f'`{f.name}`'), 2))


# ---------------------------------------------------------------- entry

def plant(src, ext):
    """Returns (mutants sorted by position, functions). Raises SyntaxError for Python this interpreter cannot parse."""
    lang = LANGS[ext]
    if lang == 'py':
        out, funcs = plant_python(src)
    else:
        out, funcs = Code(src, lang, jsx=ext in ('.js', '.jsx', '.tsx')).plant()
    starts = [0] + [m.end() for m in re.finditer('\n', src)]
    seen, result = set(), []
    for m in sorted(out, key=lambda m: (m.start, m.rank)):
        key = (m.start, m.end, m.new)
        if key in seen or src[m.start:m.end] == m.new:
            continue
        seen.add(key)
        if re.search(r'pragma: no cover|istanbul ignore|c8 ignore|v8 ignore', src[src.rfind('\n', 0, m.start) + 1:].split('\n', 1)[0]):
            continue
        # an inserted statement belongs to the line that opens the function
        m.line = bisect_right(starts, max(m.start - 1, 0) if m.op == 'return early' and lang != 'py' else m.start)
        inside = [f for f in funcs if f.start <= m.start < f.end]
        m.func = max(inside, key=lambda f: f.start) if inside else None
        result.append(m)
    # when a function is one assignment, returning early and dropping the assignment are the same bug
    whole = {id(m.func): m.start for m in result if m.op == 'return early'}
    alone = lambda m: id(m.func) in whole and not src[whole[id(m.func)]:m.start].strip() and not src[m.end:m.func.end].strip(' \t\r\n;}')
    return [m for m in result if m.op != 'drop state change' or not alone(m)], funcs


def parses(src, ext):
    """Python only: whether the planted file still compiles. Other languages find out by running."""
    if LANGS[ext] != 'py':
        return True
    try:
        compile(src.lstrip('\ufeff'), 'x', 'exec', dont_inherit=True)
        return True
    except (SyntaxError, ValueError):
        return False


def probe(src, func):
    s, e, text = func.probe
    return src[:s] + text + src[e:]


def describe(src, m, width=110):
    """The change on one line, in words: qty [> becomes >=] 10"""
    a = src.rfind('\n', 0, m.start) + 1
    b = src.find('\n', m.end)
    b = len(src) if b < 0 else b
    if m.op == 'return early' and src[m.start - 1:m.start] in ('{', ')'):
        b = m.end
    old, new = short(src[m.start:m.end].strip(), 60), short(m.new.strip(), 60)
    before, after = src[a:m.start].lstrip(), ' '.join(src[m.end:b].split('\n')[0].split())
    if not old:
        change = f'[{new} added]'
    elif not new or m.op.startswith('remove ') or m.op == 'drop state change':
        change = f'[{old} removed]'
    else:
        change = f'[{old} becomes {new}]'
    room = max(width - len(change), 30)
    if len(before) > room * 2 // 3:
        before = '…' + before[-(room * 2 // 3):]
    left = room - len(before)
    gap = ' ' if (src[m.end:m.end + 1] == ' ' or src[m.start:m.end].endswith(' ')) and after else ''
    if m.new.startswith(' ') and not old:
        before += ' '
    if len(after) > left:
        after = after[:max(left, 0)] + '…'
    return before + change + gap + after
