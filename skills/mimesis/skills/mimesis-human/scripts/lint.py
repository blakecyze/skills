#!/usr/bin/env python3
"""Finds the habits that make writing read as machine-made. Reports only, never edits."""

import collections
import json
import re
import statistics
import sys

sys.dont_write_bytecode = True
from prose import Fail, blocks, main, read, words  # noqa: E402

HELP = """lint: find machine habits in a draft, and check its facts against the source.

  python3 lint.py <draft.md|-> [more files] [options]

Options
  --from FILE      The original text or notes, repeatable. Also reports old and new size, facts the
                   draft added, and facts it dropped
  --voice FILE     A voice.json from voice.py. Habits the person really has are not reported
  --allow-dashes   Turn off the zero dash house rule
  --json           Findings as JSON

Exit 0 clean, 1 could not read, 2 bad command, 4 problems found."""

# What to do about each kind. The wording is what the agent reads, so it names the repair.
FIX = {
    "dash": "house rule: rebuild the sentence, do not swap in another mark",
    "flip": "say what it is and drop the thing it is not",
    "punchline": "cut it, the sentence before already landed",
    "question": "delete the question, keep the answer",
    "reveal": "drop the build-up and state it",
    "stacked": "join some of these into one longer sentence",
    "triad": "keep the one or two items that carry weight",
    "tail": "give the -ing claim its own sentence with evidence, or cut it",
    "candour": "cut, it announces honesty and adds none",
    "signpost": "cut, start with the thing itself",
    "inflated": "say what happened and let the reader size it",
    "sales": "replace with a fact the reader could check",
    "sign-off": "stop where the content stops",
    "leftover": "assistant or template text, remove",
    "bold-lead": "write prose, or plain bullets without the bold label",
    "emoji": "remove the emoji markers",
    "title-case": "use sentence case in headings",
    "word": "use the plain word",
    "idiom": "stock phrase of current models, say it plainly",
    "even": "lengths are too regular, let the content set them",
    "empty": "add facts, ask for them, or cut. Rewording will not fix this",
}

S, M = 2, 1  # sure: always reported. maybe: a person might write it, so reported only in company.
START = r"^(?:And |But |So |Because |Now |Well, )?"
NOUN = r"(?:result|results|outcome|upshot|catch|kicker|twist|takeaway|lesson|secret|trick|best part|worst part|bottom line|punchline|payoff|truth|reality)"

