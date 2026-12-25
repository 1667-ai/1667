---
summary: Facts, request context, model providers, credentials, and connections
read_when:
  - configuring a model provider
  - changing Facts or the context meter
  - changing the request viewer
  - changing the Generation Record Viewer
  - changing token probabilities
  - changing connection credentials, deadlines, or transport rules
---

# Facts, context, and model providers

## Use Facts and the context meter

Press `Ctrl+P` from every surface to open the command palette. Press `Escape` to
return to the prior surface. If the command palette is already open, `Ctrl+P`
keeps it open.

The command palette provides contextual Fact workflows. It shows the Fact
commands that apply to the current surface, such as opening Facts, adding a
Fact State, editing a Fact, and using the Map Fact lens.

Press `e` to edit the selected Fact. Double-click a Fact to edit it. For an
unscoped Fact with one state, `Enter` also opens the editor. For a scoped Fact
or a Fact with multiple states, `Enter` opens the Fact dossier.

You can give a Fact an optional Fact Name. The Facts panel and the side rail
show the Fact Name. If the Fact Name is empty, they show the first nonempty
line of the Fact body.

The Fact editor shows the Fact tag in a choice row. Press `Tab` or `Shift+Tab`
to select a Fact tag. Press `Ctrl+T` to type a custom Fact tag. When you save
the Fact, 1667 adds the custom Fact tag to the choice row.

The basic Fact view shows the Fact Name, the tag, and the Fact body. Select the
Advanced row, and press `m` to show or hide the advanced rows. You can also
click the Advanced row. The advanced view shows activation, keys, scan, chain,
priority, and budget rows. If an advanced value is not its default value, the
editor keeps the advanced rows visible. You can click each visible row and
control.

Select a row to see a short explanation below it. The explanation states what
the option does and what an empty value means. Use the `‹` and `›` controls
with the mouse or the Left and Right Arrow keys.

### Scope a Fact to a story line

A Fact contains one or more Fact States. A Fact State can have an Anchor. The
Anchor is the story part where that state starts. The state applies to the
Anchor part and to its descendants on that story line. It does not apply to a
sibling story line.

An unscoped Fact has one state with no Anchor. It applies from the start of
each story line. This is the behavior of a Fact from an older store.

Create a Fact from the Facts panel to make an unscoped Fact. Its Scope row lets
you change this choice before you save. Open the actions menu on a story part
to create a scoped Fact from that part. The same Scope row lets you make it
unscoped. To add or move a state, first select its destination story part.
Open the Fact, then select the state row. Press `s` to add a state at that
story part. The existing state keeps its current Anchor. Type the new state
text, then save. Press `a` to move the selected state to that story part. The
change takes effect when you save the Fact.

Select the state row, and press `[` or `]` to select the previous or next
state. You can also click a state in the state row. An End State stops the Fact
at its Anchor and below it. The Facts panel uses `⊘` when no state applies to
the selected story line. It uses `✕` when an End State applies.

The Facts panel has scope filters for all Facts, the current story line, other
story lines, and ended Facts. Press `Tab` to change the tag filter. Click a
scope filter to apply it. Fact search checks the Fact Name, the tag, and all
states. It includes states on other story lines.

The Fact dossier shows one Fact along the selected story line. Press `[` or
`]` to select a state. Press `Enter` to open its Anchor. Press `n` to add a
state at the current story part. Press `e` to edit the selected state. Press
`x` to add an End State there. Press `d` to show a derived diff. You can click
each state and footer action.

In the tree view of the map, press `f` to show the Fact lens. The Fact lens
shows the reach of one Fact on all story lines. Press `Tab` to select another
Fact. Press `Enter` to open a visible Anchor. Press `e` to edit the selected
state. Press `Escape` to return to the normal tree. You can click each visible
Fact lens action.

When you delete a story branch, 1667 also deletes each Fact State that has an
Anchor in that branch. The confirmation shows the number of affected states.
1667 deletes the Fact if no state remains. It does not move an Anchor to a
different part.

Each Fact has an activation mode. The default mode is `always`. An `always`
Fact is in each continuation request and rewrite request. The `keyed` mode puts
the Fact in a request only when a key matches.

Use `Up Arrow` or `Down Arrow` to move to the activation row. Use `Left Arrow`
or `Right Arrow` to select the activation mode. Put a comma-separated list in
the keys row. A Fact can have a maximum of 32 keys. Each key can have a maximum
of 64 Unicode characters. A literal key cannot contain a comma.

Use `/pattern/flags` for a regex key. Regex keys can contain commas. Use only
the `i` and `s` flags. A regex key matches NFC text. It is case-sensitive
unless it has the `i` flag. Literal keys ignore letter case.

A regex key supports these items:

- Literal Unicode characters
- `.`, character classes, and character ranges
- `|` and noncapturing groups such as `(?:cat|dog)`
- `?`, `*`, `+`, and bounded repetitions such as `{2,4}`
- Word, digit, space, and Unicode-property escapes

A regex key does not support anchors, capturing groups, lookaround, or
backreferences. A repetition bound cannot be more than eight. 1667 rejects an
unsupported regex key when you save the Fact.

Each request gives regex matching a fixed evaluation budget. Literal-key
matching continues if regex matching uses this budget. The Facts panel and the
request viewer show the regex checks that 1667 did not evaluate.

Use the secondary row to add a second key list. Select `and` to require one
primary key and one secondary key. Select `not` to require one primary key and
no secondary key. Secondary keys do not activate a Fact by themselves.

Use the scan row to select one to 20 recent story parts. Leave it empty to use
three parts. Use the chain row to select whether this Fact text can activate
another Fact. The default is `on`. Chain activation stops after three rounds.

1667 matches literal keys without case differences. It matches a complete word
or a complete phrase. For languages that do not use spaces between words, it
also matches a literal key inside adjacent text. 1667 scans the configured
number of recent nonempty story parts in the assembled request context. It
also scans the current instruction and the selected rewrite text.

An `always` Fact can keep keys. The keys do not control that Fact until you
select `keyed`.

