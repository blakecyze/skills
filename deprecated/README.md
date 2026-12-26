# Deprecated

Old skills, kept so that nobody loses one they rely on. They still work, but get no updates. A normal install leaves them out.

To get one back, name it:

```bash
npx skills@latest add blakecyze/skills -s kanso-nuclear
```

Or in Claude Code, take a whole set:

```
/plugin install retired@cyze
```

If you had Swarm, Delight, or Yum as a Claude Code plugin, you keep it. If you had Kanso, Mimesis, Flow, or Litmus, updating takes out the skills listed under `retired`, and the command above brings them back.

| Set | Skill | Use now |
|---|---|---|
| `retired` | `kanso-nuclear`, `kanso-refactor`, `kanso-council`, `kanso-principles` | [kanso-audit](../skills/kanso/skills/kanso-audit/SKILL.md) |
| | `kanso-pr` | [kanso-commit](../skills/kanso/skills/kanso-commit/SKILL.md) |
| | `kanso-prompting` | [mimesis-human](../skills/mimesis/skills/mimesis-human/SKILL.md) |
| | `kanso-task` | Nothing. Current agents do this alone |
| | `mimesis-concise`, `mimesis-tone`, `mimesis-principles`, `mimesis-compile` | [mimesis-human](../skills/mimesis/skills/mimesis-human/SKILL.md) |
| | `mimesis-design`, `flow-access` | [flow](../skills/flow/skills/flow/SKILL.md) |
| | `litmus-flakes` | [litmus-tests](../skills/litmus/skills/litmus-tests/SKILL.md) |
| | `litmus` | Nothing. It was a general QA checklist |
| `delight` | `delight` | [flow](../skills/flow/skills/flow/SKILL.md) |
| | `delight-character`, `delight-habits` | Nothing |
| `yum` | `yum` | [flow](../skills/flow/skills/flow/SKILL.md) |
| `swarm` | `swarm-plan`, `swarm-explore`, `swarm-execute`, `swarm-improve`, `swarm-refine`, `swarm-bulldoze`, `swarm-principles` | Nothing. Current agents plan and delegate alone |