# (kind, strength, pattern), matched inside one sentence at a time.
PATTERNS = [
    ("flip", S, r"\b(?:is|are|was|were)(?:n't| not) (?:just |only |merely |simply |about )?[^,.;:]{2,35}[,;] (?:it|they|that|this)(?:'s|'re|(?: is| are| was| were) (?:an?|the|about|just|how))\b"),
    ("flip", S, r"\bless (?:about |of )?[^,.;:]{2,50}(?:,| and) more (?:about|of an?)\b"),
    ("flip", S, r"\b(?:not|n't) (?:just|merely|simply) [^.;:!?]{2,90}?(?:, | )but\b"),
    ("flip", S, r"\bmore than (?:just )?an? [^.;:!?]{2,40}(?:, |; )(?:it|this|we)(?:'s|'re| is| are)\b"),
    ("flip", S, r"\bnot because\b[^.;:!?]{2,80}\bbut because\b"),
    ("flip", S, r"^(?:But )?in reality, (?:it|they|this|that|what)\b"),
    ("flip", M, r"\bnot only\b[^.;:!?]{2,90}\bbut\b"),
    ("flip", M, r"\b(?:is|are|was|were)(?:n't| not) (?:just|merely|simply)\b"),
    ("flip", M, r"\bmore than just\b"),
    ("flip", M, r", not (?:an? |the |just )?[\w'-]+(?: [\w'-]+){0,3}[.!]$"),
    ("punchline", S, START + r"(?:that|this|it)(?: really| still)? (?:matters|changes everything|changed everything|makes all the difference|shows|adds up|is everything)[.!]$"),
    ("punchline", S, START + r"(?:that|this)(?:'s| is) (?:the |exactly the |what |where |when )?(?:whole |real |entire )?(?:point|work|job|secret|magic|difference|power|unlock|game|gap|shift|craft|goal|art|win|beauty|trick)(?: of [\w ]{2,25})?[.!]$"),
    ("punchline", S, r"^(?:Full stop|Period|Every single time|Every\. Single\. Time|No exceptions|Let that sink in|Read that again|Simple as that|And that's okay|Game over|Mic drop)[.!]$"),
    ("punchline", M, r"^That's it[.!]$"),
    ("punchline", S, r"\b(?:and|but) it (?:really )?shows[.!]$|\b(?:is|was|that,? too,?|perhaps that,? too,? is) (?:exactly |precisely )?the (?:whole |entire )?point[.!]$"),
    ("punchline", M, r"^(?:And |But )?(?:that's|this is) (?:your|our|the|my) [\w-]+(?: [\w-]+)?[.!]$"),
    ("question", S, r"^(?:And |But )?(?:the|my|our) (?:\w+ )?" + NOUN + r"\?"),
    ("question", S, r"^(?:Sound familiar|Why does (?:this|that|it) matter|The \w+ \w+|So,? what (?:does|do|did) (?:this|that|it) (?:mean|look like)[^?]{0,40}|So,? what (?:changed|now|gives))\?"),
    ("question", M, r"^(?:And |But )?what if [^?]{8,120}\?"),
    ("reveal", S, START + r"(?:the|my|our) (?:\w+ )?" + NOUN + r"(?: is(?: simple| clear)?)?: ?\w"),
    ("reveal", S, r"\b(?:one thing (?:is|was|became) clear|(?:started|began|starts|begins) with a simple \w+)\b"),
    ("reveal", S, r"^Here(?:'s| is) (?:what (?:makes|most|nobody|no one|changed|actually|really|the best)|why (?:that|this|it) matters)\b"),
    ("reveal", M, r"^Here(?:'s| is) (?:what|how|why)\b[^.]{0,80}:"),
    ("candour", S, r"\bhere(?:'s| is) (?:the|an?) (?:\w+ )?(?:thing|kicker|catch|twist|truth|rub|part (?:nobody|no one)|secret)\b"),
    ("candour", S, r"\blet(?:'s| me) be (?:honest|real|clear|blunt)\b|\b(?:uncomfortable|hard|ugly|quiet|inconvenient) truth\b|\bnobody(?:'s| is)? (?:talks?|talking) about\b|\bno one (?:talks|is talking) about\b"),
    ("candour", S, r"\bunpopular opinion\b|\bhot take\b|\bplot twist\b|\bspoiler(?: alert)?:"),
    ("candour", S, r"^(?:And )?honestly\?|\b(?:my|an|the) honest (?:take|answer|opinion|advice)\b"),
    ("candour", S, r"\bquiet(?:ly)? (?:becom|reshap|chang|transform|revolution|power|build|break|radical|confiden|kill|erod|brillian|dimming|rebell|shift|crisis|epidemic)\w*"),
    ("candour", S, r"\bthere(?:'s| is) something \w+ly \w+ about\b|\ba particular kind of\b"),
    ("candour", M, r"\b(?:quietly|honestly|genuinely|truly|deeply|profoundly|incredibly)\b"),
    ("signpost", S, r"\blet(?:'s| us) (?:dive|delve|unpack|break (?:it|this|that) down|dig in|take a closer look)\b|\bwithout further ado\b|\bbuckle up\b|\bkey takeaways?\b"),
    ("signpost", S, r"\b(?:this|the) (?:article|post|guide|blog post) (?:will )?(?:explores?|delves?|dives?|unpacks?)\b"),
    ("signpost", S, r"\b(?:doesn't|don't|does not|rarely) (?:get|gets) (?:enough|the) attention\b|\b(?:I've|I have) been thinking (?:a lot )?about (?:this|that|it|how|what)\b"),
    ("signpost", S, r"\bwe'll walk (?:you )?through\b|\beverything you need to know\b|^Let's get started!|^Worth noting:"),
    ("signpost", M, r"\bdoes(?:n't| not) have to be\b|\b(?:feel|seem|be) (?:overwhelming|daunting|intimidating)\b|^By the end\b|\bbest practices\b|\b(?:two|three|four|a few) things(?: (?:are|to)\b[^.]{0,30})?[.:]$|^The (?:interesting|important|key|tricky|good|hard) (?:part|thing|bit)\b|^Looking ahead\b|\bcomes down to\b|\bthe mistake (?:I|most)\b|\b(?:many|most) (?:people|developers|teams) (?:overlook|miss|forget|get wrong)\b"),
    ("signpost", M, r"\bin (?:conclusion|summary|essence|short)\b|\bat its core\b|\bthat (?:being )?said\b|\bat the end of the day\b|\bwhen it comes to\b|\blet's (?:explore|look at|start)\b"),
    ("signpost", M, r"\bit(?:'s| is) (?:worth (?:noting|mentioning|remembering)|(?:important|crucial|essential|vital) (?:to|that))\b"),
    ("inflated", S, r"\b(?:stands?|serves?|acts?) as (?:a|an) (?:\w+ )?(?:testament|reminder|beacon|cornerstone|catalyst|bridge|foundation)\b|\btestament to\b"),
    ("inflated", S, r"\b(?:marks?|represents?|signals?|reflects?|is|it's) an? (?:significant|pivotal|fundamental|profound|broader|seismic|defining|turning|bold new|major) (?:milestone|shift|moment|step|chapter|turning point|change in how|departure|leap|point)\b"),
    ("inflated", S, r"\bplay(?:s|ed|ing)? an? (?:crucial|pivotal|vital|transformative|instrumental) role\b|\bin today's fast[- ]\w+|\bin today's (?:\w+[- ])?(?:\w+[- ])?(?:world|landscape|age|era|market|environment|economy)\b"),
    ("inflated", S, r"\bever-evolving\b|\bat the (?:intersection|forefront) of\b|\bpush(?:es|ing)? (?:the )?boundaries\b|\bchanges? everything\b|\breshap(?:e|ed|es|ing) (?:everything|the way|how)\b|\brais(?:es|ing) important questions\b|\bmore (?:important|relevant) than ever\b"),
    ("inflated", S, r"\bthe start of (?:a new|something)\b|\bis here to stay\b|\bspeaks? for (?:itself|themselves)\b|\blay(?:s|ing)? the (?:groundwork|foundation) for\b|\bthe (?:real|deeper) (?:issue|problem|story|question|challenge) (?:ran|runs|lies|goes) deeper\b|\bthe real \w+ (?:ran|runs) deeper\b"),
    ("inflated", S, r"\bsomething (?:far |much )?(?:more|deeper|bigger|greater) (?:profound|meaningful|important|than)\b|\ba meditation on\b|\bin its own right\b|\bwhat it means to\b|\bmake a (?:real|lasting|meaningful) (?:difference|impact)\b|\bone (?:child|person|day|step|family|life|conversation|customer|story|user|smile|community|block|commit) at a time\b|\b(?:brighter|better) (?:future|tomorrow)\b|\bdidn't happen overnight\b|\bmissed opportunity\b"),
    ("inflated", M, r"\bplay(?:s|ed)? an? (?:key|important|critical|significant|central) role\b|\bever-(?:changing|growing)\b|\bat the heart of\b|\ba new (?:era|chapter|way of)\b|\bhow (?:we|you|teams|people) (?:think about|work)\b|\bthe (?:power|future|art|beauty) of\b|\ba wide range of\b"),
    ("sales", S, r"\b(?:unlock|harness|unleash)(?:s|es|ing|ed)? (?:the |your |their |its |new |our )*(?:full |true |real )?(?:potential|power|value|creativity|possibilities|opportunit\w+|insights?|growth)\b"),
    ("sales", S, r"\b(?:delv(?:e|es|ed|ing)|tapestr(?:y|ies)|supercharg\w+|game[- ]chang(?:er|ers|ing)|chang(?:es|ed|ing) the game|best-in-class|world-class|enterprise-grade|synerg(?:y|ies)|actionable insights|thought leader\w*|revolution(?:i[sz]\w+|ary)|reimagin\w+|multifaceted|unparalleled)\b"),
    ("sales", S, r"\b(?:thrilled|excited|proud|delighted) to (?:share|announce|introduce|unveil|present)\b|\bsay goodbye to\b|\blook no further\b|\b(?:has|have|'ve got) you covered\b|\bto the next level\b|\b(?:easier|faster|better|simpler) than ever\b"),
    ("sales", S, r"\bwhether you(?:'re| are) (?:an? |just |\w+ing )[^.]{4,90}\bor (?:an? |just |looking |\w+ing )"),
    ("sales", S, r"\b(?:powerful|simple|lightweight),? yet \w+\b|\bblazing(?:ly)?[- ]fast\b|\bcommitment to excellence\b|\bshared passion\b|\bempower(?:s|ing|ed)? (?:\w+ )?(?:teams|people|users|you|developers|designers|businesses|organi[sz]ations|individuals|everyone)\b|\btell your story\b|\bmeaningful (?:experiences|connections|impact|moments)\b"),
    ("sign-off", S, r"\bhope this (?:helps|clarifies|e-?mail finds|message finds|note finds|finds)\b|\blet me know if you(?:'d| would) like\b|\blet me know in the comments\b|\bonly time will tell\b|\bthank you for being (?:a )?part of\b|\bwe can't wait to\b|\bmade with (?:love|\u2764)"),
    ("sign-off", S, r"^(?:Would you like|Want|Shall|Should|Do you want) (?:me to|I)\b[^?]{3,90}\?$|\bI'd love to (?:connect|hear)\b"),
    ("sign-off", S, r"\b(?:completely|totally|fully) understand how (?:frustrating|difficult|important)\b|\bthank you (?:so much )?for (?:reaching out|your patience and understanding|your time and consideration)\b|\b(?:truly|really|sincerely|greatly) appreciate your (?:patience|understanding|feedback)\b|\byour (?:feedback|experience|satisfaction) (?:matters|is important) to us\b|\bget to the bottom of this\b|\bconsider this your sign\b|\bif you're (?:sitting on|reading this|struggling with)\b"),
    ("sign-off", S, r"\bhuge shout-?out\b|\bcouldn't be (?:happier|prouder|more excited)\b|\bkeep the momentum\b|\btrue team effort\b|\bstay tuned\b|^onwards[.!]?$|\bto everyone who (?:took|has|helped|believed|supported)\b"),
    ("sign-off", M, r"\bi am writing to express\b|\bopportunity to discuss\b|\balign(?:s|ed)? with (?:your|our|the)\b|\bconfident (?:in my ability|that (?:my|I))\b|\bso sorry to hear\b|\bif it helps, I can\b|\bare committed to\b|\b(?:jump|hop) on a (?:quick )?call\b|\bat your convenience\b|\bjust checking in\b|\blost in the shuffle\b|\bpleased to (?:report|announce|share)\b|\bas always, thank\b|\bjust getting started\b|\beager to\b"),
    ("sign-off", M, r"\bfeel free to\b|\bdon't hesitate to\b|\blooking forward to hearing\b|\bhappy to (?:help|discuss|elaborate|answer)\b|\bcontributions are (?:always )?welcome\b"),
    ("leftover", S, r"^(?:Certainly|Absolutely|Sure|Of course|Sure thing)!|\bgreat question\b|\byou're absolutely right\b|\bas an AI\b|\bhere(?:'s| is) (?:a|the|your) (?:\w+ )?(?:revised|polished|rewritten|updated|refined|humani[sz]ed|more concise|tightened) (?:version|draft|copy|text|post)\b"),
    ("leftover", S, r"(?-i:\[(?:Your|Company|Name|Insert|Recipient|Client|Product)\b[^\]]{0,30}\])|\boaicite\b|\bcontentReference\b|\bturn\d+(?:search|view)\d+\b|\butm_source=(?:chatgpt|openai)"),
    ("sales", S, r"\bnestled (?:in|between|among)\b|\bhidden gems?\b|\bhustle and bustle\b|\bunforgettable experience\b|\btimeless (?:charm|elegance|appeal)\b|\bevery (?:corner|detail|step|moment) [^.]{0,40}\btells? a story\b|\bmust-(?:see|visit|try)\b|\bexperience the difference\b|\btools you (?:already )?(?:love|know and love)\b|\bso you don't have to worry\b|\bbuilt for the way (?:you|teams|we)\b|\bgets? smarter over time\b"),
    ("sales", M, r"\b(?:rich history|captivat\w+|culinary|immersive|iconic|stunning|breathtaking|curated|delight(?:s|ful)?|visually compelling|user-cent(?:er|re)d|well[- ]positioned|long-term value|unwavering|remarkable|resilience|deep understanding|strong (?:interest|foundation)|greatest strength)\b"),
    ("sales", M, r"\bpassionate about\b|\bso you don't have to\b|\bpowerful\b|\bsimple but \w+\b"),
    ("tail", S, r", (?:thereby |thus |further |ultimately )*(?:highlighting|underscoring|underlining|showcasing|emphasi[sz]ing|fostering|paving|reinforcing|cementing|solidifying|empowering|signall?ing|elevating|cultivating|reflecting (?:our|a|the) (?:\w+ )?(?:commitment|shift|trend|belief|need))\b"),
    ("tail", S, r", (?:thereby |thus )?(?:making|leaving|keeping|giving) (?:it|them|your|our|the|you|everyone) [^,.;]{0,40}\b(?:more|easier|faster|better|smoother|stronger) [^,.;]{0,30}[.,;]"),
    ("tail", M, r", (?:thereby |thus |further |ultimately )*(?:ensuring|contributing|demonstrating|illustrating|enabling|providing|making it (?:easier|easy|ideal|possible|difficult)|resulting in|improving|allowing|leading to|reflecting|enhancing|promoting)\b"),
    ("idiom", S, r"\b(?:worth (?:sitting with|naming|flagging)|sit with (?:that|this|it)\b|doing (?:a lot of|the|some) (?:quiet |real )?(?:heavy )?(?:work|lifting) here|the part (?:nobody|no one|people miss|most people)|under the surface|do(?:es)? the (?:heavy lifting|talking)|hits? different(?:ly)?|the shape of the (?:problem|work|thing)|pull(?:s|ing)? (?:its|their) (?:own )?weight|gets? out of (?:the|your) way|the \w+ behind the \w+|outsized impact|the backbone of|(?:harder|easier|simpler) than it (?:sounds|looks)|there(?:'s| is) an? (?:craft|art|rhythm|kind of \w+) to (?:this|it|that))\b"),
    ("idiom", M, r"\b(?:load-bearing|heavy lifting|earns? (?:its|their|the) (?:place|keep|spot|next \w+)|mental model|sharp edges|trade-offs?|the real (?:culprit|issue|problem|question|story|win|work|cost|value|answer)|under the hood|first-class|out of the box|the (?:short|honest|boring) (?:version|answer)|in practice|clean separation|intentionally|deliberately|does one thing|fails? fast|the better call|resonat(?:e|es|ed|ing)|from the ground up|by design)\b"),
    ("word", M, r"\b(?:leverag|utili[sz]|streamlin|underscor|foster(?!ed? (?:child|home|parent))|bolster|showcas|enhanc|facilitat|navigat(?:e|ing) (?:the|this|a|change)|curat(?:e|ed|ing)\b|elevat(?:e|es|ing)\b|embrac)\w*"),
    ("word", M, r"\b(?:landscape|realm|ecosystem|cornerstone|interplay|paradigm|journey|insights|vibrant|holistic|visionary|groundbreaking|cutting-edge|transformative|seamless(?:ly)?|effortless(?:ly)?|robust|pivotal|crucial(?:ly)?|paramount|intricate|meticulous(?:ly)?|unprecedented|comprehensive|nuanced|innovative|thoughtful(?:ly|ness)?|intuitive|impactful|collaborative|iterative|sensible defaults|stakeholders|cross-functional|noteworthy|high bar|high-quality|proactively|gracefully|overarching|elevated|poised)\b"),
    ("word", M, r"^(?:Furthermore|Moreover|Additionally|Consequently|Notably|Importantly|Ultimately|However),|\b(?:numerous|prior to|in order to|with regards? to|in the event that|a variety of|significant(?:ly)?)\b"),
]
PATTERNS = [(k, s, re.compile(p, re.I)) for k, s, p in PATTERNS]

