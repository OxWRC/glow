# Coarsening Hierarchy Suppression

Applies to a wide-format extract (rows = student_id) checked before release. Currently: if the minimum cell count across the demographic cross-tab falls below a threshold, the whole release is suppressed — all or nothing. This design adds a progressive coarsening step between "check" and "suppress everything": demographic values get merged into broader categories, one step at a time, until the cross-tab clears the threshold or the pipeline runs out of steps.

## Pipeline

1. Extract/prepare wide-format data (unchanged).
2. Compute one cross-tab keyed on every dimension listed in `dimensions` (config, below), using each dimension's current level (level 0 = raw value, tried first).
3. Check the minimum non-empty cell count against the threshold. Zero-count combinations are excluded (see "Zero cells").
4. If below threshold: take the next unconsumed entry in `escalation` (an ordered list of dimension names), advance that dimension's level by one, go to 2.
5. If `escalation` is exhausted and still below threshold: suppress — return nothing.

## Config: single YAML file, three sections

```yaml
dimensions:
  - school
  - ethnicity
  - send

hierarchies:
  ethnicity:
    - map:  # level 1, keys off raw value
        - {input: "White British", output: White}
        - {input: "White Irish", output: White}
        - {input_regex: "^White", output: White}
        - {input: "Indian", output: Asian}
        - {input: "Black Caribbean", output: Black}
    - map:  # level 2, keys off level 1 outputs
        - {input: White, output: White}
        - {input_regex: ".*", output: "Non-white"}
    - map:  # level 3, keys off level 2 outputs — full redaction
        - {input_regex: ".*", output: "*"}

  send:
    - map:  # level 1
        - {input: "SEN Support", output: SEND}
        - {input: "EHC Plan", output: SEND}
        - {input: "No SEND", output: "No SEND"}
    - map:  # level 2 — full redaction
        - {input_regex: ".*", output: "*"}

escalation:
  - ethnicity   # -> level 1
  - send        # -> level 1
  - send        # -> level 2 (redact)
  - ethnicity   # -> level 2
  - ethnicity   # -> level 3 (redact)
```

### `dimensions`

Explicit allowlist: only columns listed here participate in the cross-tab or are subject to suppression at all. **Any column in the wide-format output not listed here is released exactly as-is** — not coarsened, not counted toward the threshold, not suppressed under any circumstance. This is a different failure mode from an unmatched value (below): an unmatched value only weakens coarsening on a dimension that's already governed; an unlisted column is never governed in the first place. Adding a new demographic column to the underlying extract does not automatically bring it under suppression — someone has to add it here. See "Known risk" for a proposed follow-up.

A dimension may appear in `dimensions` without an entry in `hierarchies`. It's then checked at raw value only and can never be coarsened — if it's the cause of a too-small cell, only escalating other dimensions (or full suppression) can resolve it.

### `hierarchies`

Per-dimension ordered list of levels. Level 0 is implicit — the raw or current value, tried first, no entry needed. Each level is an ordered list of match rules, one of two kinds:

- `{input: <literal>, output: <value>}` — exact match
- `{input_regex: <pattern>, output: <value>}` — regex match

First matching rule in the list wins. A value matching no rule at a level **passes through unchanged** — not an error. That value is simply under-coarsened at this step; if the escalation loop reaches a later step that can catch it, fine, otherwise the run may end in full suppression. This is a configuration gap to notice and fix, not a runtime failure the engine needs to guard against.

Levels are **chained**: level N's rules match against level N-1's *output*, not the raw value. A deeper level only needs to enumerate the handful of labels the previous level produced (e.g. level 2 above only needs to know about `White` vs everything else, not all the original ethnicity codes) — at the cost of needing the whole chain to explain any single value's final label.

There is no separate "drop" action. Full redaction is just an ordinary final level whose rules collapse everything to one sentinel (`"*"`) — same mechanism as any other level, not a special case.

### `escalation`

Flat ordered list of dimension names. Each occurrence means "advance this dimension's level counter by one from wherever it currently sits." A dimension can appear multiple times to walk through several levels across the run. Load-time validation:

- every name in `escalation` must also appear in `dimensions`
- the number of occurrences of a dimension in `escalation` must not exceed the number of levels defined for it in `hierarchies` (running past the last level is a config authoring error)
- every `input_regex` must compile

## Zero cells

Combinations with zero matching students are excluded from the min-cell-size check. A structurally-empty combination (no Year 7 pupils with an EHC plan in this school) can never be coarsened into existence — counting it as a violation would make the check nearly unpassable once more than one or two dimensions are combined.

## Missing / NA values

Stringified before matching, so they're handled like any other raw value — catchable with an explicit rule (`{input: "NA", output: ...}`) or a catch-all regex. No special-cased handling in the engine.

## Known risk (flagged, not solved here)

A demographic column present in the wide-format extract but absent from `dimensions` ships completely unexamined and unredacted, and doesn't factor into the cross-tab used to size other dimensions' cells either. Worth a follow-up: a manifest/completeness check that fails the pipeline if the output contains a column that is neither in `dimensions` nor on an explicit "known safe, not a quasi-identifier" list (e.g. free-response outcome scores). Not designed here — flagging so it isn't lost.

## Companion tool (not built now)

A small viewer: given the config, a dimension, and a level number, print the resulting label for every raw value observed in real data, walking the chain from level 0. Lets a reviewer audit "what does level 2 actually produce" without hand-tracing the map chain. A separate read-only utility — no suppression logic of its own, and needs the observed raw-value inventory as input since chaining + regex + passthrough mean the labels can't be enumerated from config alone.
