import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parents[2] / 'skills/litmus-tests/scripts'))
import plant


def bugs(ext, src):
    return [plant.describe(src, m, 400) for m in plant.plant(src, ext)[0]]


def ops(ext, src):
    return [m.op for m in plant.plant(src, ext)[0]]


def names(ext, src):
    return [f.name for f in plant.plant(src, ext)[1]]


class Finds(unittest.TestCase):
    def test_python_operators(self):
        got = bugs('.py', 'def f(a, b):\n    if a < b and not b:\n        return a + 1\n')
        for want in ('if a [< becomes <=] b and not b:', 'if a < b [and becomes or] not b:', 'if a < b and [not removed] b:', 'return a [+ becomes -] 1', 'return [a + 1 becomes None]', 'return a + [1 becomes 2]'):
            self.assertIn(want, got)

    def test_python_statements(self):
        src = 'async def f(q):\n    try:\n        await q.put(1)\n    except OSError:\n        q.x = True\n    raise ValueError("no")\n'
        self.assertEqual(sorted(set(ops('.py', src))), ['drop await', 'empty except body', 'off by one', 'remove call', 'remove raise', 'return early', 'swap true/false'])

    def test_javascript(self):
        src = 'function f(a) {\n  if (!a || a.n >= 3) throw new Error("x < 1");\n  save(a);\n  return a.ok ? "y" : "n";\n}\n'
        got = bugs('.js', src)
        for want in ('if ([! removed]a || a.n >= 3) throw new Error("x < 1");', 'if (!a || a.n [>= becomes >] 3) throw new Error("x < 1");', '[save(a) removed];', 'return [! added]a.ok ? "y" : "n";'):
            self.assertIn(want, got)

    def test_every_language_has_a_boundary_and_a_name(self):
        for ext, src, name in (
                ('.dart', 'int f(int a) { return a > 3 ? 1 : 2; }', 'f'), ('.swift', 'func f(_ a: Int) -> Int { return a > 3 ? 1 : 2 }', 'f'),
                ('.go', 'func (c *Cart) F(a int) int {\n\tif a > 3 {\n\t\treturn 1\n\t}\n\treturn 2\n}', 'F'), ('.rs', "fn f<'a>(a: &'a i32) -> i32 { if *a > 3 { 1 } else { 2 } }", 'f'),
                ('.java', 'class A { int f(int a) { return a > 3 ? 1 : 2; } }', 'f'), ('.kt', 'fun f(a: Int): Int { return if (a > 3) 1 else 2 }', 'f'),
                ('.rb', "def f(a)\n  a > 3 ? 1 : 2\nend\n", 'f'), ('.php', '<?php function f($a) { return $a > 3 ? 1 : 2; }', 'f'), ('.tsx', 'const f = (a: number) => a > 3 ? 1 : 2;', 'f')):
            with self.subTest(ext):
                self.assertIn('boundary', ops(ext, src))
                self.assertEqual(names(ext, src), [name])

    def test_state_that_is_stored_or_reset(self):
        cases = (
            ('.py', 'class A:\n    def f(self, code):\n        self.items[code] = 1\n        self.coupon = None\n        del self.items[code]\n        return 1\n', ['self.items[code] = 1', 'self.coupon = None', 'del self.items[code]']),
            ('.js', 'let n = 1;\nclass A { f(code) { this.coupon = code; this.items = []; n = 0; delete this.items[code]; return 1; } }', ['this.coupon = code', 'this.items = []', 'n = 0', 'delete this.items[code]']),
            ('.ts', 'class A { f(code: string): number {\n  this.coupon = code as string\n  this.items = {\n    a: 1,\n  }\n  return 1 } }', ['this.coupon = code as string', 'this.items = { a: 1, }']),
            ('.dart', 'class A { String? _coupon; int f(String c) { var x = 1; x = 2; _coupon = c; this._coupon = null; return 1; } }', ['_coupon = c;', 'this._coupon = null;']),
            ('.java', 'class A { String coupon; int f(String c) { int x = 1; x = 2; if (x > 1) coupon = c; else this.coupon = null; return 1; } }', ['coupon = c;', 'this.coupon = null;']),
            ('.swift', 'class A {\n  var coupon: String?\n  func f(c: String) -> Int {\n    var x = 1\n    x = 2\n    coupon = c\n    self.coupon = nil\n    return 1\n  }\n}', ['coupon = c', 'self.coupon = nil']),
            ('.kt', 'class A {\n  var coupon: String? = null\n  fun f(c: String): Int {\n    coupon = c\n    this.coupon = null\n    return 1\n  }\n}', ['coupon = c', 'this.coupon = null']),
            ('.go', 'func (c *Cart) F(s string) int {\n\tx := 1\n\tx = 2\n\tc.coupon = s\n\tc.items[s] = 1\n\treturn 1\n}', ['c.coupon = s', 'c.items[s] = 1']),
            ('.rs', 'impl Cart { fn f(&mut self, s: S) -> i32 { let mut x = 1; x = 2; self.coupon = None; 1 } }', ['self.coupon = None']),
            ('.rb', 'def f(code)\n  x = 2\n  @coupon = code if code\n  self.items = []\n  1\nend\n', ['@coupon = code', 'self.items = []']),
            ('.php', '<?php class A { function f($c) { $x = 2; $this->coupon = $c; $this->items[] = 3; return 1; } }', ['$this->coupon = $c', '$this->items[] = 3']))
        for ext, src, want in cases:
            with self.subTest(ext):
                got = [plant.short(src[m.start:m.end], 60) for m in plant.plant(src, ext)[0] if m.op == 'drop state change']
                self.assertEqual(got, want)

    def test_input_clean_up(self):
        for ext, src, want in (
                ('.py', 'x = code.strip().upper()\ny = url.rstrip("/")\n', ['x = code[.strip() removed].upper()', 'x = code.strip()[.upper() removed]', 'y = url[.rstrip("/") removed]']),
                ('.js', 'const x = code.trim().toLowerCase();', ['const x = code[.trim() removed].toLowerCase();', 'const x = code.trim()[.toLowerCase() removed];']),
                ('.java', 'class A { String x = c.trim().toUpperCase(Locale.ROOT); }', ['class A { String x = c[.trim() removed].toUpperCase(Locale.ROOT); }', 'class A { String x = c.trim()[.toUpperCase(Locale.ROOT) removed]; }']),
                ('.dart', 'var x = c.trim();', ['var x = c[.trim() removed];']), ('.kt', 'val x = c.uppercase()', ['val x = c[.uppercase() removed]']),
                ('.swift', 'let x = c.trimmingCharacters(in: .whitespaces)', ['let x = c[.trimmingCharacters(in: .whitespaces) removed]']),
                ('.rs', 'fn f(c: &str) { g(c.to_lowercase()) }', ['fn f(c: &str) { g(c[.to_lowercase() becomes .to_string()]) }']),
                ('.rb', 'x = c.strip.downcase\n', ['x = c[.strip removed].downcase', 'x = c.strip[.downcase removed]']),
                ('.go', 'var x = strings.ToUpper(strings.TrimSpace(c))', ['var x = [strings.ToUpper(strings.TrimSpace(c)) becomes strings.TrimSpace(c)]', 'var x = strings.ToUpper([strings.TrimSpace(c) becomes c])']),
                ('.php', '<?php $x = trim($c);', ['$x = [trim($c) becomes $c];'])):
            with self.subTest(ext):
                got = [plant.describe(src, m, 400) for m in plant.plant(src, ext)[0] if m.op == 'drop clean-up']
                self.assertEqual([g.replace('<?php ', '') for g in got], want)

    def test_go_swallows_the_error(self):
        self.assertIn('return 0, [errors.New("x") becomes nil]', bugs('.go', 'func F() (int, error) {\n\treturn 0, errors.New("x")\n}'))

    def test_hints_name_the_real_operands(self):
        hints = [m.hint for m in plant.plant('def f(age):\n    return age >= 18\n', '.py')[0]]
        self.assertIn('assert the outcome when `age` is exactly `18`', hints)
        self.assertIn('assert the outcomes when `age` is 18 and when it is 19', hints)