DASH = re.compile(r"\u2014|(?<=\s)\u2013(?=\s)|(?<=[A-Za-z])\u2013(?=[a-z])|(?<=[A-Za-z])--(?=[A-Za-z])|(?<=[A-Za-z,)] )--(?= [A-Za-z(])|(?<=[a-z,)] )-(?= [A-Za-z(])")
ABSTRACT = re.compile(r"(?:tion|sion|ment|ity|ness|ship|ency|ancy|ance|ence|ism|ility|ive|ful|ous|able|ible|ical|ly)s?$|^(?:trust|value|growth|impact|success|speed|focus|culture|quality|clarity|craft|care|rest|purpose|design|people|process|joy|simple|clear|human|faster|cleaner|better|smarter|easier|stronger|fast|secure|modern|scalable|bold|curious|thinkers|makers|dreamers|builders)$", re.I)
TRIAD = re.compile(r"\b([a-z]+(?:-[a-z]+)?), (?:more )?([a-z]+(?:-[a-z]+)?),? and (?:more )?([a-z]+(?:-[a-z]+)?)\b")
VAGUE = re.compile(r"\b(?:various|several|certain|numerous|overall|everyone|everyday|a (?:number|variety|range|handful) of|the right \w+|best practices"
                   r"|improv\w+|enhanc\w+|optimi[sz]\w+|refine\w*|seamless\w*|smart\w*|intuitive|powerful|modern|flexib\w+|customi[sz]\w*|personali[sz]\w*|efficien\w+|productiv\w+|collaborat\w+|innovati\w+|creativ\w+|reliab\w+|maintainab\w+|scalab\w+|strateg\w+|transparen\w+|accountab\w+|passion\w*|organi[sz]ations?|opportunit\w+"
                   r"|experiences?|smooth(?:er|ly)?|speed|faster|better|easier|simpl[ey]\w*|stability|performance|ease|issues?|updates?|features?|key|great|strong|clear(?:er|ly)?|clarity|significant\w*|meaningful|progress|feedback|support|continued?|focus\w*|matters?|beautiful|quick(?:ly)?|consistent|full|exactly|teams?|stakeholders|journey|value|goals?|needs|solutions?|quality|excellence|impact|success|growth|insights?|potential|challenges?|community|communication|culture|foundation|landscape|future|purpose|intention|trust|approach|process|vision|workflows?|world|commitment|benefits?)\b", re.I)
