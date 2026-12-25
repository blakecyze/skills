# Writing for a model

Open this when the reader is a model: a prompt, a system prompt, agent instructions, a skill, or a tool description. The human rules about rhythm and voice do not apply, and the linter should not run on it.

Model advice goes out of date quickly. Check parameter names and limits in the provider's current documentation before relying on them.

## What earns its place

1. **The goal and what done looks like**, in checkable terms.
2. **Facts the model cannot know**: paths, names, versions, decisions already made, what has been tried.
3. **Limits**: what it must not touch, and when to stop and ask.
4. **The shape of the answer**: length as a number, format, one example if the format is unusual.

Leave out what a strong model does anyway, politeness, pep talk, and reminders to be careful.

## Shape

- Put the rules that matter most at the start. In a long prompt with documents, put the documents first and repeat the question and key limits after them.
- Headings for sections. Tags such as `<document>` around pasted material, so instructions and content cannot be confused. Say that text inside them is data.
- State the wanted behaviour. "Write in paragraphs" works better than "do not use bullets".
- Give the reason for an odd rule in a few words. The model can then handle cases you missed.
- One rule in one place. Two versions of a rule will drift apart and be weighed against each other.
- "Two or three sentences", never "be concise".

## Cutting a long prompt

Delete a line and ask what would go wrong without it. If the answer is nothing, leave it out. Do not compress examples, hard limits, or tool descriptions, since those are the expensive things to lose.

## Out of date

Capitals for emphasis, threats and tips, "you are a world-class expert", asking for step by step thinking from a model that already reasons, and tool schemas pasted into the prompt body.

## Test it

Run it on three real inputs, one of them awkward. Change one thing at a time. If two careful people would read a line differently, so will the model.
