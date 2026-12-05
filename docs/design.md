# Design direction: Control Room

The team made three design directions. The team selected **Control Room** and made it better.

- Figma file of the builder screen: https://www.figma.com/design/9SAQW0YjEkPye4xdK2jXtV?node-id=1-2

## Principles

- **The run is the most important item.** The canvas and the timeline lane use the same vertical positions. Thus a node and its bars show as one row.
- **The palette is for edits, the lane is for runs.** While the node palette is open, the timeline lane does not show, so that the canvas keeps its width. A run closes the palette and shows the lane again.
- **Color shows state.** Accent color is "running". Green is "done". Amber is "waits for a person". Red is "failed". Dotted gray is "not on this path". Other items do not have color.
- **Fault injection is a main control of the demo.** It is not in a debug menu. The demo must show how a run recovers from a failure. A user workspace does not show it.
- **Numbers are honest.** The demo shows that tokens and cost are simulated estimates. A user workspace shows that the cost is an estimate.
- **A user workspace is clean.** It shows no demo control, no sample data and no simulated model.

## Tokens

The file `frontend/src/app/globals.css` defines the tokens, for example `--bg`, `--bg-sunk`, `--line`, `--text`, `--muted`, `--accent`, `--ok`, `--warn` and `--danger`.

| Font | Use |
| --- | --- |
| Geist | UI text |
| Martian Mono | Numbers and ids |

## Accessibility

- Focus rings are visible.
- Buttons and tabs are real HTML controls. The tabs use the arrow keys.
- The streamed output and the engine status use `aria-live`.
- The range sliders have value text.
- The flowing-edge animation stops when the user sets reduced motion.