FACT = re.compile(r"\d[\d.,:]*|\bCODE\b|\bURL\b|(?<=[a-z,;:'] )[A-Z][\w-]+|\"[^\"]+\"")
PEOPLE = re.compile(r"\b(?:I|my|me|he|she|his|her|him)\b")  # someone in particular, doing something
CHANT = re.compile(r"\b(how|what|where|why|who|every|no|more|less|better|faster|fewer) [^,.;]{2,30}, \1 [^,.;]{2,30},? and \1\b", re.I)
EMOJI = re.compile("[\u2600-\u27bf\u2b00-\u2bff\U0001f000-\U0001faff]")
BE_NOT = re.compile(r"\b(?:is|are|was|were|do|does|did|has|have|ca|wo|should|must|could|would)(?:n't| not|not)\b (?:just |only |really |about |a |an |the )*([a-z]+)?", re.I)
AGAIN = re.compile(r"^(?:It|They|This|That|We|You|He|She|These|Those|There)(?:'s|'re| is| are| was| were| \w+s?)\b", re.I)
GAP = re.compile(r"\[need:?\s*([^\]]*)\]", re.I)
PLAIN = re.compile(r"^[^\d_()#/\\]*[a-z][.!]$")
ECHO = set("it it's its they we you i he she this that every no not some sometimes maybe more less better one stop".split())
SMALL = {"the", "a", "an", "and", "or", "of", "to", "in", "for", "on", "with", "at", "by", "from", "your", "is", "as", "vs", "it", "code", "url"}


