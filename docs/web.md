---
summary: Start and use the web UI that `1667 web` serves
read_when:
  - changing `1667 web` or the web UI
  - changing the keys of the web UI
  - answering a question about the token URL or the project lock
  - answering a question about the update notice of the web UI
  - changing the local model, or the files that it downloads
---

# Web UI

The web UI is a browser page for your story project. It does the same work as
the TUI. You can write, read, and change stories in it.

This document uses these Technical Names:

- The web UI is the browser page that `1667 web` serves.
- The token URL is the address that `1667 web` prints. It has a private token.
- The project lock is the lock that lets one process at a time open a project.
- The update notice is the message that tells you that a newer version of 1667
  is available.
- The local model is a model that 1667 downloads and runs on your computer.

## Start the web UI

Go to a project folder. Run this command:

```sh
1667 web
```

The command opens the project. It takes the project lock. It prints the token
URL:

```text
1667 web: serving /path/to/project at http://127.0.0.1:53124/#token=...
Press Ctrl+C to stop.
```

By default, the command opens the token URL in your browser. If it cannot open
the browser, open the token URL yourself.

Use these options to change the start:

| Option | Effect |
| --- | --- |
| `--data <path>` | Open this project root. |
| `--global` | Open the machine-wide project. |
| `--demo` | Use the sample story without a project. |
| `--port <n>` | Use this port. The default is a free port. |
| `--no-open` | Do not open the browser. |

The sidebar shows the name of the project folder. The machine-wide project has
the name "My stories". Put the pointer on the name to see the full path.

Press Ctrl+C to stop the command. The command closes the page and releases the
project lock.

### Use the sample story

Run `1667 web --demo`. Do not use `--data` or `--global` with `--demo`.
The command opens no project. The URL ends in `/?demo` and has no token.
The browser keeps your changes only until you reload or close the page.

## Use a local model

You can write with a local model. You do not need an account, a key, or a
different program. Your stories stay on your computer.

1. Open the settings. In a new project, select **Connect a model** below the
   composer.
2. In the row **On this computer**, select **Use a free model on this computer**.
   1667 downloads the llama.cpp program and looks at your graphics card.
3. Select a model. 1667 shows the size of each download and suggests one model
   for your computer.
4. Continue to write while the model downloads. Keep 1667 open.

When the model is ready, 1667 saves it in the settings of the project. Then
Continue writes with it.

| Model | Download | Use it on |
| --- | --- | --- |
| Gemma 4 E2B | 3.3 GB | A computer with 8 GB of memory or more |
| Gemma 4 12B | 7.0 GB | A graphics card with 12 GB, or a Mac with 16 GB |

Without a graphics card, Gemma 4 12B can take some minutes for one story part.

If the connection breaks, 1667 continues the download from the same position.
If you select **Cancel**, 1667 keeps the part that it has.

The local model starts and stops with `1667 web`. The TUI cannot start it.

### Stop, change, or delete a local model

Use the row **On this computer** in the settings:

- To stop the local model and release its memory, select **Turn off**. To start
  it again, select **Start** below the composer. All open projects share one
  local model. Thus, **Turn off** stops it for each of them.
- To use a different model, select **Change model**. The first model stays on
  until the download of the second model is complete.
- To use the model that runs in a second project, open the settings of that
  project. Then select **Use in this project**.
- To release the disk space, turn the model off. Then select **Delete**.

To write with a different provider, turn the local model off. Then change the
**Provider** row and save. A local model that stays on starts with each run of
`1667 web` and uses memory.

### Files and network requests

1667 downloads a file only after you select its button. It gets llama.cpp (MIT
License) from GitHub, and the models (Apache License 2.0) from Hugging Face.
1667 compares each file with a fixed checksum before it uses the file. The
requests contain no story text.

The files are in one directory for all projects:

- macOS: `~/Library/Application Support/1667/State/local-model/`
- Linux: `$XDG_STATE_HOME/1667/local-model/`, or
  `~/.local/state/1667/local-model/` when unset
