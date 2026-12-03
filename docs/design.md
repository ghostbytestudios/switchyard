# Design direction: Control Room

Three directions were explored; **Control Room** was chosen and refined.

- Design canvas with all three directions: https://claude.ai/artifact/UKpXzxgovgT1PWVWzm2CKY
- Figma file of the refined builder screen: https://www.figma.com/design/9SAQW0YjEkPye4xdK2jXtV?node-id=1-2

## Principles

- **The run is the hero.** The canvas and the timeline lane share vertical positions, so a node and its bars read as one row.
- **Colour means state.** Accent for running, green for done, amber for waiting on a person, red for failed, dotted grey for not on this path. Nothing else is coloured.
- **Fault injection is a first-class control**, not a debug menu, because showing recovery is the point of the demo.
- **Honest numbers.** Tokens and cost are labelled as simulated estimates.

## Tokens

Defined in `frontend/src/app/globals.css` (`--bg`, `--bg-sunk`, `--line`, `--text`, `--muted`, `--accent`, `--ok`, `--warn`, `--err`). Type is Geist for UI and Martian Mono for numbers and ids.

## Accessibility

Visible focus rings, real buttons and tabs with arrow-key support, `aria-live` on streamed output and the engine status, value text on the range sliders, and reduced motion respected for the flowing-edge animation.