def scan(text, allow_dashes=False, doubtful=False):
    """Returns (findings, prose word count). Works in windows of about 250 words, so a bad section shows up inside a long file."""
    parts = blocks(GAP.sub(" ", text))
    size = {b: 0 if b.kind == "table" else len(words(b.text)) for b in parts}
    if sum(size[b] for b in parts if b.kind == "quote") <= sum(size.values()) / 2:
        parts = [b for b in parts if b.kind != "quote"]  # someone else's words
    windows, n = [[]], 0
    for b in parts:
        if n >= 250 and b.kind != "item":
            windows.append([])
            n = 0
        windows[-1].append(b)
        n += size[b]
    if len(windows) > 1 and n < 100:
        windows[-2:] = [windows[-2] + windows[-1]]
    found = []
    for w in windows:
        total = sum(size[b] for b in w)
        some = inspect(w, total, allow_dashes)
        found += some if doubtful else weigh(some, total)
    return found, sum(size[b] for b in parts)


def inspect(parts, total, allow_dashes):
    """Every sign in one window. A finding is {kind, line, text, sure}."""
    found = []

    def add(kind, line, what, sure):
        what = re.sub(r"\s+", " ", what).strip()
        found.append({"kind": kind, "line": line, "text": what if len(what) <= 60 or kind == "empty" else what[:57].rstrip() + "...", "sure": sure == S})

    triads, empties, endings, solo, thread, hollow, facts, people, vagues = [], [], [], [], [], [], 0, 0, 0
    for b in parts:
        prose = b.kind in ("para", "item", "quote")
        if not allow_dashes:
            for m in DASH.finditer(b.text):
                if m.group() == "-" and (b.kind != "para" or len(words(b.text[:m.start()])) < 3):
                    continue  # "name - description" lists and labels
                if b.kind == "table" and not (words(b.text[:m.start()]) and words(b.text[m.end():])):
                    continue  # an empty cell
                near = re.search(r"\S*\s?$", b.text[:m.start()]).group() + m.group() + re.match(r"\s?\S*", b.text[m.end():]).group()
                add("dash", b.line(m.start()), near, S)
        if b.kind == "table":
            continue
        plain = b.text.replace("\u2019", "'").replace("\u201c", '"').replace("\u201d", '"')
        plain = re.sub(r'"[^"]{1,80}"', lambda m: '"' + "_" * (len(m.group()) - 2) + '"', plain)  # a quoted word is mentioned, not used
        whole, b.text = b.text, plain
        sents, size = b.sentences(), len(words(plain))
        b.text = whole
        for at, s in sents:
            taken = []
            for kind, sure, rx in PATTERNS:
                for m in rx.finditer(s):
                    if any(m.start() < e and st < m.end() for st, e in taken):
                        continue
                    taken.append(m.span())
                    add(kind, b.line(at + m.start()), m.group(), sure)
            if not prose:
                continue
            for m in TRIAD.finditer(s):
                if sum(bool(ABSTRACT.search(w)) for w in m.groups()) >= 2:
                    triads.append((b.line(at + m.start()), m.group()))
            m = CHANT.search(s)
            if m:
                add("triad", b.line(at + m.start()), m.group(), S)
            facts += len(FACT.findall(s))
            people += len(PEOPLE.findall(s))
            vague = len(VAGUE.findall(s))
            vagues += vague
            if vague and not FACT.search(s):
                empties.append((vague, b.line(at)))
        general = len(VAGUE.findall(plain)) if prose else 0
        if general >= 5 and general * 12 >= size and not FACT.search(plain) and not PEOPLE.search(plain):
            hollow.append((b.line(), general))
        here = [(b.line(at), s) for at, s in sents]
        if b.kind == "para" and len(here) == 1 and len(words(here[0][1])) <= 14:
            thread += here
        else:
            sequences(thread, add)
            thread = []
            if prose:
                sequences(here, add)
        if b.kind == "para":
            sizes = [len(words(s)) for _, s in sents]
            if len(sizes) == 1 and sizes[0] <= 10 and re.search(r"[a-z][.!?]$", b.text) and not re.search(r"CODE|URL", b.text):
                solo.append(b)
            if len(sizes) >= 2:
                endings.append((b.line(sents[-1][0]), sents[-1][1], sizes[-1] <= 5 and sizes[-2] >= 8 and bool(re.search(r"^[^\d_()]*[a-z][.!]$", sents[-1][1]))))

    sequences(thread, add)
    for line, t in triads:
        add("triad", line, t, S if len(triads) >= 3 and len(triads) * 90 >= total else M)
    if total >= 40 and vagues >= 4 and vagues >= 2 * (facts + people) and vagues * 25 >= total:
        worst = sorted({line for _, line in sorted(empties, reverse=True)[:4]}) or [1]
        add("empty", worst[0], f"{vagues} general words, {facts} checkable fact{'s' * (facts != 1)}. Emptiest: " + " ".join(f"L{n}" for n in worst), S)
    else:
        for line, n in hollow:
            add("empty", line, f"paragraph with {n} general words and no checkable fact", S)
    shape(parts, add)
    ended = [(l, t) for l, t, hit in endings if hit]
    if len(ended) >= 3 and len(ended) >= 0.4 * len(endings):
        add("punchline", ended[0][0], f"{len(ended)} of {len(endings)} paragraphs end on a clipped line", S)
    paras = [b for b in parts if b.kind == "para"]
    if len(solo) >= 4 and len(solo) >= 0.4 * len(paras):
        add("stacked", solo[0].line(), f"{len(solo)} of {len(paras)} paragraphs are one short sentence", M)
    return merge(found)


