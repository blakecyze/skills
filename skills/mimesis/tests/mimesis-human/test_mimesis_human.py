"""Run with: python3 -m unittest discover -s skills/mimesis/tests/mimesis-human"""

import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

PY = os.environ.get("TEST_PYTHON", sys.executable)
SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "skills", "mimesis-human", "scripts")

# Human writing that must stay silent: three public domain openings and three plain modern pieces.
HUMAN = {
    "lincoln": "But, in a larger sense, we can not dedicate, we can not consecrate, we can not hallow this ground. The brave men, living and dead, who struggled here, have consecrated it, far above our poor power to add or detract. The world will little note, nor long remember what we say here, but it can never forget what they did here.",
    "jerome": "It is a most extraordinary thing, but I never read a patent medicine advertisement without being impelled to the conclusion that I am suffering from the particular disease therein dealt with in its most virulent form. I like work: it fascinates me. I can sit and look at it for hours. I love to keep it by me: the idea of getting rid of it nearly breaks my heart.",
    "melville": "Call me Ishmael. Some years ago, never mind how long precisely, having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world. With a philosophical flourish Cato throws himself upon his sword; I quietly take to the ship. There is nothing surprising in this.",
    "rant": "so I finally worked out why the build was taking 9 minutes. someone (me, in March) had put the image optimiser in the postinstall step, so CI was re-encoding 340 PNGs on every single run and then throwing them away.\n\nmoved it behind a hash check. 1m50 now. I'd feel smarter if I hadn't spent two evenings blaming webpack.",
    "letter": "I am writing about the crossing on Mill Lane, outside the primary school. The lights have been out since 9 November. I reported it by phone on the 10th and again on the 21st, and both times was told that an engineer would attend within five working days.\n\nPlease let me know the date on which the lights will be repaired.",
    "changelog": "## 2.6.0\n\nExports keep their folder structure now. Before this, exporting a project with two files called index.md gave you one file called index.md, which a few of you noticed the hard way.\n\n- Paste an image straight into a note. PNG and JPEG only for now.\n- Fixed: undo after a drag put the block back in the wrong column.",
}

# One planted habit each, and the kind that must be reported.
PLANTED = {
    "dash": "The cache was cold \u2014 every request went to Postgres.",
    "flip": "The tool isn't a dashboard. It's a compass.",
    "punchline": "We cut the build from 9 minutes to 2 by dropping one step. And that changes everything.",
    "question": "We shipped it on 4 March to 30 people. The result? Nobody used it.",
    "reveal": "The catch: it only runs on macOS 13.",
    "stacked": "They name it. They track it. They own it.",
    "candour": "Here's the thing about migrations, they fail on Fridays.",
    "signpost": "Let's dive in to the 2.4 release and see what moved.",
    "inflated": "The release stands as a testament to four months of work.",
    "sales": "Unlock the full potential of your calendar with 3 clicks.",
    "sign-off": "The patch is in 2.4.1. I hope this helps!",
    "leftover": "Here's a revised version of your post about the 12 March outage.",
    "tail": "We added 14 tests, underscoring our care for quality.",
    "bold-lead": "- **Fast:** runs in 2 ms\n- **Small:** 4 KB\n- **Typed:** ships types",
    "emoji": "- \U0001f680 Ships in 2 ms\n- \U0001f525 Weighs 4 KB",
    "empty": "We are focused on improving the overall experience for everyone. This update brings better performance, smoother workflows and a clearer path to value for teams of every size, and we will continue to refine quality as we grow. Our commitment to innovation and collaboration remains strong across the whole organisation.",
}


def run(script, *args, stdin=None):
    p = subprocess.run([PY, os.path.join(SCRIPTS, script), *args], input=stdin, capture_output=True, text=True, encoding="utf-8", timeout=30)
    return p.returncode, p.stdout, p.stderr