- Windows: `%LOCALAPPDATA%\1667\State\local-model\`

The file `server.log` in this directory contains the messages of llama.cpp. If
the local model does not start, read this file.

The local model uses the address `http://127.0.0.1:16670/v1`. Other computers
cannot reach it. Other programs on your computer can use it while it runs.

### Systems without a local model

On a Mac with an Intel processor, the row **On this computer** does not appear.

On Linux, the local model needs a newer system than 1667 does. An x64 system
must be as new as Ubuntu 22.04. An Arm system must be as new as Ubuntu 24.04. On
an older system, 1667 shows an error before you select a model.

## Keep the web UI private

The web UI listens on the loopback address `127.0.0.1` only. Other computers
cannot reach it.

The token URL holds a private token in its fragment. The browser does not send
the fragment to the server. The page reads the token. Then it removes the token from the
address bar. The page keeps the token for this tab only. Each run makes a new
token.

Obey these rules:

- Do not share the token URL. Anyone who has it can read and change your
  stories.
- Open the token URL again after you restart the command.

The server refuses a request that has no token. It also refuses a request that
has a wrong Host header or a foreign Origin header.

## The project lock

When `1667 web` opens a project, it takes the project lock. The TUI, `1667 serve`,
and a second `1667 web` cannot open the same project at this time. They stop
with an error that names the process that holds the lock.

To use the TUI again, press Ctrl+C in the terminal that runs `1667 web`.

The web UI and the TUI keep one reading position for each story. The program
that runs second opens the story at the position that the first one saved.

## Update notice

1667 looks for a newer version in the background. The web UI shows the update
notice as one toast. The toast names the new version. Click the X in the toast
to close it. Press `!` to read the update notice again in the notice log.

The web UI does not install the new version. If an Ownership Record identifies
a Managed Installation, the update notice also shows the `1667 upgrade`
command. Run that command in a terminal.

The check reads public package data from the npm registry. It sends no story,
prompt, account, or configuration data. The TUI and the web UI make the same
request and keep one result for 24 hours. A run of `1667 web` after a run of
the TUI usually makes no request.

To stop the check, use one of these methods:

- Set `updates.mode` to `off` in `~/.config/1667/config.json`.
- Set the environment variable `AI_1667_NO_UPDATE_CHECK` to `1`.

The TUI and the web UI read the same file and the same variable. A change
applies to both.

## What the web UI does

### Library

The Library lists your stories. Use it to create, open, rename, and delete a
story. Type in the filter to find a story by its title. Press `o` to switch
story or to go to the Library.

Choose light or dark. Choose one color palette: Ink, Typewriter, Grove, or Nocturne. The
web UI remembers your choice in this browser.

### Story page and writing

A story page shows the story line that you selected, one story part at a time.
Press the arrow keys to move between story parts and between takes.

Use the composer to make the next story part:

- Continue asks the model for the next story part. Press Space.
- Direct asks the model for a story part that follows your direction. Press
  Enter or `i`, type the direction, and send it.
- Retake asks the model for a new take of the selected story part. Press `r`.
  Press `R` to edit the prompt first.
- Write lets you type a take yourself. Press `w`. You do not need a model.
- Edit changes the prose and the prompt of a take. Press `e`.

Press Esc to stop a request that runs. Press `x` to open the actions menu for
a story part. Press `D` to delete a take and the takes below it. Press `y` to
copy a story part. Press `Y` to copy the whole story line.

Press `n` to edit the Author's Note. In the command palette, choose "author
brief" to edit the Author Brief. Choose "autoname story" to ask for a title.

Press `z` to turn typewriter mode on or off. Typewriter mode keeps the
selected story part in the middle of the page.

### Compare and merge sibling takes

1. Select a story part with two or more prose takes.
2. Open the command palette.
3. Select "merge takes".
4. Select "Take A" and "Take B".
5. To see the differences in events, tone, and Facts, select "Compare".
   You can omit this step. The comparison makes one model request.

To specify what to keep, select "Merge". Type an instruction such as
"Keep the dialogue from A and the ending from B." Select the "Merge" button.