def merge(found):
    """Folds a finding into a longer one that contains it, keeping the stronger verdict."""
    out = []
    for f in sorted(found, key=lambda f: -len(f["text"])):
        whole = next((g for g in out if g["kind"] == f["kind"] and g["line"] == f["line"] and f["text"].rstrip(".") in g["text"]), None)
        if whole and f["text"] != whole["text"]:
            whole["sure"] = whole["sure"] or f["sure"]
        else:
            out.append(f)
    return sorted(out, key=lambda f: f["line"])


def sequences(sents, add):
    """Habits that run across neighbouring sentences, given as (line, text)."""
    flipped = False
    for (at, a), (_, z) in zip(sents, sents[1:]):
        la, lz = len(words(a)), len(words(z))
        neg = BE_NOT.search(a)
        chain = bool(re.match(r"No \w+", a) and re.match(r"(?:No|Just|Only) \w+", z) and la <= 5 and lz <= 7)
        if chain and not flipped:
            add("flip", at, f"{a} {z}", S)
        elif not chain and re.match(r"Not (?!all|every|many|much|sure|only|to |yet|that|surprisingly|long|on|in|if|when|until)", a) and la <= 9 and lz <= 14 and a[-1] in ".!":
            add("flip", at, f"{a} {z}", S)
        elif not chain and neg and la <= 14 and lz <= 14 and a[-1] == "." and (AGAIN.match(z) or z.startswith("But ")) and not BE_NOT.search(z):
            verb = neg.group(1)
            copula = (lz <= 9 or re.match(r"It's (?:to|about|because|that|how|what)\b", z)) and re.search(r"(?<!that )(?<!which )\b(?:is|are|was|were)(?:n't| not)\b(?! (?:very|yet|always|recommended|supported))", a) and re.match(r"(?:It|They|We)(?:'s|'re| is| are| was| were)\b", z)
            if copula or (verb and len(verb) > 2 and re.match(rf"(?:But (?:[\w']+ ){{1,5}}|[\w']+ (?:[\w']+ )?){verb[:4]}", z, re.I)):
                add("flip", at, f"{a} {z}", S)
        flipped = chain
        if la <= 7 and lz <= 5 and re.search(r"(?:n't| not)\.$", z) and re.search(r"\b(?:is|are|was|were|will|do|can|has|have)\b", a) and not BE_NOT.search(a):
            add("flip", at, f"{a} {z}", S)
        if a.endswith("?") and la <= 3 and lz <= 8 and re.match(r"(?:Why|How|So|And|But|The|Which|What)\b", a):
            add("question", at, f"{a} {z}", M)
    ordinals = [(at, words(t)[0].lower()) for at, t in sents if re.match(r"(?:First|Second|Next|Then|Third|Finally|Lastly)\w*,", t)]
    if len(ordinals) >= 3:
        add("signpost", ordinals[0][0], ", ".join(w for _, w in ordinals), M)
    echoed = set()
    for i in range(len(sents) - 2):
        three = [s for _, s in sents[i:i + 3]]
        heads = [" ".join(words(s)[:2]).lower() for s in three]
        short = [len(words(s)) for s in three]
        first = {h.split(" ")[0] for h in heads}
        if max(short) <= 16 and all(PLAIN.search(t) for t in three) and len(first) == 1 and first & ECHO and (len(set(heads)) == 1 or sum(short) <= 21):
            if i not in echoed:
                add("stacked", sents[i][0], " ".join(three), S)
            echoed |= {i, i + 1, i + 2}
    run = []
    for i, item in enumerate(sents + [(0, "")]):
        if item[1] and len(words(item[1])) <= 6 and PLAIN.search(item[1]):
            run.append((i, *item))
            continue
        if len(run) >= 3 and not echoed & {i for i, _, _ in run}:
            add("stacked", run[0][1], " ".join(s for _, _, s in run), S if len(run) >= 4 or all(len(words(s)) <= 2 for _, _, s in run) else M)
        run = []