Below the keys row, the Fact editor shows a priority row and a budget row.
Use `Up Arrow` or `Down Arrow` to reach them. See
[Fact priority and Fact budget](#fact-priority-and-fact-budget).

The Facts panel shows `always`, `✓ keyed`, `✓ regex`, `✓ chain`, or `· keyed`
for each Fact. The `✓ keyed` status means that the next request includes the
Fact. The side rail uses `✓` for an active keyed Fact. It uses `·` for an
inactive keyed Fact. Both surfaces use `⊘` for a Fact from another story line.
They use `✕` for a Fact that ended on the selected story line.

In Library or Facts, press `/` to start a filter. The list changes when you
type. A Fact search checks its Fact Name, tag, and all text states. Press
`Enter` to close the filter.

### Review Fact State proposals

A Fact State proposal shows a possible change to a Fact after a model writes
a take. The proposal includes a quote from the take.
If the Fact has a tag, the TUI shows the tag after the name.

1. Press `Ctrl+P` to open the command palette.
2. Select **Fact State suggestions**.
3. Press `s` to turn on proposals for this story.
4. Press `Escape` to close the panel.
5. Use Continue, Direct, or Retake.
6. Press `Shift+S` in navigation mode to review the proposals.
7. Use the Up Arrow or Down Arrow key to select a proposal.
8. Compare the quote with the current Fact State and the proposed Fact State.

The Facts rail shows the number of proposals that need review. If the rail
is closed, the status bar shows the number when there is sufficient space.
You can also click the number in navigation mode to open the panel.

Use `Page Up` and `Page Down` to read long proposals.

- Press `a` to accept a proposal. 1667 adds a Fact State with its Anchor at
  the quoted story part.
- Press `r` to reject a proposal. 1667 removes only this proposal.

If you change the quoted take, you cannot accept the old proposal.
If another writer deletes a part or a chapter summary, the TUI keeps your
unsaved text in the editor. Copy the text before you close the editor.
The TUI keeps proposals until you close the TUI.
If a request fails, the panel shows the error message.
The message stays until you close the panel or the next request starts.
If the request fails after you open a different story, press `!` to read
the message in the log.

The switch is off by default. Press `s` again to turn it off. On this computer,
the TUI and the web UI use the same setting for each story in a local project.
A copy of the project starts with the switch off.
If you use `--url`, the TUI keeps a separate setting for each story in the
server data directory. The setting stays the same when you restart the
computer or change the server port.
When the switch is on, 1667 can send one extra utility request for each
completed model take. This request can increase the cost. If no applicable
Fact can receive a new Fact State at this part, 1667 skips the request.

### Find dependent parts

A dependent part is a story part that can depend on the previous Fact State.
Give the Fact a Fact Name or keys. After you save a change to a Fact State,
you can check all story lines for dependent parts.

1. In the TUI, press `Ctrl+P`.
2. Select **find dependent parts**. In the web UI, select **Find dependent parts** in the Facts panel.
3. Review the number of matching parts and model requests.
4. To start the check, press `y` in the TUI or select **Check** in the web UI.
5. Read the quotes in the findings.

1667 checks parts after the Anchor where the previous value changed.
For a story-wide Fact State, the check includes the first part of each line.
The check stops where a different Fact State takes effect.
1667 sends a part to the model if the part contains the Fact Name.
A primary key also selects a part if the secondary key conditions agree.
The model can miss a dependency. Review each finding before you change the prose.

In the TUI, use the arrow keys to select a finding.
If the part is on another line, press `Enter` to open that line.
Press `r` to rewrite the selected part as a new take.
To return to the findings, select **find dependent parts** again.
To check the parts again, press `p`. Review the new counts before you press `y`.

In the web UI, select **Open story line** if necessary.
Select **Rewrite as new take**. The original take stays in the story.

The check uses the last Fact State change in this session.
The findings stay in the app until you close it or replace the findings.
The check does not replace the saved Fact consistency findings.

### Check prose against Facts

Select a story part, and open the command palette. Select **check chapter
against Facts** to check the focused chapter. Select **check story line against
Facts** to check the complete selected story line.

1667 shows the number of eligible story parts before it starts the check. A
story part is eligible when one or more Fact States apply to it. The check can
send one or more utility requests for each eligible selected take. 1667 uses
more requests when it must split a large set of Fact States. It marks a story
part as unchecked without a request when that story part alone does not fit.

While the check runs, the panel shows how many model requests are complete. The
count is not available when you connect to a backend with `--url`. Press `x` to
stop the check. A stopped check saves no findings. The findings of the last
complete check stay available. Press `Esc` to close the panel. The check then
continues in the background. To stop it later, open the panel again from the
command palette, and press `x`.

The findings show the Fact Name, the exact prose quote, and the contradiction.
Select a finding to open its story part. Press `f` to open the related Fact.
A stale mark means that the checked take is no longer selected. It can also
mean that the selected take no longer contains the quote.

The findings list identifies each story part that 1667 could not check. It
also shows the number of findings that 1667 rejected. Open the command palette
to reopen the newest results. Reopening results does not send a model request.
The check does not change prose or Facts.

### Arrange Facts

Facts appear in a request in the order that they appear in the Facts panel.
Select a Fact. Press `Shift+Up Arrow` or `Shift+Down Arrow` to move it up or
down. Clear the tag filter and the text filter first. The move keys work only
on the full, unfiltered list.

### Fact priority and Fact budget

Each Fact has a priority: `low`, `normal`, or `high`. The default priority is
`normal`. 1667 uses priority to choose which Fact to drop first when a
request does not fit the model's context window.

Open the Fact editor and move to the priority row. Use `Left Arrow` or
`Right Arrow` to select `low`, `normal`, or `high`.

An `always` Fact at `normal` or `high` priority never drops. A `keyed` Fact
can drop at any priority. Set an `always` Fact to `low` priority to let it
drop too.

A Fact can also have a Fact budget: a limit on its own estimated token count.
1667 drops a Fact that goes over its Fact budget. This rule applies even to
an `always` Fact at `normal` or `high` priority. A Fact budget is an
instruction on that one Fact. It always overrides the priority exemption.
1667 never shortens a Fact's text. A Fact rides whole in a request, or 1667
drops it whole.

Open the Fact editor and move to the budget row. Type a whole number of
tokens. Leave the row empty to remove the Fact budget.

A story can hold a Facts budget: a limit on the combined estimated token
count of every Fact in a request. When the total goes over the Facts budget,
1667 drops the lowest-priority Facts first until the total fits.

Press `Ctrl+P` and select **facts budget**. The editor shows a compact,
Settings-style field. The field accepts digits only. Type a whole number from
`1` to `1,000,000` tokens. Press `Enter` or `Ctrl+S` to save. An empty field
means uncapped.

Click the field to place the cursor. Click `clear` to empty the field. Click
`enter save` or `ctrl+s save` to save. Click `esc cancel` to close without
saving.

### See a Fact's priority

The Facts panel status column and the side rail show a Fact's priority next
to its activation status. `↓` marks a `low` priority Fact. `↑` marks a
`high` priority Fact. A `normal` priority Fact shows no priority mark.

### Check the context size for llama.cpp

A slot is the memory that the server assigns to one request. The context
meter uses the context size for one slot. For example, four equal slots
can each hold 8,192 tokens in a context of 32,768 tokens.

Select the **llama.cpp** or **llama.cpp text** provider. When 1667 reads
Settings, it checks the active model again. It reads
`default_generation_settings.n_ctx` from `/props`. If this value is
unavailable, 1667 can use `meta.n_ctx` from `/v1/models`. If both values
are unavailable, 1667 keeps the last known size for the model.

You can set a lower limit in **context size**. If your limit exceeds the
slot size, Settings shows a warning. The meter and the request use the
lower limit. Your manual setting stays in Settings.

If a continuation or a rewrite exceeds the context window, 1667 checks
the context size again. It does not send the request again.

### Fit a request into the context window

When a request does not fit the model's context window, 1667 first applies
the Facts budget. If the request still does not fit, 1667 drops droppable
Facts by priority, one at a time, until it fits.

1667 rejects the request only when it still does not fit after 1667 drops
every droppable Fact.

The context meter states how many Facts a request dropped, and why.

Select the **author brief** row to open the full-screen editor. This
machine-wide value is the Default Author Brief. A story that sets its own
Author Brief uses that value instead.

The context meter shows the size of the next request. Its pulsing segment
estimates response growth from recent provider text. The configured maximum
output remains the upper limit. The segment changes between two visible
colors. The growth segment is always an estimate, because no tokenizer can
count text that the model did not write.

### Recall earlier text

When a story line exceeds the input space, 1667 keeps the most recent
complete story parts that fit. It can also send up to six short passages
in the **Memory** section. Continue, Direct, and Retake use this section.

1667 searches only the selected story line up to the request position.
A Retake stops the search at the parent of the take. The search uses the
direction, the keys of Facts in the request, and the current chapter title.
It also uses capitalized words in recent text to find names.
1667 uses BM25 to put the best matches first.

1667 reserves space for the maximum output and images. The Memory section
can use up to 20% of the remaining space. Its limit is 1,500 estimated
tokens. The last story part stays complete. If that part cannot fit,
1667 removes all earlier parts from a text request. The provider can
reject the request. 1667 stops a request with images if the last part
and the fixed input exceed the context window.

If 1667 does not know the context window, it does not add a Memory section.
You can set the context window in Settings.

The context meter and the request viewer show the token count for the
Memory section. Select a part number to read the source text.
The chapter list shows **Memory only** if the request uses only short
passages from that chapter. The Memory section includes their token count.

The HTTP client and server must both use protocol 36. The Settings
response can include `effectiveProseImageTokenCeiling`. This field gives
the image token limit for the active model during a change to Settings.
If the field is absent, 1667 uses the model formula. A value of `null`
means that the active connection or model cannot accept images.

## Use concept tags

A concept tag identifies a subject in a passage of prose.
For example, the tag for bells can include passages about a church bell.
The model can miss a subject or give an incorrect tag.
Concept tags stay separate from Facts and line tags.
1667 does not include them in model prompts.

Analysis is off by default.
To use UCE-Gemma, start a service that accepts the request below.
The concept endpoint is separate from the text generation endpoint.

1. Open Settings.
2. Select **Advanced**.
3. Enter the full URL in **Concept endpoint**. In the TUI, use **concept URL**.
   For a local service, an example is `http://127.0.0.1:8767/v1/concepts`.
4. Set **Enable concept tags** to **On**. In the TUI, use **concept tags**.
5. Save Settings.

Use HTTPS for a remote service.
1667 permits plain HTTP only for a loopback address on the backend computer.
Plain HTTP sends the prose without encryption.
A change to the URL in Settings switches analysis off.

Open a story. Select **concept tags** in the command palette.
1667 shows the saved tags even when analysis is off.
To send prose, select one command.

- **Analyze part** sends the selected part.
- **Analyze selected take** sends only the take that you selected on another story line.
- **Analyze current line** sends all parts on the selected story line.
- **Analyze all takes** also sends prose on other story lines.

1667 omits summaries, directions, Facts, and images.
It sends no API key.
Close the list to stop a request.
If you change the endpoint or disable analysis, 1667 stops before the next batch.
1667 saves new tags only after all batches succeed.

Type part of a tag to filter the list.
Select a tag to see the passages.
Select a passage to go to its part.
The list closes. The manuscript shows no concept tags.

### Concept endpoint

1667 sends a JSON body with `POST` to the URL in Settings.
It divides each take into paragraphs.
It divides long paragraphs into passages of at most 1600 UTF-16 code units.
Each request contains at most 32 passages.

```json
{"model":"uce-gemma","mode":"whole","input":["The chapel bell rang."]}
```

Return one result for each input passage.
The first passage has index 0.
The service applies the model threshold.
1667 keeps semantic labels.
This example shows the response format.

```json
{
  "model": "uce-gemma",
  "revision": "example",
  "data": [
    {"index": 0, "concepts": [
      {"id": 7, "label": "Bells", "category": "semantic", "score": 0.96}
    ]}
  ]
}
```

The score is a model activation. It does not give a probability.
See [Story storage](story-storage.md#export-a-story) for Open Loom files.

## Token counts

A token count has one of three grades. Each grade has its own mark:

| Grade | Mark | Example |
| --- | --- | --- |
| exact count | none | `8.1k` |
| near-exact count | `≈` | `≈8.1k` |
| token estimate | `~` | `~8.1k` |

The tokenize source of the preset gives the grade:

| Preset | Tokenize source | Grade |
| --- | --- | --- |
| OpenAI, official host | The bundled tokenizer | exact count |
| Anthropic, official host | `POST /v1/messages/count_tokens` | exact count |
| llama.cpp | `POST /apply-template` when selected, then `POST /tokenize` | near-exact count |
| KoboldCpp | `POST /api/extra/tokencount` | near-exact count |
| LM Studio, Ollama, OpenRouter, custom | None | token estimate |

A near-exact count comes from the model server. A chat request counts the
server's chat template. A text request counts the selected prompt format.
1667 does not call this count exact because it comes from a separate server
request. A token estimate counts four characters for each token.

The bundled tokenizer counts with the encoding of the selected model. Different
OpenAI models use different encodings. If the bundled tokenizer does not know
the model, 1667 keeps the token estimate. A new model and a fine-tuned model
can have this result.

The Anthropic source and the two local sources count a complete message array.
They cannot give a count to one message. For these sources the total is a
counted number. Each category and each message keeps its estimate.

1667 counts the request after you stop typing. It counts the request again when
you open the request viewer. A count never delays a keystroke. If the model
server does not answer, 1667 keeps the estimate and shows no error.
1667 does not count while a generation, rewrite, or summary is active. It
counts again after the operation ends.

## Request viewer

Press `Ctrl+R` to open the request viewer. You can also select **Next request**
in the command palette. The request viewer shows the next request plan in
provider order. It shows the routed model and the context window. It shows each
message and its token count. It also shows the grade of the count.

The request viewer identifies chapter summaries that replace raw story parts.
It also identifies the latest summary take that resets the raw context. The
request viewer does not show provider wire data. It cannot show a credential
because the request plan does not contain credentials.

## Generation Record

A Generation Record is a durable record of one model request that created or
changed a take. The Generation Record Viewer is a separate, read-only view.
It does not change the request viewer, `Ctrl+R`, or the next request plan.

Select a take. Press `h` to open the Generation Record Viewer. You can also
select **generation records** in the command palette. You can select an
inactive take in the mass map first. The Generation Record Viewer does not
change the story line.

The Generation Record Viewer shows:

- The provider and the protocol of the request.
- The routed model.
- The effective scalar provider settings and sampling settings the request
  used.
- Each provider adjustment 1667 made to the request.
- The text segment the request created or changed.
- The ordered, categorized request pipeline.

A continuation request and an in-place rewrite request can both run on one
take. Each request adds one Generation Record. The Generation Record Viewer
lists a take's Generation Records in order.

An old take, an imported take, and a human take can have no Generation
Record. The Generation Record Viewer states this when a take has no record.

1667 loads a Generation Record only when you open it. A Generation Record
stays local story data. It never contains a credential, a custom header
value, a base URL, or provider response text. 1667 does not send a
Generation Record to a provider.

Copying and pasting a story line does not copy a Generation Record. See
[Story line copy and paste](story-line-copy-paste.md#field-policy).

## Author's Note

Each story can hold one Author's Note. Press `n` to write it. 1667 sends the
Author's Note with each continuation request. 1667 puts it immediately before
the last story part by default.

The Author's Note has a depth setting. Depth sets how many story parts from
the end the note lands before. The default depth is 1. Open the Author's Note
editor. Press `⌥-` to decrease the depth or `⌥=` to increase it. The request
viewer shows the placement the note actually used.

The Author's Note is not a Fact. A Fact is reference data. The Author's Note is
an instruction for the next passage.

The message form depends on the protocol. Official OpenAI Chat Completions
receives a late `system` message. Anthropic Messages uses the fold form in the
last `user` message. Compatible, custom, and local endpoints also use the fold
form.

1667 also sends the Author's Note when you ask the advisors for directions.
The depth setting applies only to continuation and prompted retake requests.

1667 shows a warning when the Author's Note is above 300 estimated tokens.
1667 does not save an Author's Note that has more than 4,000 Unicode scalar
values.

## Author Brief

Each story can hold one Author Brief. Open the command palette with `Ctrl+P`
or `:`. Select **Author brief**. This command has no direct key.

A story Author Brief overrides the Default Author Brief when you set it. The
Default Author Brief is the **author brief** row in Settings. This row is the
existing system prompt. 1667 uses this value. 1667 falls back to the Default
Author Brief when a story has none of its own.

1667 sends the resolved Author Brief with each continuation, prompted retake,
highlighted rewrite, and autoname request. An advisor request includes up to
the first 2,000 Unicode scalar values of the Author Brief.

1667 does not save an Author Brief that has more than 65,536 Unicode scalar
values.

## Compare and merge sibling takes

Sibling takes start at the same position in the story. You can also use two
takes of the beginning of a story.

1. Select a story part with two or more prose takes.
2. Press `Ctrl+P` to open the command palette.
3. Select **merge takes**.
4. Press `a` to change Take A. Press `b` to change Take B.
5. To compare the takes, press `c`. You can omit this step.

The Utility Generation Profile compares the events, the tone, and the Facts
in the two takes. The comparison uses the active Facts for each story line.
It does not change the story.

To specify what to keep, press `m`. Type an instruction such as "Keep the
dialogue from A and the ending from B." To let the model write a new
passage from both takes, press `s`. This option works best with a strong model.

Press `Ctrl+S` to start the request. To return to the selection, press `Esc`.

The Prose Generation Profile uses both takes and their common story context.
1667 saves the result as a new sibling take. Both source takes stay in the
story. Press `h` on the new take to see the two source revisions in its
Generation Record.

To use both sources again, select **merge takes**. Select the two takes again.
To write a new instruction without the two sources, press `Shift+R`.
You cannot use a token alternative while the instruction needs both sources.

## Ask advisors for directions

The default advisors are a plot editor, a genre reader, and a contrarian.
1667 makes one short request to the Utility Generation Profile for all three
directions. Each advisor suggests one sentence. You can still use Continue
without an advisor request.

The advisors request one output budget for all three directions. Some models
include the thought in this budget. If the context window is small, 1667
can decrease the budget to keep recent story text.

If the model reaches its output limit, the error shows the budget that the
advisors requested. A subscription provider can adjust this value or add
tokens for the thought. Check **max tokens** for the Utility Generation
Profile. Also check the model's output limit.

By default, the **llama.cpp** chat preset asks the model to skip the thought
for advisor requests. The model template must support `enable_thinking`.
If you set a different reasoning effort or thinking mode, 1667 uses your
setting. This option does not change Continue.

1. Select the story part where you want to continue.
2. Press `Shift+A` to ask the advisors. You can also select **ask advisors**
   in the command palette.
3. Check each direction against the goals of the characters.
4. Edit the text after the brackets as necessary. Keep each direction on one line.
5. Press `Ctrl+O` on each line that you want to use. The mark `[x]` shows a
   selected line.
6. Press `Ctrl+S` to start Continue. To cancel before you start, press `Esc`.

1667 sends one Continue request for each selected direction. If llama.cpp
reports two or more slots for the prose model, 1667 can send requests
together. Each group uses a maximum of one request per slot. If 1667 cannot
get the slot count, it sends one request at a time.

1667 shows the text for the last direction in each group. It saves the
completed group as sibling takes in selection order. If a request fails,
1667 discards the group. If you stop a request, 1667 stops the group and
skips the remaining directions.
If the provider refuses a request, 1667 shows the directions again.
Only the directions that still need a take stay selected. If 1667 saves a
partial take after a timeout, it clears the selection for that direction.

To change the default advisors, open the **advisors** row in Settings.
To change the advisors for one story, select **story advisors** in the
command palette. Write one description on each of three lines. Use a maximum
of 1,536 Unicode scalar values for all three descriptions. Clear the story
descriptions to use the advisors from Settings. Clear the Settings field to
use the built-in advisors.

Earlier releases can reject a story or Settings document that contains
advisor descriptions. Make a backup before you save custom descriptions.

## Writing prompts

Settings has seven machine-wide writing prompts.

| Row | View | Effect |
| --- | --- | --- |
| Default Author Brief | Simple | Supplies the machine-wide Author Brief |
| Default Continue direction | Simple | Replaces `Continue the story.` for a new empty Continue request |
| Default advisors | Simple | Sets the three advisor descriptions for stories that have no descriptions |
| Rewrite guidance | Advanced | Adds standing guidance to Rewrite requests |
| Title guidance | Advanced | Adds standing guidance to autoname requests |
| Summary guidance | Advanced | Adds standing guidance to summary-take and chapter-summary requests |
| Aside guidance | Advanced | Adds standing guidance to Aside requests |

Each row uses the full-screen editor. Press `Ctrl+S` to keep the row in the
Settings draft. Press `s` in Settings to save the complete Settings document.

An empty Default Author Brief omits the global brief. An empty Default
Continue direction uses `Continue the story.`. An empty optional guidance row
adds no request block.

A writer can add guidance. A writer cannot replace a fixed operation contract.
1667 still owns Continue and append contracts, Rewrite selection and boundary
contracts, title output format and source quarantine, summary coverage rules
and the completion marker, Aside canon and source rules, and
provider-specific message folding.

Title, summary, and Aside still use the Utility Generation Profile. They do
not share one Utility prompt. Each operation has its own guidance row.

These writing prompts are machine-wide Settings values. A Profile Export does
not include them.

The first successful Settings save publishes Settings schema 5. An older
release refuses a schema 5 Settings document. Back up Settings before you try
`0.10.2-rc.1`. An older release cannot open schema 5.

## Settings views

Settings has two views: **Simple view** and **Advanced view**. Simple view
is the default. Simple view shows the Theme row, the Default Author Brief row,
the Default Continue direction row, the Default advisors row, the provider
row, the model row, the context size row, the base URL row, and the API key
row. Advanced view shows
every row. Every row this document names that is not in that list appears only
in Advanced view.

Press `,` to open Settings. Press `m` to switch between Simple view and
Advanced view. 1667 remembers your choice for your next session.

Press `Ctrl+P` or `:` and type a Settings row name to open that row. The
command palette also lists each Sampling control. If a row needs Advanced
view, 1667 opens Advanced view for this visit. It does not change your saved
view. If a row does not apply to the selected provider, 1667 selects the
provider row and reports that the requested row is not available.

## Provider support

1667 supports these provider protocols:

- Dry run
- OpenAI Chat Completions
- Text Completions
- Anthropic Messages
- `openai-codex-responses` for a ChatGPT plan
- `anthropic-subscription-messages` for a Claude plan

Settings contains these provider choices:

- OpenAI
- OpenAI-compatible
- OpenAI-compatible text
- Anthropic
- LM Studio
- Ollama
- llama.cpp
- llama.cpp text
- KoboldCpp
- KoboldCpp text
- ChatGPT plan
- Claude plan

The web UI can also download a model and run it on your computer. See
[Use a local model](web.md#use-a-local-model). 1667 then sets the **llama.cpp**
provider for you.

Use **OpenAI** for the official OpenAI endpoint. Use **OpenAI-compatible** for
OpenRouter and other compatible chat endpoints. Use **OpenAI-compatible text**
for an endpoint that implements `POST /v1/completions`.

Use **llama.cpp text** for the native `POST /completion` endpoint. Use
**KoboldCpp text** for the native `POST /api/extra/generate/stream` endpoint.
All release targets show the local provider choices.

The **prompt format** row appears only in Advanced view. See
[Settings views](#settings-views).

The **prompt format** row applies only to Text Completions. The `raw` prompt
format is the default. It joins message content with one blank line. The
`chatml` prompt format adds minimal ChatML markers. The `server-template`
prompt format asks llama.cpp to apply the template from the loaded model.
Only llama.cpp text offers `server-template`.

1667 does not infer a prompt format from the model name. Select the format that
the model requires. A saved chat connection stays on its chat protocol.

Dry-run mode tests the interface without a provider request.

Settings reads the model list from the selected provider. Use `Left Arrow` or
`Right Arrow` to select the adjacent model. You can also select the on-screen
arrows with the mouse. Press `Enter` to type a custom model name. If the model
list is long or comes from a plan connection, `Enter` opens a searchable list.
Settings reads the list again after you change the provider or the base URL.
Settings selects the model when the list contains one model and the model row
is blank. An unsaved stored API key can read the model list. Settings uses the
key for this request only. Save the settings to store the key.

### ChatGPT and Claude plan connections

The **ChatGPT plan** choice uses the fixed
`openai-codex-responses` protocol. The **Claude plan** choice uses
the fixed `anthropic-subscription-messages` protocol.

A plan connection has no base URL, API key, plain-HTTP option, or custom
header. Settings hides these controls. Do not enter a custom endpoint for a
plan connection.

Run `1667 auth login chatgpt` to sign in to ChatGPT. Run
`1667 auth login claude` to sign in to Claude. The command asks for consent
before sign-in. Run `1667 auth status` to read local sign-in metadata. Status
does not refresh a credential or contact a provider. A stale stored OAuth
credential shows `signed in (refreshes on next use)`. Run
`1667 auth logout chatgpt` or `1667 auth logout claude` to remove one local
credential.

1667 stores the OAuth access and refresh credentials in the private machine
tier. The project settings document stores no OAuth credential. Pi can use a
refresh credential to obtain a new access credential during a provider
operation. A refresh failure does not change the settings document.

These plan connections are an experimental community integration. The
provider can change or stop the sign-in flow. The provider applies its own
subscription limits, terms, and data controls. A provider change can also
change model behavior, output limits, request cost, and privacy controls.

ChatGPT output length is best effort. The provider can stop before the
configured maximum or apply its own limit. Claude plan support is experimental.

1667 reads each plan model list from the bundled Pi catalog. Select a model in
the **model** row, or enter a model ID manually. Catalog updates arrive with Pi
dependency updates. The plan choices use `gpt-5.5` and `claude-sonnet-4-6` as
current defaults. The provider catalog remains the authority. If plan sign-in
is unavailable, use an API-key connection. Use
**OpenAI** or **OpenAI-compatible** with an OpenAI key for ChatGPT-compatible
work. Use **Anthropic** with an Anthropic API key for Claude-compatible work.

A stored temperature stays in the Generation Profile when you use a plan
connection. 1667 omits temperature from ChatGPT plan requests. For Claude
plan requests, 1667 sends temperature only when the selected model and
reasoning mode accept it. This does not change the stored value. A later
provider or model can use the value again.

## Use Generation Profiles and Generation Routes

The rows in this section appear only in Advanced view. See
[Settings views](#settings-views).

A **Generation Profile** is one set of model behavior settings. It contains a
model, a temperature, a maximum output, a reasoning effort, a cache policy,
an alternative count, and an optional continuation prompt layout.

Select the **profile** row to see a Generation Profile. Use `Left Arrow` or
`Right Arrow` to select a different Generation Profile. Press `n` to create a
Generation Profile. Press `Shift+N` to duplicate the selected Generation
Profile. Press `e` to rename the selected Generation Profile. Press `D` two
times to delete the selected Generation Profile. Press `s` to save the changes.
See [Generation Profile transfer](generation-profile-transfer.md) to import,
export, or start a Generation Profile.
Press `i` on the profile row to select a Starter Profile or to read a file.
The import changes the Settings draft. Press `s` to save the draft.

A **Generation Route** selects a Generation Profile for one type of work. The
**default route** is required. The **prose route** and the **utility route** are
optional. An optional Generation Route uses the default route when its value is
**same as default**.

Continuation and rewrite operations use the prose route. Advisor requests,
chapter summaries, summary takes, and story names use the utility route.
The context meter uses the active prose route.

Select the **cache** row to set the cache policy. Use `Left Arrow` or
`Right Arrow` to select `off`, `auto`, or `long`. Settings shows an unavailable
message when the selected model cannot use the cache policy.

Select the experimental **prompt layout** row to control the continuation
prompt optimization. The default value is `off`. This value keeps the v0.8.0
compatibility prompt. Select `on` to use the `late-cache-stable` layout for
Continue and Retake. This layout moves the operation-specific contract after
the story history. It can change the writing style. The setting belongs to the
selected Generation Profile.

Select the **alt count** row to set the token probability count. Use
`Left Arrow` or `Right Arrow` to select `off` or a number from 1 to 20. The
TUI checks the value against the selected protocol and preset. The TUI
renders an unavailable row as `—` with a short reason. An unavailable row has
no selector action. If the profile contains a stored count, the row shows that
count and keeps its arrows. Select either arrow to turn the stored count off.

## Sampling settings

The sampling row appears only in Advanced view. See
[Settings views](#settings-views).

Press `,` to open Settings. Press `m` if the sampling row is not visible.
Select `sampling`. Press `Enter` to open the sampling panel.

The sampling panel holds these parameters:

- Top P, Top K, Min P, frequency penalty, presence penalty, and repeat
  penalty.
- Stop sequences and logit bias.
- DRY multiplier, DRY base, DRY range, and DRY breakers.
- XTC threshold and XTC chance.
- Dynamic temperature range, Mirostat, Mirostat tau, and Mirostat eta.

The panel groups the DRY parameters, the XTC parameters, and the
temperature-shaping parameters under a rule line.

llama.cpp and KoboldCpp are the presets that accept the DRY, XTC, dynamic
temperature, and Mirostat parameters. 1667 does not send these parameters to
another preset.

Select a scalar value. Press `Enter` to edit it. Press `Enter` again to keep
the value. The `mirostat` row reads `off`, `v1`, or `v2`. Press `Left Arrow`
or `Right Arrow` to step through these three states.

`mirostat tau` and `mirostat eta` need Mirostat on. The TUI shows the reason
"Mirostat is off." while Mirostat is off.

An unavailable empty Sampling control has no selector arrows or edit action.
The panel keeps the control visible so that you can read why it is unavailable.
If an unavailable list contains stored values, you can open the list to edit
or delete those values.

Select `stop sequences` or `dry breakers`. Press `n` to add a string. Press
`Enter` to edit the selected string. Press `D` two times to delete the selected
string.
Press `Left Arrow` or `Right Arrow` to reorder the strings.

1667 sends the DRY breakers only when the list holds one or more strings. An
empty list lets the provider use its own breakers. 1667 cannot tell a provider
to use no breakers.

A DRY breaker can hold a maximum of 40 UTF-8 bytes.

Select `logit bias`. Press `n` to add a token-ID and integer-bias row. Press
`Enter` to edit a row. Press `D` two times to delete a row.

Select `phrase bias`. Press `n` to add a phrase and an integer weight. Press
`Enter` to edit a row. Press `D` two times to delete a row. 1667 tokenizes the phrase
four ways: as typed, with a leading space, with a capital letter, and with
both. 1667 accepts the phrase only when every one of the four forms is one
token. 1667 shows the token IDs for each form.

Select `banned strings`. Press `n` to add a text phrase. Press `Enter` to
edit a phrase. Press `D` two times to delete a phrase.

On most presets, 1667 tokenizes a banned string the same way as a phrase
bias entry, and gives it a strong negative weight. A banned string makes the
text unlikely. It does not make the text impossible, because the same text
can come from different token boundaries.

KoboldCpp sends a banned string a different way. 1667 sends the literal text
to KoboldCpp's own banned-string field. KoboldCpp needs no token for this.
So 1667 accepts a banned string of more than one token on KoboldCpp. Every
other preset rejects a banned string of more than one token.

KoboldCpp's own document describes two ways it can stop a banned string. It
can change the model's vocabulary. Or it can back up the generated text and
try again. 1667 has not confirmed this behavior against a running KoboldCpp
server. A banned string on KoboldCpp makes the text unlikely, the same
promise as every other preset. It does not make the text impossible.

A banned string on KoboldCpp cannot name the same word as a phrase bias
entry in the same scope. This combination would boost and ban the same word
at the same time. 1667 refuses to save this combination. 1667 also refuses
to send it. 1667 shows the name of the conflicting phrase bias entry.

Phrase bias works only where 1667 can find the exact tokenizer for the
routed model, or ask the model server to tokenize a phrase for it. Banned
strings need the same tokenizer, except on KoboldCpp. A banned string on
KoboldCpp needs no tokenizer. 1667 shows a clear reason next to a row when a
phrase bias or a banned string is not available.

Press `Esc` to return to Settings. Press `s` to save the Settings draft.

The TUI checks each value against the selected protocol, preset, and model.
The TUI renders an unavailable scalar row as `‹ — ›`. The TUI shows a short
reason. The TUI keeps the draft when a save cannot use a configured value.

## Token probabilities

A token probability is the probability that the model gave one generated
token. An alternative token is one token that the model weighed at one
position. The token probability viewer shows the alternative tokens of one
take.

Token probabilities are off by default. An alternative token count makes
each response much larger. The provider must report every alternative
token at every position, not only the token it chose.

A Generation Profile holds the alternative count in
`profiles.<id>.tokenProbabilities`. The **alt count** row in Settings sets
it. See [Use Generation Profiles and Generation
Routes](#use-generation-profiles-and-generation-routes).

1667 sends the fields only to a preset that documents them:

| Preset | Sends token probabilities |
| --- | --- |
| OpenAI | Yes |
| OpenRouter | Yes |
| llama.cpp | Yes |
| KoboldCpp | Yes |
| LM Studio | Yes |
| Ollama | No |
| custom | No |

Ollama and a custom endpoint do not document the fields. 1667 never sends
the fields there. Anthropic Messages has no token probability field. 1667
never sends the fields there either.

A model can refuse the fields, even on a preset that documents them. 1667
then sends the request again without them. The generation keeps its prose
either way.

1667 reads each alternative token before it stores one. If an alternative
token contains the credential that 1667 sent, 1667 stores no alternative
token for that take. The generation keeps its prose.

Some servers send the alternative tokens of a full generation in one
message. KoboldCpp is one. 1667 sizes its limit for this message from the
output limit for the generation, up to a fixed ceiling.

A message within that limit can still be too large to keep. 1667 then
stores no alternative token for that take. The generation keeps its prose.

A message past the ceiling fails the whole generation. This is the same
result as for any other oversized response from the model.

Select a story part that has prose. Press `l` to open the token probability
viewer. The viewer shows the take's prose with the selected token marked.
Below the prose, it shows the alternative tokens the model weighed at that
position, with their probabilities and log probabilities. Use `←` and `→`
to move between tokens. Use `↑` and `↓` to move between alternatives. Use
`Tab` to move to the next story part.

### Continue from an alternative token

Use the llama.cpp preset for the prose model. Select a take that has token
probabilities.

1. Press `l` to open the token probability viewer.
2. Use `←` or `→` to select the token to replace.
3. Use `↑` or `↓` to select an alternative token.
4. Press Enter to start a new take.

1667 keeps the text before the selected token. It adds the alternative
token to this text. The model continues from the last character. The new
take has the same parent as the original take. The original take and its
story line stay available.

The new take keeps the human edit marks before the selected token. In
the TUI, press Esc before the first new text to return to your selection.

This operation requires assistant prefill. For chat and the server
template, llama.cpp must accept `POST /apply-template`. Use the default Jinja template engine.
Keep chat parsing on. The viewer shows why the command is unavailable for
other presets.

A token that contains only part of a character cannot replace a complete
character. A stop sequence can also remove part of a token. If 1667
cannot verify the complete token, select a different position.

The llama.cpp server can select a token outside the list of alternatives.
After generation, 1667 sends these token IDs in one request to
`POST /tokenize`. If this check fails, 1667 keeps the prose. The viewer
omits the alternatives at the positions that 1667 could not verify.

## Thoughts

Some models write reasoning text before they write prose. 1667 calls this
text a thought. A thought is not story prose. 1667 keeps a thought apart
from the prose of a take. 1667 never writes a thought into your story.

A thought belongs to one take. If you change to a different take, 1667
shows the thought of that take.

With the **Ollama** provider, 1667 asks the model to write without a thought.
A thought can take minutes on a computer without a fast GPU. To let the model
think first, set **Effort** to `low`, `medium`, or `high`. If the model cannot
think, Ollama then returns an error. Set **Effort** to `default` again.

Most providers count the tokens of a thought against the same output
limit as the prose. A long thought thus leaves less space for prose. If a
model that thinks stops too early, increase **max tokens** in Settings.

While the model thinks, the margin shows `⟳ thinking` and a count. If the
provider reports a thought token count, 1667 shows that count. If the
provider reports no count, 1667 counts the pieces of the thought that it
receives, which gives an approximate number. Press `Esc` to stop the
generation.

The **Reasoning** row, the **Keep thought** row, and the **max tokens** row
appear only in Advanced view. See [Settings views](#settings-views).

The **Reasoning** row in Settings selects how 1667 shows a thought:

| Reasoning mode | What 1667 shows |
| --- | --- |
| off | Nothing. 1667 shows no thought. |
| marker | The thought marker in the margin. This is the default. |
| open | Each thought, unfolded, above the prose of its story part. |

Select a story part that has a thought. Press `T` to unfold the thought.
1667 shows the thought above the prose of the story part. A rail and an
indent keep the thought apart from the prose. Press `T` again to fold the
thought. The `T` key does nothing on a story part that has no thought.

The **Keep thought** row controls storage. Keep thought is on by default.
1667 then saves each thought with its take. This also applies when you stop
after the model sends prose or when a clean timeout saves that prose. The
thought stays after you close the story. Set Keep thought to off to save no
thought. 1667 then shows each thought while the model writes it, but keeps
none of it.

Some routes cannot return reasoning text. A text completion route is one,
because that protocol has no field for it. The Reasoning row then shows
`‹ — ›` and gives the reason.

1667 cannot know in advance whether the other routes return reasoning
text. Thus the Reasoning row keeps your selection on all of them. If a
model writes no reasoning text, its take gets no thought marker, and the
Reasoning row does not change.

## Credentials and deadlines

A connection can refer to a stored credential or an environment variable.
1667 stores a pasted credential in the private machine-tier `secrets.json`
file. On POSIX systems, this file has mode `0600`. The project settings document
contains only the opaque secret identifier.

Local servers such as Ollama can use a connection without a credential. 1667
enables prompt cache controls only for exact official provider hosts.

The project settings document at `.1667/settings.v2.state.json` stores three
deadlines that 1667 applies to each model connection: **headers**, **idle**,
and **total**. A new network connection uses 120 seconds for **headers** and
for **idle**. It uses 30 minutes for **total**. The document also holds a
**first token** value, which 1667 keeps but does not read.

### Change a deadline in Settings

The **headers**, **idle**, and **total** rows appear only in Advanced view.
See [Settings views](#settings-views).

The Settings panel shows three of the deadlines in the **connection**
section: **headers**, **idle**, and **total**. Select a deadline row. Press
`Left Arrow` or `Right Arrow` to step the value. Press `Enter` to type a
value. The panel shows each deadline in seconds. 1667 stores a deadline in
milliseconds. Thus a deadline that is not a whole number of seconds shows
its decimals, and you can type a value with decimals.

The panel shows no row for **first token**. 1667 waits for the first token
until the **total** deadline, so a **first token** value cannot change a
request. To give a slow prompt more time, raise **total**.

You can also set `connections.<id>.timeouts.responseHeaderMs`, `idleMs`, and
`totalMs` directly in the project settings document. The document also holds
`firstTokenMs`, which 1667 keeps but does not read.

### The header and first-token deadlines, and prefill

Prefill is the model server's work before it sends the first output token.
The server computes its internal state for the whole prompt. It sends no
stream output while it does this. A large prompt takes longer to prefill
than a short prompt.

For an HTTPS server, the **headers** deadline uses its configured Settings
value. A model server that has not returned response headers within that time
is usually unreachable or misconfigured. 1667 ends the generation quickly in
this case.

For a plain HTTP server on your computer or on your network, 1667 does not
apply the default **headers** value of 120 seconds. Ollama and llama.cpp send
no response headers until the first output token. Thus, their first answer
includes the time to load the model and the full prefill. Only the **total**
deadline ends this wait. If you set a different **headers** value, 1667 applies
it. If the server does not run, the connection fails and 1667 shows the error
quickly.

A model server can finish prefill before it sends response headers, or after
it sends them. 1667 cannot tell which side of that a given server is on. So
1667 waits for the first token until the **total** deadline. This wait
covers the whole time a server can spend on prefill after it sends headers.

Increase the **total** deadline in Settings when a model server needs more
time to answer, including time spent in prefill on a large prompt or on slow
hardware.

1667 no longer reads the **first token** value. A settings document keeps the
`firstTokenMs` field, and 1667 accepts it, but the value changes no request.
Only the **total** deadline limits prefill.

This design has one tradeoff. A generation from an HTTPS server that never
receives response headers still ends at the **headers** deadline. A generation
that receives headers and then produces no output still ends, but only at the
**total** deadline. 1667 accepts this cost: a model server that fails right
after it sends response headers goes undetected until the **total** deadline
passes.

## Connection security

1667 permits plain HTTP to a model server on the same computer. No setting is
necessary. The server can run under a different user account. For example, the
Ollama service on Linux has its own account.

Plain HTTP provider endpoints cannot use credentials.

A provider connection can also permit plain HTTP on a private network. Set
**plain HTTP** to `on` for that connection. 1667 resolves the host once. It
requires a private-network address. It then pins the verified address.

In the TUI, the **plain HTTP** row appears only in Advanced view. See
[Settings views](#settings-views). In the web UI, the row also appears in the
Simple view when the base URL is an HTTP address on another computer.

Public hosts require HTTPS. All connections with credentials also require
HTTPS.