To let the model write a new passage from both takes, select "Synthesize".
This option works best with a strong model. Select the "Synthesize" button.

1667 saves a new sibling take. Both source takes stay in the story.
The Generation Record of the new take identifies both source revisions.

To use both sources again, select "merge takes". Select the two takes again.
To write a new instruction without the two sources, press `Shift+R`.
You cannot use a token alternative while the instruction needs both sources.

### Ask advisors for directions

1. Select the story part where you want to continue.
2. Press `Shift+A` to get three directions in one request. You can also
   select "ask advisors" in the command palette.
3. Check the directions against the goals of the characters.
4. Edit the directions as necessary.
5. Select the check box for each direction that you want to use.
6. Select "Continue". Each selected direction gives you one sibling take.

While you wait, "Suggested directions" shows the elapsed time in seconds.
If the model request fails, the dialog shows the error. Select "Try again"
to send one new request for the same part. To change the model settings
first, select "Cancel". The advisor request does not change the story.
If you leave the story page while you wait, 1667 cancels the request.

If the provider refuses a request, 1667 shows the directions again.
Only the directions that still need a take stay selected. If 1667 saves a
partial take after a timeout, it clears the selection for that direction.

If the connection closes, you can copy your edits from "Unsaved work".
Select "Reconnect". Check the last take before you start Continue again.
Only unsent directions stay selected.

To ask a question about the story, press `a` to open Aside.

To change the default descriptions, open Settings. Edit "Default advisors".
Write one description on each of three lines. Select "Save".

To change the advisors for one story, open Settings from that story.
Select "Advanced". In "This story", edit "Story advisors". Select
"Save for this story". To use the default advisors again, clear the field.
Then select "Save for this story".

### Concept tags