def shape(parts, add):
    """Layout and rhythm across the whole text."""
    for kind in ("item", "para"):
        rows = [b for b in parts if b.kind == kind]
        lead = [b for b in rows if re.match(r"(?:\[.\] )?(?:[-*+\u2022]\s+|\d+[.)]\s+)?\W{0,4}(?:\*\*|__)[^*_]{2,60}(?:[:.]?(?:\*\*|__)[:.]?)\s*\S", b.raw) and re.search(r"[:.](?:\*\*|__)|(?:\*\*|__)\s*[:\u2014\u2013-]", b.raw[:90])]
        if len(lead) >= 3 and len(lead) >= 0.5 * len(rows):
            add("bold-lead", lead[0].line(), f"{len(lead)} {'bullets' if kind == 'item' else 'paragraphs'} open with a bold label", S)
    marked = [b for b in parts if EMOJI.search(re.sub(r"^\s*(?:[-*+]|#+|\d+[.)])\s*", "", b.raw)[:3])]
    if len(marked) >= 2:
        add("emoji", marked[0].line(), f"{len(marked)} lines open with an emoji", S)
    elif len(sprinkled := [b for b in parts if EMOJI.search(b.raw)]) >= 2:
        add("emoji", sprinkled[0].line(), f"{len(sprinkled)} paragraphs carry an emoji", M)
    heads = [[w for w in words(b.text) if w.lower() not in SMALL] for b in parts if b.kind == "heading"]
    heads = [h for h in heads if len(h) >= 2]
    titled = [h for h in heads if all(w[0].isupper() for w in h) and not all(w.isupper() for w in h)]
    if len(titled) >= 2 and len(titled) >= 0.7 * len(heads):
        line = next(b.line() for b in parts if b.kind == "heading")
        add("title-case", line, f"{len(titled)} headings In Title Case", M)
    paras = [len(words(b.text)) for b in parts if b.kind == "para"]
    paras = [n for n in paras if n >= 20]
    if len(paras) >= 4 and statistics.pstdev(paras) < 0.16 * statistics.mean(paras):
        add("even", parts[0].line(), f"{len(paras)} paragraphs of about {round(statistics.mean(paras))} words each", M)
    sizes = [len(words(s)) for b in parts if b.kind == "para" for _, s in b.sentences()]
    if len(sizes) >= 8 and statistics.mean(sizes) >= 8 and statistics.pstdev(sizes) < 0.3 * statistics.mean(sizes):
        add("even", parts[0].line(), f"{len(sizes)} sentences, nearly all about {round(statistics.mean(sizes))} words", M)


def weigh(found, total):
    """One doubtful sign is just a word. Keep the doubtful ones only when they crowd together."""
    maybe = [f for f in found if not f["sure"]]
    crowd = len({(f["kind"], f["text"].lower()) for f in maybe if f["kind"] != "candour"}) + sum(f["kind"] == "candour" for f in maybe)
    if crowd >= 3 and crowd * 60 >= total:
        return found
    return [f for f in found if f["sure"]]


NUMBER = re.compile(r"(?<![\w.])v?[$\u00a3\u20ac]?(\d[\d,]*(?:\.\d+)*)[ ]?(k|m|bn|b|million|billion|thousand)?(?![A-Za-z0-9]|\.\d)|(?<![\w.])(\d[\d,]*(?:\.\d+)?)(?=[A-Za-z])", re.I)
SCALE = {"k": 1e3, "thousand": 1e3, "m": 1e6, "million": 1e6, "b": 1e9, "bn": 1e9, "billion": 1e9}
SPELT = {w: n for n, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split())}
SPELT.update(thirty=30, forty=40, fifty=50, sixty=60, seventy=70, eighty=80, ninety=90, dozen=12)
NAME = re.compile(r"(?<=[a-z0-9,;:] )[A-Z][\w'\u2019-]*(?: [A-Z][\w'\u2019-]*)*")
ACTOR = re.compile(r"^([A-Z][a-z]+)(?= (?:says?|said|found|noticed|asked|told|wrote|thinks|wants|wanted|reported|joined|built|runs|handles|uses|used|called|sent|gave|loves|loved)\b)")
NOT_NAMES = set("the a an it he she we they you this that these those who what which everyone everybody nobody someone somebody people users customers and but so then also just only never always one two some most many each both more now here there today yesterday".split())
LETTERS = re.compile(r"[^\W_]+")
KNOWN = set("i i'm i've i'd i'll ai api url ok pdf html css json uk us usa eu ci pr tv faq id ui ux sql http".split())


def numbers(text):
    """value -> (as written, line), digits and spelt."""
    out = {}
    for n, line in enumerate(text.splitlines(), 1):
        line = re.sub(r"^\s*(?:#+\s*)?\d{1,2}[.)/]\s", " ", line)  # list numbers
        for m in NUMBER.finditer(line):
            digits = (m.group(1) or m.group(3)).replace(",", "").rstrip(".")
            try:
                value = float(digits) * SCALE.get((m.group(2) or "").lower(), 1)
            except ValueError:
                value = digits  # a version such as 2.6.1
            shown = re.match(r"[\d.,]*\d [A-Za-z]+|\S*[\w%]", line[m.start():]).group()  # with the word after it, so "9" reads "9 Dec"
            out.setdefault(value, (shown.strip("*_`.,;:()\""), n))
        for m in re.finditer(r"[a-z]+", line.lower()):
            if m.group() in SPELT:
                out.setdefault(float(SPELT[m.group()]), (m.group(), n))
    return out