class StaysQuiet(unittest.TestCase):
    def silent(self, ext, src):
        self.assertEqual(bugs(ext, src), [])

    def test_text_that_only_looks_like_code(self):
        self.silent('.js', '// a < b && true\n/* 1 + 1 */\nconst re = /a<b && "1/;\n')
        self.silent('.py', '"""a < b and True"""\n# 1 + 1\nfrom a import b\n')
        self.silent('.rs', "// a < b\nconst A: char = '<';\n#[cfg(test)]\nmod t { fn f() { assert!(1 < 2); } }\n")
        self.silent('.tsx', "const a = <p className={x ? 'a' : 'b'} title=\"it's\">Don't stop, 1 of 2</p>;\n")

    def test_types_are_not_values(self):
        self.silent('.ts', "type A = 'x' | 1 | true;\ninterface B { n: 5; f?: (a: true) => void }\ndeclare const c: 7;\nlet d: Map<string, Array<1>>;\nlet e = d as Map<string, 5>;\n")
        self.silent('.py', 'from typing import Literal\ndef f(a: Literal["x", 1]) -> Literal[True]: ...\n')
        self.silent('.java', 'class A { Map<String, List<Integer>> m; }')

    def test_logging_and_timers(self):
        self.silent('.js', "console.log('a', 1 + 2, a < b);\n")
        self.assertNotIn('off by one', ops('.js', 'setTimeout(go, 500);\n'))
        self.assertEqual(ops('.py', 'def f():\n    logger.info("a %s", 1 + 2)\n'), [])

    def test_bugs_that_change_nothing(self):
        for ext, src in (('.js', 'const m = a < b ? a : b;'), ('.js', 'if (x > best) best = x;'), ('.py', 'm = a if a < b else b\n'), ('.py', 'if x > best:\n    best = x\n')):
            with self.subTest(src):
                self.assertNotIn('boundary', ops(ext, src))

    def test_state_nobody_would_miss(self):
        for ext, src in (
                ('.py', 'class A:\n    def __init__(self, a):\n        self.a = a\n    def close(self):\n        self.a = None\n        go()\n    def get(self, k):\n        self._cache[k] = 1\n        x = 2\n        return x\n'),
                ('.js', 'module.exports = f;\nclass A { constructor(a) { this.a = a; } get(k) { let x; x = 2; this.cache[k] = 1; el.style.color = c; return x; } }'),
                ('.dart', 'class A { int a = 0; A(int b) { a = b; } void initState() { a = 1; go(); } int f(int a) { a = 2; return a; } }'),
                ('.java', 'class A { int a; A(int b) { this.a = b; } int f(int a) { a = 2; return a; } }')):
            with self.subTest(ext):
                self.assertNotIn('drop state change', ops(ext, src))
        # returning early from a one-line function is already the same bug
        self.assertEqual(ops('.py', 'class A:\n    def reset(self):\n        self.a = None\n'), ['return early'])

    def test_clean_up_the_next_step_repeats(self):
        for ext, src in (('.py', 'n = int(s.strip())\nw = s.strip().split()\nt = s.lower().title()\n'), ('.js', 'const n = Number(s.trim()), m = parseInt(s.trim(), 10);'), ('.rb', 'n = s.strip.to_i\n'), ('.go', 'var x = strings.TrimSpace(s)')):
            with self.subTest(ext):
                self.assertNotIn('drop clean-up', ops(ext, src))
        self.assertIn('drop clean-up', ops('.py', 'w = s.strip().split(",")\n'))

    def test_for_loop_counters_are_not_reversed(self):
        self.assertNotIn('swap maths', ops('.js', 'for (let i = 0; i < n; i++) {}'))
        self.assertNotIn('swap maths', ops('.go', 'func f() {\n\tfor i := 0; i < n; i++ {\n\t}\n}'))
        self.assertIn('swap maths', ops('.js', 'i++;'))

    def test_joining_text_is_not_maths(self):
        self.assertEqual(ops('.js', "const a = b + 'x' + c;"), [])
        self.assertEqual(ops('.java', 'class A { String a = b + c.d() + "x"; }'), [])

    def test_ignored_lines(self):
        self.silent('.py', 'if a < b:  # pragma: no cover\n    pass\n')
        self.silent('.py', 'try:\n    import x\nexcept ImportError:\n    x = 1\n')


class Text(unittest.TestCase):
    def test_applies_after_accents_and_emoji(self):
        src = 'x = "é🙂"; y = "ü" if a < 3 else b\n'
        m = next(m for m in plant.plant(src, '.py')[0] if m.op == 'boundary')
        self.assertEqual(m.apply(src), src.replace('a < 3', 'a <= 3'))

    def test_probe_keeps_docstring_and_one_liners(self):
        for src in ('def f():\n    """Doc."""\n    if a:\n        b()\n', 'def f(): return a()\n', 'def f():\n    @x\n    def g(): pass\n    return g\n'):
            fn = plant.plant(src, '.py')[1][0]
            space = {}
            exec(plant.probe(src, fn), space)
            with self.assertRaisesRegex(RuntimeError, 'litmus probe'):
                space['f']()

    def test_broken_input_does_not_crash(self):
        for ext in plant.LANGS:
            for src in ('', '(', '"', '`${', '<a', '}}))', '/*', "'''", '<?php <<<X', 'if (', 'a ? b', 'return', '%w['):
                with self.subTest(ext=ext, src=src):
                    try:
                        plant.plant(src, ext)
                    except SyntaxError:
                        self.assertEqual(ext, '.py')


if __name__ == '__main__':
    unittest.main()