Press `:` in a story. Select **concept tags**.
To analyze a take on another line, select it in **Take to analyze**.
Select **Analyze selected take**. The current line stays open.
Select a tag to see its passages.
For long lists, select **Next** or **Previous** to change the page.
Select a passage to go to its part.
Press Escape to close the list.
The tags stay out of the manuscript.
See [Use concept tags](model-providers.md#use-concept-tags) to enable analysis in Settings.

### Part menu and the command palette

Press `x` to open the part menu of a story part. These items change the
story:

- Select text in a part. Choose "Rewrite selection" to rewrite that text in
  place.
- Choose "Copy story line below". Then go to another part and choose "Paste
  story line below". This copies a story line to the other part.

These palette commands change the story:

- "summary take" saves a summary as a new take. Then the web UI selects
  the new take. If the server is busy, the web UI repeats only the step
  that failed. If the story line changed, check the map for the saved take.
  Select "Stop" to cancel the next attempt. The saved take stays in the map.
  If you stop before you see a confirmation, check the map for the take.
  If the summary covers less of the story than you requested, the web UI
  tells you when it confirms the save.
- "prune drafts & discarded" deletes the drafts and the discarded takes.
- "attach image" opens a file chooser. The composer sends the image with your
  next request. The composer also has an Attach image button. The button works
  only when the model accepts images.

### Map

Press `m` to open the map. The map shows all takes of the story. It has the
path view, the tree view, the mass view, and the grid view. Press `m` again to
change the view. Press `a` to show or hide the sketches. Press Enter on a take
to select the story line that goes through it. Press `h` to read the generation
records of the take under the cursor. While a generation writes, the map marks
the story part that it writes.

These keys depend on the view:

- Tree view: Press `l` to follow the story line of the take. Press Tab to hide
  the lanes and open the take in the path view. Press `f` to open the Fact
  lens.
- Mass view: Press `s` to change the sort order. Press `l` to open the story
  line in the path view.
- Path view: Press `D` to delete a take. Press `t` to tag its story line.
- Grid view: Press the arrow keys to go to the nearest tile. Press `l` to open
  the take in the path view. The keys `s` and `a` do nothing in this view.

The grid view shows each story part as one tile. It includes the parts of all
story lines. It does not show chapter summaries. Parts with similar words are
near each other. The color of a tile shows its group. The group chips and the
footer show the name of the group. When the keys of a Fact match a group, the
group uses the name of the Fact.

The grid view has these controls:

- Group chips: Select a chip to dim the tiles that are not in the group. Select
  "All parts" to show all tiles again.
- Filter parts: Type a word to dim the tiles that do not contain it. The field
  shows how many parts match. Press Esc to clear the filter and go back to the
  grid.
- Reading line: Select this button to draw the story line that you read. The
  grid view draws the 20 parts before the cursor and the 20 parts after it. The
  tiles on this story line always have an accent mark.
- Zoom buttons: The overview shows each part as a small colored cell. The other
  levels show a title and some text. A story of more than 600 parts opens at
  the overview.

The grid view reads only the first words of each part. It sends nothing to a
model. When you add a take, most tiles stay near their last position. The grid
view needs at least 20 parts.

The Fact lens shows one Fact against all takes of the tree. Press `f` or Tab
to go to the next Fact. Press Enter to open the Anchor of the Fact. Press `e`
to edit its Fact State. Press Esc to close the lens.

### Tags and chapters

Press `t` to tag the story line at the selected story part. A tag has a name
and a status. Press `c` to open the chapters. Press `C` to end a chapter at the
selected story part. Press `[` and `]` to go to the previous and next chapter.
Press `u` to undo the last chapter break change.

### Facts and Fact States

A Fact is a note that 1667 sends with each request. Press `f` to open the
Facts. Use the Facts view to add, change, and delete a Fact. Each Fact shows
the Fact budget that it uses.

A Fact State is one version of the Fact body. Add a Fact State at a story part
to change the Fact from that story part on. An End State stops the Fact on that
story line. A Fact State shows an Anchor mark at its story part.

Press `F` to show the Facts rail, or to set it to auto or off.

### Fact State proposals

A Fact State proposal gives you a possible new Fact State and a quote from
the take. If the Fact has a tag, the proposal shows the tag beside the name.
Only you can accept a proposal.

1. Press `f` to open the Facts panel.
2. Turn on "Suggest Fact State changes".
3. Use Continue, Direct, or Retake.
4. In the Facts panel, compare the quote with the current and proposed Fact
   States.
5. Choose Accept or Reject for each proposal.

Accept adds a Fact State with its Anchor at the quoted story part. Reject
removes the proposal. Neither action changes the prose. If you select a
different take, you cannot accept a proposal for the previous take.

The switch is off by default. This computer keeps the setting for each story
in each project. When you turn it on, 1667 can send one extra model request
after each completed take. This request can increase the cost. If no
applicable Fact can receive a new Fact State at this part, 1667 skips the
request. The browser keeps proposals until you reload or close the page.

### Fact consistency check

A Fact consistency check reads a chapter or a story line. It reports prose that
contradicts a Fact. In the command palette, choose "check chapter against
Facts" or "check story line against Facts". The page shows how many story parts
and requests the check uses. Choose Check to start it.

While the check runs, the bar shows how many requests are complete. To stop the
check, choose Stop or press Esc. A stopped check saves no findings. The findings
of the last complete check stay available.

The Findings view lists each finding: the Fact, the quote, and the
contradiction. Click a finding to go to its story part. Choose "show Fact
findings" to open the last check again.

### Inspectors

An inspector is a page that shows what the model received or returned. Press
Esc or choose Back to close it.

- The next request viewer shows the exact messages of the next request. In
  the command palette, choose "next request". On a Mac, press Control+R. You
  can also choose "View next request" in the context meter.
- The generation records page shows the records of a take. Press `h`. It also
  works in the map.
- The token probabilities page shows the probabilities of the tokens of a
  take. Press `l` to open the page. With llama.cpp, use `←` or `→` to
  select a token. Click an alternative token. Choose "Continue as new take".
  The model continues from that token. The original take stays available.
- Press Shift+T to show or hide the thought of a take. You can also click
  Thought under the part header. While the model thinks, the thought shows
  the new text as it arrives. The open thought moves to the newest text. If
  you scroll up, it stops. Scroll to the end to start again. When a new take
  is saved, its thought closes. Press Shift+T again to read the saved thought.

### Aside

Aside is a chat about the story. It does not change the story. Press `a` to
open it. Ask a question and read the answer. Use the Use menu of an answer to put
its text in the story.

### Search

Press `/` to search the text of the story. Type two or more characters. Press
Tab to search all stories. Press Enter to go to a hit. Select "Aa" to match
case.

### Command palette, keys help, and notice log

- Press `:` to open the command palette. Type to find a command. Press Enter to
  run it.
- Press `?` to open the keys help. It lists the keys that the web UI uses.
- Press `!` to open the notice log. It lists the messages of this tab.
- Press Esc to close each of them.

### Settings

Press `,` or click the gear in the sidebar to open the settings. The Simple view
shows the main rows. The Advanced view shows every row. The settings include
the provider, the base URL, the model, the context size, the Default Author
Brief, and the Default Continue direction. They also include the sampling
parameters and the Generation Profiles. Choose Save to keep your changes.

### Context meter

The composer shows the context meter. It shows the size of the next request and
the context window. Click the meter to see the token count for each part
of the request. The meter also shows which Facts and chapters the request
includes.

For long story lines, the [Memory section](model-providers.md#recall-earlier-text)
can contain passages from earlier story parts. Click a part number in the
meter or the request viewer to go to that part in the story.

### Import and export

To import a file, open the Library. Click Import, or drop a file on the page.
The web UI reads these files:

| File | Result |
| --- | --- |
| `.openloom` | One new story for each Open Loom tree |
| `.md` | A new story |
| `.jsonl` | A new story from a SillyTavern chat |
| `.story`, `.scenario` | A new story from a NovelAI Archive |

In an open story, open the command palette. Choose "import character card" to
add the Facts of a character card. Choose "import archive" to add the Facts of
a `.lorebook`, `.json`, or `.png` file. A dialog lists the Facts that the import
added and the data that it left out. The web UI refuses a file above 20 MB.

To export all takes, select "export open loom" in the command palette.
The browser downloads a file with the extension `.openloom`.
[Check the file for private data](story-storage.md#export-a-story) before you share it.
For the selected story line only, select "export markdown".

## Keys that differ from the TUI

The web UI uses the key table of the TUI. Press `?` to see the keys that the
web UI handles. The web UI differs from the TUI in these ways:

- The palette opens with `:` only. The browser keeps Ctrl+P for printing.
- Ctrl+R and Ctrl+G stay with the browser, except on a Mac. On a Mac, the
  browser uses Command, so Control is free for the web UI. Ctrl+G opens the
  context details. On other systems, use the
  command palette or the context meter.
- Ctrl+U and Ctrl+D stay with the browser. Press Page Up and Page Down to
  scroll.
- Alt+Left and Alt+Right stay with the browser. They go back and forward in
  the history of the browser.
- A key does not run a command while a field has focus. Type in the field
  instead. Press Esc to leave the field.
- Ctrl+S matches case while the search field has focus. Everywhere else, the
  browser saves the page. The "Aa" button also matches case.
- `/` opens the full-text search.
- The web UI has no quit key. Press Ctrl+C in the terminal to stop it.
- The Back and Forward buttons of the browser move between the Library, a
  story, and its map.

## Settings and API keys

A new project has no model. Until you connect one, Continue writes sample text.
The composer shows a line that tells you this. Select "Connect a model" to open
the Connection section of the settings. The line goes away when you save a
provider.

Open the settings and choose the provider. Type the API key in the API key
field. Choose Save.

If the provider lists one model, the web UI selects it automatically. This
replaces the previous model name. If the provider lists more than one model,
use the arrow beside the Model field to open the list. Select a model from
the list. You can also type a model name in the Model field.

1667 stores the API key on this computer. The web UI never shows the key again
after you save it. It shows only that a key is stored. To replace the key, type
a new key.

The web UI cannot sign in to a subscription plan. Run `1667 auth login` in a
terminal. See [Facts, context, and model providers](model-providers.md).