class Folder(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="mimesis test ")  # a space in every path
        self.addCleanup(self.tmp.cleanup)

    def write(self, name, text):
        path = os.path.join(self.tmp.name, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return path


class Lint(Folder):
    def kinds(self, text, *args):
        code, out, err = run("lint.py", "-", "--json", *args, stdin=text)
        self.assertIn(code, (0, 4), err)
        return {f["kind"] for f in json.loads(out)[0]["findings"]}

    def test_human_writing_is_silent(self):
        for name, text in HUMAN.items():
            with self.subTest(name):
                self.assertEqual(self.kinds(text), set())

    def test_planted_habits_are_found(self):
        for kind, text in PLANTED.items():
            with self.subTest(kind):
                self.assertIn(kind, self.kinds(text))

    def test_doubtful_words_need_company(self):
        self.assertEqual(self.kinds("The harness holds a robust clamp and 4 bolts."), set())
        self.assertIn("word", self.kinds("A robust, comprehensive and intuitive ecosystem to streamline your 4 projects."))

    def test_dash_rule(self):
        self.assertEqual(self.kinds("It was cold \u2014 very cold.", "--allow-dashes"), set())
        self.assertEqual(self.kinds("Open pages 3\u20135, then run `git log --oneline` or pass --json.\n\n- name - what it does"), set())
        self.assertIn("dash", self.kinds("| a | b |\n|---|---|\n| cold \u2014 very | x |\n\nSome text."))

    def test_code_and_quotes_are_not_the_writer(self):
        self.assertEqual(self.kinds("Run this first.\n\n```\necho 'delve \u2014 unlock the full potential'\n```\n\n> Let's dive in and delve!\n\nThen restart the server, wait for port 4000, and load the page again."), set())
        self.assertEqual(self.kinds('He told me to stop writing "delve" in reports.'), set())

    def test_bad_section_in_a_long_file(self):
        long = "\n\n".join(HUMAN.values()) + "\n\n" + PLANTED["empty"] + "\n\n" + "\n\n".join(HUMAN.values())
        self.assertIn("empty", self.kinds(long))

    def test_facts(self):
        src = self.write("notes.md", "p95 from 4.2s to 610ms. 1.2k users. Priya found the rounding bug. We pooled connections with pgbouncer.")
        good = self.write("good.md", "p95 was 4.2 seconds and is now 610ms, for 1,200 users. PgBouncer pools the connections. [need: ship date]")
        code, out, _ = run("lint.py", good, "--from", src)
        self.assertEqual(code, 0, out)
        self.assertIn("ship date", out)
        self.assertIn("Priya", out)  # dropped, worth a mention and no more
        bad = self.write("bad.md", 'p95 fell 87% thanks to PgBouncer and Redis. "It changed how I run my shop," says Maria. Tomasz found the rest.')
        code, out, _ = run("lint.py", bad, "--from", src, "--json")
        self.assertEqual(code, 4)
        new = " ".join(f["text"] for f in json.loads(out)[0]["new_facts"])
        for claim in ("87%", "Redis", "Maria", "Tomasz", "changed how I run"):
            self.assertIn(claim, new)

    def test_invented_first_person(self):
        src = self.write("n.md", "The linter flagged 81% of 754 human passages.")
        _, out, _ = run("lint.py", "-", "--from", src, stdin="The linter flagged 81% of 754 human passages. I used it for years.")
        self.assertIn("speaks as I", out)

    def test_bad_input(self):
        self.assertEqual(run("lint.py")[0], 2)
        self.assertEqual(run("lint.py", "--nope")[0], 2)
        self.assertEqual(run("lint.py", "missing.md")[0], 1)
        self.assertEqual(run("lint.py", self.write("empty.md", ""))[0], 1)
        for script in ("lint.py", "voice.py"):
            self.assertEqual(run(script, "--help")[0], 0)


class Voice(Folder):
    def learn(self, text=None, *args):
        out = os.path.join(self.tmp.name, "voice.json")
        sample = self.write("sample.md", text or "\n---\n".join([HUMAN["rant"], HUMAN["changelog"], HUMAN["letter"], HUMAN["rant"].replace("build", "deploy")]))
        return out, run("voice.py", "learn", sample, "--out", out, *args)

    def test_learn_is_private_and_honest_about_size(self):
        out, (code, text, err) = self.learn()
        self.assertEqual(code, 0, err)
        self.assertIn("THIN", text)
        self.assertIn("never commit", text)
        self.assertEqual(stat.S_IMODE(os.stat(out).st_mode) & 0o077, 0)
        with open(out, encoding="utf-8") as f, open(os.path.join(self.tmp.name, "sample.md"), encoding="utf-8") as g:
            excerpts, sample = json.load(f)["excerpts"], g.read()
        self.assertTrue(excerpts)
        for e in excerpts:
            self.assertIn(e, sample)

    def test_warns_inside_a_repository(self):
        os.mkdir(os.path.join(self.tmp.name, ".git"))
        self.assertIn("inside a git repository", self.learn()[1][1])

    def test_machine_samples_are_left_out(self):
        machine = " ".join(PLANTED[k] for k in ("flip", "punchline", "question", "sales", "sign-off", "candour"))
        _, (code, text, _) = self.learn("\n---\n".join([HUMAN["rant"], HUMAN["letter"], machine]))
        self.assertEqual(code, 0)
        self.assertIn("LEFT OUT", text)
        self.assertNotIn("compass", text)
        self.assertNotIn("LEFT OUT", self.learn("\n---\n".join([HUMAN["rant"], HUMAN["letter"], machine]), "--keep-all")[1][1])

    def test_compare(self):
        out, _ = self.learn()
        code, text, _ = run("voice.py", "compare", "-", out, stdin=HUMAN["letter"])
        self.assertEqual(code, 0, text)
        code, text, _ = run("voice.py", "compare", "-", out, stdin=(PLANTED["empty"] + " ") * 2)
        self.assertEqual(code, 4)
        self.assertIn("plainer words", text)

    def test_bad_input(self):
        self.assertEqual(run("voice.py", "learn")[0], 2)
        self.assertEqual(run("voice.py", "learn", self.write("tiny.md", "Too short."))[0], 1)
        self.assertEqual(run("voice.py", "show", self.write("x.json", "{}"))[0], 1)
        self.assertEqual(run("voice.py", "compare", "-", os.path.join(self.tmp.name, "none.json"), stdin="hi")[0], 1)


if __name__ == "__main__":
    unittest.main()
