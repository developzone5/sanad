// hooks/lib/transcript-scan.js reportNotes: a finding line that only says there is none is no open note (2026-11-22,
// owner). Since 2026-11-30 (light path B task 1) the reader reads only the NOTES block, and `NOTES: none` is the one
// way to say there is nothing (note-block.test.mjs), so every free-text "none" rule below is retired.

// Retired 2026-11-30 (light path B task 1): "EXTRA TEST: none." and its other ways of saying none were a free-text reading rule; only the NOTES block is read now (note-block.test.mjs).

// Retired 2026-11-30 (light path B task 1): a finding that starts with "no" or "none" but says more was a free-text reading rule; only the NOTES block is read now (note-block.test.mjs).

// Retired 2026-11-30 (light path B task 1): a "none" line keeping its place in the numbering was a free-text reading rule; only the NOTES block is read now (note-block.test.mjs).

// Retired 2026-11-30 (light path B task 1): "EXTRA TEST:" over a list taking the list was a free-text reading rule; only the NOTES block is read now (note-block.test.mjs).

// Retired 2026-11-30 (light path B task 1): a "none" line inside a fenced code block was a free-text reading rule; only the NOTES block is read now (note-block.test.mjs).
