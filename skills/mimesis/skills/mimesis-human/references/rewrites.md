# Worked rewrites

Open this when a draft passes the linter and still sounds wrong, or to see how far a rewrite should move.

## 1. Notes to a post that follows an example

The person said: follow this post, but sub in our real data.

Example post:

> We deleted our onboarding.
>
> All 7 screens. New users now land in a project with sample data in it.
>
> Activation went from 31% to 44% in three weeks. Support tickets about setup went from 60 a week to 9.
>
> I spent two months on those screens.

Their notes: the old linter flagged 81% of 754 human-written passages; it complained when three sentences started with the same word, "the" included; the new one flags 2.3%; both caught 18 of 46 AI drafts.

First attempt ended with "I'd been using that linter on everything." It fits the shape, and nobody ever said it. `--from notes.md` printed `NEW: speaks as I, the source never does`. Final:

> My AI-writing linter thought 81% of human writing was AI.
>
> 754 passages of docs, all written by people. It complained whenever three sentences started with the same word. The word was usually "the".
>
> The new one flags 2.3%. It catches exactly as many AI drafts as before, 18 out of 46.

What was copied: the flat opening claim, the detail line, two numbers, the unflattering last fact. "Usually" is still a claim, so ask about it.

## 2. A launch post with nothing in it

> Most teams don't have a data problem. They have a clarity problem. So we built Lumen, a platform that doesn't just show you your data, but helps you understand it. The result? Teams that move faster and think clearer.

There is one fact here: something called Lumen exists. No rewording can save it. Ask three questions, or hand back this:

> Lumen is out today. It's a dashboard that [need: what it does that a chart doesn't].
>
> I started it because [need: the moment that made you build it]. [need: number] teams use it now, and what they bring up most is [need: their words].
>
> It can't [need: one real limit] yet.

The gaps are the useful part. They tell the writer what the post is missing.

## 3. The same facts in someone's voice

> By implementing connection pooling, we have significantly reduced latency, ensuring a faster and more reliable experience for all customers. However, multi-currency support remains in progress.

The voice profile said: 14-word sentences with the odd very short one, every contraction taken, no semicolons, starts with the event, admits fault. The notes had the numbers.

> Billing sync used to take 4.2 seconds and now it takes 610ms, and the reason is a bit embarrassing: it was opening a new Postgres connection for every single invoice line. PgBouncer pools them now, and that was most of the fix.
>
> It broke once. Priya noticed refunds over £10,000 were rounding wrong and we had it sorted the same day.
>
> Multi-currency still isn't done. 3 customers are waiting on it.

"A bit embarrassing" is an opinion the notes don't contain. It suits the voice, so it stays only if the person agrees.

## 4. Clean, and still a machine

> Good documentation respects the reader's state. It answers the question they actually have, in the order they are likely to have it, and it trusts them to leave when they are done. That trust is harder than it sounds.

Few tells, no facts, no person. Signs the linter cannot see:

- Every sentence is true of all documentation, so none of it is about anything.
- Each paragraph closes on a neat general remark.
- All points get equal space. A person dwells on the one that annoyed them.
- Nothing cost anyone anything.

The repair is a question to the writer: which page, which reader, what did they do instead? With one answer the piece starts there, and most of the paragraph above disappears.

## 5. Much more concise

Before, 59 words:

> I wanted to follow up on our conversation from last week regarding the Q1 roadmap. I've attached a brief overview that outlines the key milestones, potential risks, and proposed next steps. Please take a look when you have a moment, and feel free to share any thoughts. Would Thursday or Friday work for a short call to discuss further?

After, 25 words:

> Can we talk through the Q1 roadmap on Thursday or Friday? The overview's attached. The risks are the part I'd most like your view on.

The ask came up from the bottom. "The risks" is a guess at what matters to the sender, so confirm it.