def names(text):
    out = {}
    for b in blocks(text):
        if b.kind == "heading":
            continue
        for at, s in b.sentences():
            m = ACTOR.match(s)
            if m and m.group().lower() not in NOT_NAMES and not m.group().endswith("s"):
                out.setdefault(m.group(), b.line(at))
        for m in NAME.finditer(b.text):
            name = re.sub(r"['\u2019]s$|\b(?:CODE|URL)\b", "", m.group()).strip()
            if name and name.lower() not in KNOWN:
                out.setdefault(name, b.line(m.start()))
    return out


def tokens(text):
    return [w.lower() for w in LETTERS.findall(text)]


def compare_facts(draft, source):
    """What the draft claims that the source never said, and what it left out."""
    draft, source = GAP.sub(" ", draft).replace("\u2019", "'"), source.replace("\u2019", "'")
    have, had = numbers(draft), numbers(source)
    flat = " ".join(tokens(source))
    known = KNOWN | set(tokens(source))
    new = [(line, text) for v, (text, line) in have.items() if v not in had and not (SPELT.get(text, 9) < 4)]
    here = names(draft)
    new += [(line, n) for n, line in here.items() if any(w[0].isupper() and w.lower() not in known for w in LETTERS.findall(n))]
    for n, line in enumerate(draft.splitlines(), 1):
        for q in re.findall(r"[\"\u201c]([^\"\u201d]{12,})[\"\u201d]", line):
            if " ".join(tokens(q)) not in flat:
                new.append((n, f'quote "{q[:40]}"'))
    first = re.compile(r"\bI(?:'m|'ve|'d|'ll)?\b")
    if first.search(draft) and not re.search(r"\b(?:I|my|me|we|our)\b", source):
        new.append((draft[:first.search(draft).start()].count("\n") + 1, "speaks as I, the source never does"))
    body = set(tokens(draft))
    lost = [text for v, (text, _) in had.items() if v not in have and not (SPELT.get(text, 9) < 4)]
    lost += [n for n in names(source) if not any(w in body for w in tokens(n))]
    return sorted(new), lost


def size(text):
    return len(re.findall(r"\S*\w\S*", GAP.sub(" ", text)))


def check(path, source=None, voice=None, allow_dashes=False):
    text = read(path)
    found, total = scan(text, allow_dashes)
    if not total:
        raise Fail(f"no prose found in {path}")
    if voice:
        own, habits = set(voice.get("own_phrases", [])), set(voice.get("habits", []))
        found = [f for f in found if f["kind"] in ("dash", "leftover", "empty") or not (f["text"].lower() in own or f["kind"] in habits)]
    new, lost = compare_facts(text, source) if source is not None else ([], [])
    gaps = [{"line": text[:m.start()].count("\n") + 1, "text": m.group(1)} for m in GAP.finditer(text)]
    return {"file": path, "words": size(text), "was": None if source is None else size(source), "prose": total,
            "findings": [{**f, "fix": FIX[f["kind"]]} for f in found], "new_facts": [{"line": n, "text": t} for n, t in new], "dropped": lost, "gaps": gaps}


def show(r):
    n, facts = len(r["findings"]), len(r["new_facts"])
    head = f"{r['file']}: {r['words']} words" + (f", was {r['was']}" if r["was"] is not None else "")
    head += f", {n} tell{'s' * (n != 1)}" if n else ", no known tells"
    print(head + (f", {facts} fact{'s' * (facts != 1)} not in the source" if facts else ""))
    groups = collections.defaultdict(list)
    for f in r["findings"]:
        groups[f["kind"]].append(f)
    for kind, fs in sorted(groups.items(), key=lambda g: list(FIX).index(g[0])):
        print(f"  {kind}{f' x{len(fs)}' if len(fs) > 1 else ''}: {FIX[kind]}")
        print("    " + " | ".join(f"L{f['line']} {f['text']}" for f in fs[:5]) + (f" | and {len(fs) - 5} more" if len(fs) > 5 else ""))
    listed = lambda items: ", ".join(items[:10]) + (f" and {len(items) - 10} more" if len(items) > 10 else "")
    if facts:
        print("  NEW, confirm with the writer or remove: " + listed([f"{f['text']} (L{f['line']})" for f in r["new_facts"]]))
    if r["dropped"]:
        print("  dropped from the source, fine if meant: " + listed(r["dropped"]))
    if r["gaps"]:
        print("  gaps for the writer: " + listed([f"L{g['line']} {g['text'] or 'unnamed'}" for g in r["gaps"]]))


def run(argv):
    files, sources, voice, flags, args = [], [], None, set(), list(argv)
    while args:
        a = args.pop(0)
        if a in ("-h", "--help"):
            print(HELP)
            return 0
        if a in ("--from", "--voice"):
            if not args:
                raise Fail(f"{a} needs a file", 2)
            value = args.pop(0)
            if a == "--from":
                sources.append(value)
            else:
                voice = value
        elif a in ("--json", "--allow-dashes"):
            flags.add(a)
        elif a.startswith("-") and a != "-":
            raise Fail(f"unknown option {a}", 2)
        else:
            files.append(a)
    if not files:
        raise Fail("name a file to check, or - to read from a pipe", 2)
    if voice:
        try:
            voice = json.loads(read(voice))
            assert isinstance(voice, dict)
        except (ValueError, AssertionError):
            raise Fail(f"{voice} is not a voice file. Make one with: python3 voice.py learn <samples>")
    source = "\n\n".join(read(f) for f in sources) if sources else None
    results = [check(f, source, voice, "--allow-dashes" in flags) for f in files]
    if "--json" in flags:
        print(json.dumps(results, ensure_ascii=False, indent=1))
    else:
        for r in results:
            show(r)
    return 4 if any(r["findings"] or r["new_facts"] for r in results) else 0


if __name__ == "__main__":
    main(run, "usage: python3 lint.py <draft|-> [--from original] [--voice voice.json] [--allow-dashes] [--json]")
