# Notes: season cockpit

## Visual direction (task 6.1), decided 2026-12-03 overnight

Felix asked for the direction to be picked without waiting for him. Three throwaway prototypes
were built from one brief on real data for four scenarios (Felix open, Max building and
returning, Felix race week, Felix race done), then scored against a fixed six-criterion rubric
by the orchestrator and an independent judge.

| Candidate | Look | Judge total |
|---|---|---|
| A | paper: light, condensed display type, amber-to-umber intensity, blue for now | 26 |
| C | bands: ultramarine season band over white, bars everywhere | 25 |
| B | night: dark instrument, lime for now, violet records | 24 |

**Base: A.** Its three rules make every chart self-evident without legend sentences: outline is
the plan and fill is what you did; darker is harder; the accent means now and you. It had the
fewest non-label words on the first phone screen (0, 10, 0, 1) and drew no range it had no data
for. Felix's rule "minimal prose, this is a dashboard" decided it.

**Grafts:** from B, a suspect tag on individual readiness inputs and the load status relabelled
"planned low" during a planned low week; from C, this week's km against the athlete's usual
week in the open phase.

**All three looks ship as themes** over the one structure (paper default, night, bands), so
Felix can change the look in the morning without a code change. Each theme may restyle the
intensity ramp but keeps its order and never puts it on the accent hue.

Prototype artifacts (throwaway, not in the repo): the session scratchpad `arena/` folder.

## Deferred to Felix

- Max's 2026-06-10 Health Connect run (activity 114343777809198) holds a 1K best of 4:41 inside
  a 2.27 km run at 6:36/km. It looks like the same distance artefact as the excluded 28:51 5K,
  but excluding it is the coach's call; the morning patch lists it as "to confirm".
- The untracked `.agents/skills/coach/SKILL.md` copy in the main checkout still carries the old
  write contract; the tracked `.claude/skills/coach/SKILL.md` is updated.
- Excluded runs still count in the efficiency and cadence trend series (D6 limits exclusions to
  records).
