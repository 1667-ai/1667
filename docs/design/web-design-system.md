---
summary: Rules for spacing, borders, text, icons, controls, rows, buttons, and layers in the web UI
read_when:
  - adding or changing a screen, a control, or a style in web/src
  - choosing a margin, a padding, a border, a radius, a text size, or an icon
  - adding a button, a list, a dialog, or a popover
---

# Web UI design system

The web UI must look and operate the same on each screen. A person learns a
control one time. Then the person recognizes it on all screens.

The token values are in `web/src/styles/tokens.css`. This document tells you
which token to use.

These words are Technical Names in this document: accent, bar, chip, dialog,
drawer, gutter, palette, panel, pill, popover, row, scrim, token.

## Principles

1. Use one look for one meaning. If two things look the same, they must operate
   the same.
2. Make a control look different from text. Make a disabled control look
   different from an available control.
3. Show the current state at all times. Do not show it only when the pointer is
   on the control.
4. Keep each thing in the same position. A change of state or page must not move
   a control.
5. Put the primary action in the same position on each screen.
6. Make an action that causes a loss difficult to do by accident.

## Controls

Select a control by its function.

| Function | Class | File |
| --- | --- | --- |
| Type text | `.input` | `controls.css` |
| Type text in a field that has an icon | `.input-frame` | `controls.css` |
| Select one of two to six choices | `.seg` with `.seg-btn` | `controls.css` |
| Set one filter or one view option to on or off | `.chip-btn` | `controls.css` |
| Set one saved setting to on or off | `.switch` | `controls.css` |
| Do an action | `.btn` | `buttons.css` |
| Do an action from a small space | `.icon-btn` | `buttons.css` |

- Do not use a pill shape for a control that does an action.
- Do not change the font weight when the state changes. A weight change moves
  the adjacent controls.
- Give each `.icon-btn` an accessible name and a tooltip.
- If a surface is not the page background, set `--field-bg` on it. Then the
  fields stay visible.

## Buttons

- Put the primary action at the right end of the row.
- Put the action that closes or cancels to the left of the primary action.
- Put an action that deletes a saved item at the left end, away from the other
  actions.
- Use only one `.btn-primary` in a row of buttons.
- Use `.btn-danger` only for the last step of a deletion and for **Stop**.
- Use `.btn-danger-quiet` for a step that asks for confirmation.
- Set the button height with a size class only: `.btn-small` (28 px), `.btn`
  (36 px), or `.btn-cta` (44 px).

## Spacing

All spacing values are multiples of 4 px. The exceptions are `--s-half` and
`--pad-pill`, which is the padding of a chip. Use a token for each margin,
padding, and gap. Do not write a value in pixels. You can use `calc()` to remove
the 1 px width of a border.

| Token | Value | Use |
| --- | --- | --- |
| `--s-half` | 2 px | The lines of one row, and the inside of `.seg` |
| `--s-1` | 4 px | An icon and its text in a chip |
| `--s-2` | 8 px | Items in a group |
| `--s-3` | 12 px | The inside of a control |
| `--s-4` | 16 px | Groups in a section |
| `--s-6` | 24 px | Sections |
| `--s-8`, `--s-12` | 32 px, 48 px | Large areas of a page |

The space between two groups must be larger than the space in a group. The
space shows which items go together.

### Gutters

A gutter is the distance from the edge of a container to its text.

- Use `--gutter` for a page, a bar, and a dialog. The value is 24 px. In a
  window of 800 px or less, the value is 16 px.
- Use `--gutter-sm` for the story panel and a popover. The value is 16 px.
- Align the text, not the box. A borderless button at the edge must move into
  the gutter so that its text or its icon aligns. Use `.btn-flush` or
  `--icon-pull`.
- Use `--header-h` for the header of each page. Then a page change does not move
  the content.

## Borders

| Token | Meaning |
| --- | --- |
| `--border` | This line separates two areas. |
| `--border-control` | A person can operate the thing in this line. |
| `--border-quote` | The text at the right is a quotation. |

- Do not use the accent color for a separator. The accent color shows the
  current item, the focus, or the primary action.
- Do not put two separators together with no content between them.
- Do not use a border and a different background to separate the same two areas.

## Radii

| Token | Use |
| --- | --- |
| `--r-xs` | A mark in text |
| `--r-sm` | A row |
| `--r-md` | A control, a menu item, or a message |
| `--r-lg` | A card, a popover, or a dialog |
| `--r-pill` | A chip |

## Selected rows

`web/src/styles/rows.css` contains the one style for a selected row. The style
has an accent fill and a 2 px accent bar at the left edge. If you add a list,
add its selected-row selector to that file. Do not write a new style.

The bar has only two uses. It shows the current part and it shows a selected
row.

The open story in the sidebar has a different style, because it shows the
location of the person and not a selection.

## Text

The palette sets the font of the story text. All other text uses the tokens in
this table.

| Token | Use |
| --- | --- |
| `--fs-display` | The title of the welcome page |
| `--fs-title` | The name of a page, a dialog, or a chapter |
| `--font-heading` | The name of a group of labels |
| `--fs-body` | Text that a person reads or writes |
| `--fs-ui` | A button, a field, a menu item, and the name of a row |
| `--fs-small` | A hint, a note of one sentence or more, and a small control |
| `--font-label` | The name of the item below it or adjacent to it |
| `--font-meta` | A value or a status |
| `--font-code` | A key, a command, or a file type |

- Do not use text that is smaller than 12 px.
- Write labels in sentence case. Do not use `text-transform` to make capitals.
- Do not change the capitals in text that a person wrote.
- If numbers are in a column or change while you look at them, add the class to
  the rule for equal digits in `rows.css`.

## Icons

The icons are in `web/src/ui/icons.tsx`. Use one icon for one meaning.

| Icon | Meaning |
| --- | --- |
| `map` | The story map |
| `branch` | A story line, or the number of story lines |
| `chapter` | A chapter |
| `fact` | A Fact |
| `factNew` | A new Fact |
| `summary` | A summary |
| `pen` | A change to text that exists |
| `squarePen` | New text |
| `import` | A file that comes into the project |

- Before you add an icon, look for its meaning in the set.
- Give each button that has only an icon a `title` and an `aria-label`.
- If there is space, show the word adjacent to the icon. The story header shows
  its words at 1100 px and more. Use the class `.icon-btn-worded`.

## Window widths

Use only these four limits: 600 px, 800 px, 1100 px, and 1200 px.

- At 1200 px and more, the story panel is adjacent to the text. At less than
  1200 px, the story panel is a drawer.
- At less than 1100 px, the story header shows only its icons. The controls of
  the map header move to a second line.
- At 800 px or less, the sidebar is a drawer and the gutter is 16 px.
- At 600 px or less, rows of actions and text become columns.

## Layers

Use the `--z-` tokens for a popover, a scrim, a drawer, an overlay, and a toast.
In one component, use only `z-index` values of 1 and 2.

## Before you finish a change

1. Look at the change in light mode and in dark mode.
2. Look at the change at a width of 390 px.
3. Operate the change with the keyboard only.
4. Compare the change with a screen that has the same type of control.
