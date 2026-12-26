# Plotema user guide

[Start here](../README.md) · [Running a team workspace](hosting.md) · [Runtime reference](../crates/runtime/README.md)

Use the sample to try a workflow, or jump straight to the part of your project you are working on.

| I want to… | Start with |
| --- | --- |
| Write a script or a novel | [Templates](#starting-from-a-template), [continuous writing](#writing-across-scenes), [screenplay layout](#preparing-a-screenplay) |
| Organize the story | [Scene cards](#planning-on-scene-cards), [pacing](#comparing-storyline-pacing), [setups and payoffs](#checking-setups-and-payoffs) |
| Check continuity | [Character knowledge](#checking-what-a-character-knows), [relationships](#tracking-relationships-through-a-story), [objects](#tracking-an-object-through-a-story) |
| Give the reader a choice | [Branches](#writing-and-testing-a-branch), [tests after a rewrite](#testing-a-story-after-a-rewrite), [offline playtests](#sending-an-offline-playtest) |
| Work with a team | [Assignments](#assigning-scenes-to-writers), [reviews](#reviewing-a-script), [parallel edits](#combining-parallel-edits) |
| Prepare a handoff | [Translation](#translating-a-project), [actor sides](#preparing-actor-sides), [recording](#preparing-a-recording-session), [storyboards](#cutting-a-storyboard) |
| Work with a large project | [Paged scripts](#working-with-a-paged-script), [long manuscripts](#organizing-a-long-script), [large transfers](hosting.md#large-script-transfer) |
| Protect my work | [Backups](#workspace-backups), [desktop recovery](#recovering-a-desktop-draft), [working copies](#working-copies-and-handoffs) |
| Build or extend Plotema | [Desktop development](#desktop-development), [architecture and checks](#architecture-and-checks), [license](#license) |

**Status** · Plotema 0.1.0 Release Candidate 1 (RC1), for local evaluation. The application and installer use version 0.1.0. Check **Settings** for the RC1 label.

Start with the included sample or a copy of your project. Back up the entire workspace before testing an import, changing storage formats or opening existing data in a new build. Keep the matching client and server together for team testing. Installation and upgrade on Windows and macOS still need independent verification. Validate Final Draft and Unity handoffs in the receiving application before relying on them for production.

## Try a project

The first launch opens **The Last Signal**, an editable short story with two endings. To get another copy, open **File → Projects → Sample project**. Choose **File → New project** to start writing in a blank scene or preview an outline.

1. In **Script**, place the cursor in a line of dialogue. Open **Character** beside **Scene** and **Line** to see the speaker's profile, reference files and other appearances. The inspector follows the selected line.
2. Open **Storylines** to see where several arcs meet in one scene. Add a beat without a scene, assign it later and rearrange it in **Beat order**. Moving a beat leaves the playback order intact.
3. Scroll to **Choices** in the opening scene. Expand both choices and edit a response directly. Use the pencil to change the destination, label, condition or effect. A paragraph menu can split a scene and move the remaining blocks and outgoing choices together.
4. Switch to **Story map** to connect scenes or adjust their layout. In **Locations**, place a scene on a map image. Lines between scene pins follow your choices. Draw paths to plan movement independently.
5. Press **Play** and choose **Check the logbook**. Continue to **Footsteps Below**. Compare the available responses with the route through **Answer the call**. **Inspect path** shows the values changed by each choice and explains why other choices are unavailable. Read and export just the route you took.
6. In **Characters**, review a character's background, relationships and voice notes. The table icon opens a sortable cast breakdown. Preview an actor brief before exporting. In **Assets**, check which characters, locations and scenes reference a file.
7. In **Dialogue**, filter by speaker, line ID, review status or recording state. Select across pages to update a batch or export a subset. Changing a recorded line marks it for pickup. Approved translations of changed dialogue go back to review.

## Bringing a branching story from Twine

Open **File → Projects → Import** and choose a UTF-8 Twee file (`.twee` or `.tw`), a published Twine 2 HTML file or a Twine 2 HTML archive. **Paste Twee → Try an example → Preview** opens a small story without a file. You can also write a branch directly in the paste field.

```text
:: Start [Harbor]
Marin: Where did you find this?
[[Show the ticket->Ticket]]
[[Leave->Pier]]

:: Ticket [Harbor]
Ash: It was in the lining of your coat.
[[Pier]]

:: Pier
A light flickers in the upstairs window.
```

1. Choose a story if the archive contains several. Check **Opening passage**. A flag marks the start. Without a declared start, Plotema uses a passage named `Start` or the first passage. Resolve a missing declared start before proceeding.
2. Follow a choice in the preview or use **Incoming** to inspect its sources. **Needs review** narrows the list to broken links, passages held for review and passages unreachable from the opening. Changing the start or fixing a link updates the list. Unreachable passages remain in the project.
3. Select a missing destination to redirect every reference to it or create one blank scene for that name. **Create missing scenes** fills only the remaining gaps. **Edit passage** changes a copy of the text. Reopen the editor and choose **Use original text** to undo that passage's edits.
4. In **Characters**, select the names that introduce dialogue. Lines with other prefixes retain the full text as action. In **Storylines**, choose which tags become storylines. Unselected tags go into scene notes. Give two entries the same name to merge them. Passage positions can guide the story map on this device. Plotema spaces out rows and columns to accommodate choices.
5. Check the counts and exclusions under **Review import**. **Create** saves a new project. Open **Play** to test its branches. The original file stays unchanged.

The reader turns static links such as `[[Pier]]`, `[[Leave->Pier]]`, `[[Pier<-Leave]]` and `[[Leave|Pier]]` into choices. Inline links also leave their visible words in the script. Plotema does not run a Twine story engine. Recognized macros, embedded markup and ambiguous link syntax move the entire affected passage into scene notes, including its links. Rewrite it before importing or rebuild its logic in the project. Check format-specific expressions manually. Scripts, styles and special setup passages are excluded. Keep the source file for these and for exact formatting.

The source limit is 6 MiB, with up to 10,000 passages and 100,000 lines and links combined. Project size limits still apply. In a browser, **Preview** sends the entire source to your workspace server, including unselected stories. Use the desktop app to keep the source on your machine.

## Importing a dialogue sheet

Choose **File → Projects → Import** and select an Excel workbook (`.xlsx`) or a UTF-8 table (`.csv` or `.tsv`). To try the workflow without a file, choose **Paste table → Try an example → Map columns**. The example contains two speakers and a choice with two destinations.

1. Choose a visible worksheet or check the separator. Set **Header row** to the row with your column names, or enter **0** to keep the first row as script data. Rows above the header stay out of the project.
2. Select a heading to change its assignment. **Text** is required. With just text and a speaker, rows with a name become dialogue and rows without one become action. Speakers and listeners share character profiles. Use **Production field** for extra line details such as the recording studio. A heading like `Translation:fr` adds a draft French translation.
3. For a branching script, give each scene a **Scene ID** and each row a unique **Line ID**. Use **Destination scene** on a choice row to point to a scene ID. The text becomes the choice label. Without IDs, destinations must match scene titles exactly. For linear stories, leave the destination column unassigned and choose **Link scenes for playback**.
4. Type a word or source row number in **Filter**. In the example, search for `minute`. The table scrolls to **G3 · Text**. Press Enter to see the French translation in **K3** on the same row. Select the address at the bottom to edit the full cell with the first match selected.
5. Choose **Check script** to validate all mapped rows, including those outside the current filter. Select an issue to open its cell and correct the value.
6. Check the excluded columns, scene order and cast. Choose a response in the preview to visit its destination. **Create** saves a new project. Your original file and existing projects stay unchanged.

Use Ctrl+F to focus **Filter**. Enter and Shift+Enter move forward and back across cells and pages. Each matching cell counts once, even if the word occurs twice. An exact row number also matches the row itself. Ctrl+Enter opens the active cell for editing. On macOS use Command in place of Ctrl. Press Escape in a populated filter to return to your previous position. Cell edits stay in the import preview.

Keep identifiers with leading zeros in text cells. Plotema reads stored numbers without Excel display formatting. Hidden sheets, rows and columns are excluded, merged cells retain their top-left value, and formulas are never evaluated. Replace a mapped formula with plain text or exclude its column. The input limit is 8 MiB. On a hosted workspace, **Map columns** sends the entire file, including other worksheets, to your server. To share only a selection, copy those cells into **Paste table** instead.

## Starting from a template

In **File → New project**, enter a title and press Enter to start with one blank scene. To sketch an opening before choosing a structure, fill in **First scene**. The scene name, heading, synopsis and opening action follow you as you switch templates. Only **Create** writes them into a project. They apply to the first scene in outline order, even when the playback flag marks a later scene.

| Starting point | What you can try |
| --- | --- |
| Feature film | Follow eight beats across three acts, from opening image to resolution. |
| Series | Set 1–52 episodes. Check where the two storylines meet in each five-scene episode. |
| Novel | Choose 1–100 chapters with 1–20 scenes each. |
| Stage play | Choose scenes per act and use a world template to record props. |
| Audio drama | Write an introduction and three sequences, then add music and microphone notes to lines. |
| Branching story | Try 2–8 routes that converge before a choice between two endings. |
| Conversation hub | Choose up to 24 topics. Revisit the hub after each topic or take the exit. |

For a linear script, **Link scenes for playback** adds a connection from each scene to the next. Clear it to work on the outline alone. For a branching script, inspect **Choices** for the entry point, wording and destination of each connection. A small diagram appears for simple routes. Check **Storylines** and **Fields** for assignments and production or world definitions.

### Planning the cast and locations

In **New project → Cast & locations**, add a character or a location. Give a character a story role and a color. Select the scenes in which the character appears, even if they have no dialogue. Leave scenes unchecked to keep a profile for later. Once the project opens, press **F2** in a dialogue paragraph to choose from the cast.

For example, to put a conductor in every scene of the second episode of a four-episode series, select the conductor, filter scenes by `Episode 2` and check **Select matches**. An exact group name takes priority, so this skips episodes 20–29 in a longer series. Otherwise the filter looks for part of a name, group path or scene number. Check the count before selecting. Selection includes every matching page. Clearing the search keeps those links.

A scene can have several characters and one location. Review the list of previous locations before replacing them. Check the names under each scene in **Outline** before choosing **Create**. Assigning a location leaves the scene heading as written.

Profiles stay with the draft when you switch templates. Each starting point has its own scene links. Returning to a built-in outline restores links to the scenes still present. Saving a copy keeps the current links in your draft. **Save template** and **Export template** exclude the draft profiles, links and first-scene edits. Deleting a profile removes its links from all outlines in this draft.

### Reusing a structure

1. In **New project**, choose **Use a project** and select a full or paged script you can edit. The preview uses its saved revision. If another writer updates the script, refresh the source list and review the preview again. In the full editor, you can also choose **File → Save as project template**.
2. The default keeps the outline and playback start, with numbered group and scene names. Select the titles, connections, choice text, storylines or field definitions you want to carry over. Clear **Scene and group structure** to reuse schemas with one blank scene. This also works when a paged script exceeds the template limit of 10,000 scenes.
3. Review the preview before saving or exporting. **Copied connections are unconditional.** Rebuild any rules that should hide an option or change a value. Script paragraphs, characters, notes, media, field values, project history and access grants stay in the original project.
4. Choose **Save template** and give it a name. To replace a saved structure, select it in the save dialog and confirm the update. If someone has changed it, reload the library and review the target again. Each project you create is independent. Editing or deleting a template leaves those projects intact.

The desktop workspace, each named server account and the shared-password workspace have separate libraries. Anyone using the same workspace password shares that library. Keep up to 64 saved templates per library. **Export template** writes a `.plotema-template.json` file. Review names, descriptions, choice text, field names and option labels for sensitive information before sending it. **Import template** previews a file up to 2 MiB. Save it to keep a copy in the library.

## Moving around a project

Use **Go to** at the right of the tabs or press **Ctrl+G**. The first screen groups views by task. The numbers beside views show project totals such as scenes, characters, events or dialogue lines.

- Type a title, an alias or a stable ID to jump to a record. In the sample, try `Eli Ward` or `#5`. The latter looks for a scene by script position or assigned production number. Check the title if a production number matches another scene's position.
- Type `>` to browse commands or open **Commands** directly with **Ctrl+Shift+P**. For example, type `>New scene`. The command list uses the same actions and availability as the editor menus.
- Use Up, Down, Page Up and Page Down to move through results, Enter to open and Escape to close. Search results are limited to the best 60 matches. Use **Search project** for text beyond a record's title or opening excerpt, including translations and detailed notes.
- Use the **Go back** and **Go forward** arrows beside project search to retrace a visit. Returning to a script paragraph restores the selection offsets when available. Moving the caret or stepping through ordinary paragraphs in the same scene keeps one place in the trail. Visiting a new destination after going back starts a new path.
- **Recent** lists places visited in the open workspace. Clear it to reset both directions. The trail is held in memory while editing this project. A destination opens the corresponding view and record. Filters, zoom and scroll positions within a view can change.

### Keeping tools together

Open **All views** beside the project name and choose **Writing**, **Story and world**, **Branching** or **Production**. Each set includes the script. Pick **All views** to see every tool again. On a small screen, use the panel icon beside the project and the three-dot **View controls** menu at the far end of the bar.

- The arrows at either end of the tabs page through the available tools without opening another editor. With a tab focused, use the left and right arrow keys to switch views.
- A link, bookmark, history entry or **Ctrl+G** can take you anywhere in the project. A view outside the set appears temporarily in italics. Returning to a regular tab removes the extra tab.
- Each set starts with your current panel layout. Try **Writing**, hide the bottom panel with **Ctrl+J**, then switch to **All views**. The previous layout returns. Each set remembers panel sizes, visibility, the bottom tool and how references are arranged. **View → Reset layout** resets the active layout and returns to the script. Your choice of tabs stays intact.

In **Script**, open **… → Customize toolbar** to choose tools for the active tab set. Move frequently used tools up the list to keep them visible in a narrow editor. **…** always lists the available actions for the current paragraph. **Restore defaults** in this dialog resets only the toolbar when you save.

While typing in **Script** or **Edit scene**, press **Alt+F10** (**Option+F10** on macOS) to reach the toolbar. Use **Left** and **Right** to move between buttons, **Home** and **End** to jump to either end, and **Esc** to return to your selection. If a menu is open, close it first with **Esc**.

Choose **View → Customize tabs** to start with the active set. **New tab set** starts with only the open view. Select names under **Available views** to add or remove tabs. Drag a row under **Tab order**, use its arrows or focus one of its buttons and press **Alt+Up** or **Alt+Down**. Give the set a unique name of up to 48 characters and choose **Save and use**.

To change your own set, select it and reopen **Customize tabs**. Choose **Save as new** to keep the original, or use the trash button and confirm to remove the set. This leaves project content untouched. Tab sets and panel layouts stay in the local app or browser profile, separately for each named account. They apply across projects on that device. Clearing site data removes these settings. A second window can switch sets, so reopen the editor if another window has changed the saved list.

### Keeping a bookmark

Press **Ctrl+Alt+B** on a paragraph, scene or selected record. When a paragraph is active, **View → Bookmark scene** saves the whole scene. In **Go to**, highlight a search result and press **Ctrl+D** or choose the bookmark icon alongside it. This saves the destination without leaving your current view.

Leave **Custom label** empty to follow the current title. Add a note or create a folder for a particular review pass. In **Bookmarks**, select a folder to rename, move or remove it. Deleting a folder moves its bookmarks to **Unfiled** with their notes intact. Clear the search before changing the order.

A paragraph bookmark follows the paragraph's ID when it moves between scenes. **Missing targets** preserves the note if the record is deleted. Bringing back the same ID restores the link. If another window saves a newer collection, use **Reload bookmarks** and compare the saved text with your draft before saving again.

Bookmarks belong to the desktop workspace or signed-in editor. **Everyone using a shared workspace password can read and edit the same bookmarks and notes.** Use individual accounts to keep collections separate. Bookmarks stay in the workspace database and are excluded from project exports and script revisions. Changing bookmarks does not affect script undo.

### Writing with another scene or profile in view

In **The Last Signal**, select part of Eli's first radio call. Press **Ctrl+G**, type `Mara Vale` and press **Ctrl+Enter**. Her profile opens alongside the script and the words you selected stay selected. Choose the plus button in the reference strip, type `#5` and press **Enter** to add **The Reef**. Use **Swap views** to bring that scene into the main editor and keep your previous place alongside it.

- **Open alongside** is available from Go to results, the outline, the character list and bookmarks. Follow links in the reference to open related records. Opening the same record at the same revision selects its existing tab.
- **Live** follows the working draft. Edit scene headings, dialogue, action, synopsis, notes, choice wording and character notes directly. In **Full**, both panes share autosave and the same undo history. In **Paged script**, each scene has its own **Undo** and **Redo**. While you save changes to the main scene alone, the reference becomes read-only and its history buttons pause until the save is confirmed. Choose **Open in main view** for structural edits or the full set of fields.
- Select **Live** or the revision number to open a saved copy in a separate tab. Use the checkpoints filter for named saves. A **Read only** tab keeps the wording, speaker names, media and linked records from that revision. If a record is missing there, try another revision. **Open live draft** returns to the current record. Opening these tabs leaves the saved project unchanged.
- Choose **Stack vertically** or **Side by side** and drag the divider, or focus it and use the arrow keys. Narrow windows stack the panes automatically. The inspector returns when you hide the references. **View → Toggle split view** or `Ctrl+\` hides and reopens the tabs. They last until you leave the project. Bookmark destinations you want to open in another session.

A reference can show up to 256 related records and 64 linked files. Use the main editors for larger collections. On macOS, use Command in place of Ctrl.

## Finding and correcting a paragraph from Projects

Choose the book icon (**Read script**) beside an active project. The reader requests a page of up to 40 entries and the selected scene. You can follow a choice and use **Back** to return to the list you were reading.

- **Scenes** finds titles, headings, IDs and scene numbers. The heading filter covers the first 256 characters.
- **Script text** finds literal words and phrases in the original paragraphs of non-omitted scenes. Each matching paragraph appears once in script order. The paragraph number follows the ¶ symbol. Select a result to read it in context. Use **Next match** and **Previous match** to move between paragraphs. Both tabs support filtering by scene status.
- Choose the pencil next to a paragraph to change its wording. **Save changes** or **Ctrl+Enter** (**Command+Enter** on macOS) saves the correction as a script revision. **Back** returns to your search with updated results. **Back** and **Go forward** follow the same scene, paragraph or choice even if it moved to another results page. If it no longer matches, the reader stays near its previous position in the list. A changed line or preceding parenthetical can reopen approvals and flag a recording for pickup.
- If someone saves while you are editing, compare the current paragraph with your draft. Replacing newer wording requires confirmation. If the paragraph moved out of the scene or was removed, copy your draft before discarding it and loading the latest script. Closing the correction with unsaved text offers **Keep editing** and **Discard**.

For a regular project, use **Open scene in script** for structural edits, speaker changes and the full project tools. The reader does not download a whole project for a correction. The first search scans the script on the host and subsequent searches reuse unchanged groups of paragraphs. The first write after a restart can still require full validation on the host.

### Working with a paged script

Use **Paged script** for large manuscripts or scripts with many translation tracks. This format loads individual scenes as you work.

- **New project** opens the template chooser. Select **Paged script** above the preview and enter the opening text as usual. The default is the full editor.
- To keep working in the same project, choose **File → Switch to paged script**. The same action appears when an edit exceeds the full editor limits. Review the size and next revision, then confirm. The change applies to everyone. The editor opens the current scene and saves pending script changes in that revision. History, discussions, assignments, recordings and access stay with the project. Save any separate review or recording drafts first.
- Open **Version history** to search by author or note, name a checkpoint, or compare two revisions. **Changes** lists changed scenes and the project sections that differ. Expand a scene for its dialogue and translation changes, or choose **Script** to read a saved version by scene. Use **Line history** to recover wording without replacing the rest of the project.
- To recover an entire draft, select its revision and choose **Restore**. Plotema saves the restored content as a new paged revision. Later versions stay in the same timeline. An active reservation on a scene that would change can prevent restoration. If another writer saves first, reopen the latest version before restoring.
- Choose **Switch to full editor** in the reader to return to the full workbench. The dialog checks whether the current revision fits. If it exceeds a limit, close the dialog to continue working. If an older version exceeds the limit, **Version history** can still compare and read it by scene. The restore bar shows **Switch to paged script** when restoring that version will reopen the project in the reader. This adds one revision to the same project. The two formats still offer different planning and production tools.
- In **Projects**, choose **Duplicate** beside a saved project. Check the source revision and scene count, name the copy and choose **Full editor** or **Paged script**. The dialog checks size and count limits for each format before you commit. If another author saves in the meantime, **Load latest** keeps your chosen name and format. Check the new revision before selecting **Create copy**.
- A copy starts at revision 1 with its own project ID. It preserves scene and line IDs, project settings, character profiles, media references, choices and translations. History, discussions, scene assignments and sharing settings stay with the original. In a managed workspace you own the new copy. Share it separately.
- **Archive** moves the project to **Archived**. Choose **Unarchive** there to reopen it. Both operations preserve revision history. Use a workspace backup for an independent copy of the database and its media.

In **Projects** select a project labeled **Paged script** to start reading. Use the pencil to change a paragraph, follow a choice to another scene or find text anywhere in the source script. The first search may take several seconds. Opening an editor starts a background check on large scripts. You can type immediately. The first save may take longer if the check is still running, another writer has changed the workspace, or the script needs a full check at save time.

For an earlier version of a paragraph, choose the pencil and open **Line history** before editing. Select a revision to compare wording, inspect changes or review a translation. **Restore wording** writes the selected wording to a new revision, preserving the current scene and line IDs. Check affected translations and recording approvals after restoring.

- On desktop, use **Projects → Import → Import paged script** and select a Plotema JSONL file. This creates a new project with the IDs in the file. Importing an existing project ID is blocked.
- In the browser, choose **Projects → Import → Import paged script · .jsonl**, select a file and choose **Preview**. Check the title and counts, then choose **Create copy**. This always creates a paged project with a new project ID, even if the original already exists here. Scene, paragraph and choice IDs stay the same. In a managed workspace, the copy belongs to you.
- You can cancel the upload or close the preview without creating a project. The preview expires after 10 minutes of inactivity. If the connection drops during confirmation, use **Check again** to find that copy before starting another import. See [upload limits and permissions](hosting.md#large-script-transfer).
- To transfer a regular or paged project, open the reader and choose **Export · .jsonl**. Check the revision and choose **Export**. On desktop choose a new filename. On a self-hosted workspace, editors can download the file directly in the browser. Reviewers cannot use this command.
- To move a project into an empty workspace, select **Include media files**. Check the file count and size before exporting. This includes every file in the current revision’s asset library, even unused files. Multiple entries for the same file keep their names and IDs and share one copy of the bytes. Allow up to 6 MiB per file and 128 MiB of distinct files. Import the resulting `.plotema-media.jsonl` as a paged script.
- Leave this option off for the original JSONL format. The recipient then needs access to all referenced files in the destination workspace before importing.
- **Share editable files only with trusted recipients.** The file includes private notes, translated wording, production metadata, stable IDs, choice logic and media references. Use [a workspace backup](#workspace-backups) for the full workspace, including review threads and revision history.
- The browser collects one saved revision in batches. Cancel before the download starts to discard the unfinished file. If another writer saves during the transfer, check the latest revision and export again. For host-side transfers, see [the transfer command](../crates/core/README.md#paged-scripts).

#### Translate a scene or work through an entire script

1. Open a scene and choose **Translate scene** beside the scene navigation arrows. Select a language from the suggestions or enter a language tag such as `fr-CA` or `zh-Hant`. Suggestions include languages already used in this scene.
2. Write beside the original text. Each row shows the line ID, with speaker, listener and direction where available. Choice labels follow the scene paragraphs. Use the page arrows to continue through the scene. Edits stay in the form across pages.
3. Editing a translation sets it to **Draft**. Choose **In review** or **Final** on the row. Final text must retain arguments such as `{name}` and keep unnumbered format codes such as `%s` and `%d` in order. To revert one change, use its undo arrow.
4. **Save changes** submits all changed rows in this scene and language as one revision. Save or discard the changes before switching languages. If another writer changed the same scene, use **Copy changes** to keep your work, reopen the latest scene and compare the wording before reapplying edits.

If a line has a dubbing track for the selected language, **Dubbing** shows its recording status and whether audio is linked. **Pickup on save** means the proposed wording or status would flag that take for another recording. Check this in **Translation memory** before applying a suggestion. Cancel the suggestion or undo the row to keep the previous version. The original recording and other languages are unaffected.

In **Paged**, save or discard any pending translations, then open **Glossary** for the selected language. Search by source, preferred translation, alternative or usage note. Choose a term to edit or remove it, or use **Add term**. Each change applies across the project in that language. The 2,000-term limit covers all languages together. If you close an edited term, confirm whether to discard the changes. If another editor saves first, copy the draft shown under **Copy changes** before choosing **Load latest**.

Choose **Show matching entries** beside a term in the **Glossary** or **Translation memory** to find every paragraph and choice that uses it in the source. Save or discard pending edits first. The list skips omitted scenes and respects the term’s case setting and word boundaries. Use **Paragraph filters** to narrow the results by translation status, or type a search to check wording in either language. Switching the target language clears the term. If someone renames it, **Load latest** follows the new wording. If they remove it, choose **Clear filters** to return to the script.

To review inconsistent terminology, open **Paragraph filters** on the matching list and select **Only translations without an accepted term**. This shows translations that contain neither the preferred wording nor an accepted alternative for that entry. Clear the checkbox to see all occurrences again. You can then choose **Missing** to find untranslated entries.

Saving a correction removes the row from the issues list. If the wording is valid, you can add it to **Accepted alternatives** in the glossary. Saving, undoing or redoing that edit refreshes the same search. Removing the active term returns you to the scene.

Choose **Check all terms** in the glossary to review the entire target language, even when the glossary search shows just one entry. You can also select a target language in **Paragraph filters** and choose **Quality checks → Terminology issues**. Each affected paragraph or choice appears once. The arrow shows the first source term and its preferred translation. A **+** count indicates how many other terms need attention on that line. Blank or untranslated entries and omitted scenes are skipped.

To find formatting errors, choose **Quality checks → Placeholder mismatch** instead. The list shows the first problem in each translation. For example, **Missing placeholder · {name} × 2** means two occurrences are missing. **+1** means one other placeholder also needs attention. Numbered codes such as `%1$s` and `%2$d` may change places. Unnumbered codes such as `%s` and `%d` must stay in order. Select a result, choose **Translate scene**, correct the text and save. Choose **Off** to return to the other filters.

Choose **Quality checks → Inconsistent final translations** to review different final translations of the same text in the same context. For dialogue, Plotema checks who speaks, who listens, the direction, the preceding parenthetical and the speaker’s name extension. Choices must lead to the same scene. A search narrows your list while the comparison still covers all scenes in use.

Select a result and choose **Compare translations** to read the original and both translations in full. Plotema highlights differences and scrolls long passages to the first change. Choose **Translate scene** to edit the selected entry, or **Show other translation** to visit the other entry. **Back** restores your previous search. You can leave intentional differences in place.

Choose **Use as draft** in the comparison to copy the other translation into the selected entry. Review it in **Translate scene**. **Undo** restores your entry’s previous wording and status. **Save changes** records the draft and refreshes the list. The other entry keeps its original wording and approval.

Choose **Quality checks → Length and reading speed** and set at least one limit. You can limit the number of characters in dialogue and choices separately. **Characters per second** applies only to dialogue with a duration set in **Scene timing**. A line can show both warnings. Each shows the measured value followed by your limit. For example, **Reading speed exceeded · 9.17 / 8** means the translation needs more time or shorter wording to meet your target. These limits apply to the current view and still allow you to mark the text as final.

Open **Translate scene** from the filtered list to see the counts change as you type. **Translation memory** shows its own draft counts until you apply or cancel. The preview follows the selected language. It includes spaces and counts combined characters such as a letter with an accent as one. Older browsers without grapheme segmentation mark estimates with **≈**. Saving reruns the check on the stored text.

The list shows how many translations were checked, including those with no issues. If you see **Partial report**, only part of the selection was checked. Narrow the search by wording or translation status and check the remaining groups separately, even if the partial list was empty.

Open **Translation memory** beside a line or choice ID. The dialog checks the draft against the project glossary as you type. Place the cursor or select a phrase in the translation and choose **Insert preferred term** beside a match. This edits only the draft in the dialog. You can also keep a different term. Fix missing or extra placeholders and the order of unnumbered format codes before applying the wording here.

The list shows up to eight distinct final translations for the same source text and language. Matches with the same context appear first. Check each suggestion's scene, line ID and revision. Choose **Open a saved revision** to search an earlier version, including a version saved in Full. **Current draft** returns to the latest saved version. **Use as draft** copies a suggestion into the dialog. **Cancel** leaves your own edits intact. **Apply changes** puts the text in the scene as a draft. Use **Save changes** in the scene to record it.

If you lose editing access with **Translation memory** open, choose **Download draft**. The JSON file keeps your pending scene edits in `changes` and any different wording still in the dialog in `memory`, with its line ID. You can compare both drafts when you regain access.

For a project-wide pass, choose **Unfinished** under **Translation status**, then **Find across script**. This includes missing, draft and in-review strings. The reader searches the original and translated wording and highlights matches in either language. Select a result and choose **Translate scene** to open the page containing that string. The scene editor includes the surrounding lines for context. After saving, the reader refreshes the queue.

You can also enter the language under **Script text → Paragraph filters**. Choose **Choices** to review just the branch labels, or combine dialogue filters with a language to check recorded lines by speaker. The scene status above the results is independent of the translation status. Reviewers can search and read translated excerpts. Saving requires editing access.

#### Read one character's dialogue or review a recording queue

Open **Script text → Paragraph filters** (the sliders button beside the scene status). You can leave the search box empty. Choose a paragraph type, or narrow dialogue by **Speaker**, **Listener** and **Recording**. **Show results** lists up to 40 paragraphs per page in script order. Omitted scenes are excluded. The search field matches the source text within that selection. **Clear filters** keeps the search text and scene status.

- To read a conversation, choose the speaker and listener. Search the cast by name, alias or ID and press Enter for the first result. When two people share a name, check the ID. Enable **Include replies in the other direction** to see both sides. A listener must be assigned explicitly. Being present in the scene does not count as listening.
- From a saved character profile in a paged script, **Appearances → Read dialogue** opens that character's lines. Under **Relationships**, choose a second character and use **Read conversation** in **Shared scenes**. **Back** restores the earlier reading position.
- Choose **Recording → Pickup** to check lines that need another take. Select a result to read the surrounding scene. Choose the microphone button above the scene, verify the current wording and direction, and change **Recording** to **Recorded**. **Save changes** saves the status in a new revision. The completed line leaves the pickup list and the next matching line takes its place when available. Lines without an explicit recording status count as **Pending**.
- This changes the status only. Attach audio separately. If another editor changed the scene, load the latest revision and review the line before confirming it. Changing recorded dialogue flags it for a pickup again. Reviewers can filter by paragraph type and recording status, but cannot open the cast catalogue or change the status.

#### Prepare a recording session in a paged script

Open **Recording** in the script toolbar as an editor. The **Sessions** tab holds saved drafts and issued sessions. To start a new one, choose **Dialogue lines**.

1. Select a speaker and either the entire script or the current scene. Search the wording or filter the original lines by recording status. For translated dialogue, choose **Translation** and enter the target language. The list counts lines without a final translation separately and excludes them from the session.
2. Choose **Lines per session** and use the arrows under it to move between batches. The list on the right pages through the current batch. Clear any lines you want to leave out. Changing filters or batches resets these checkboxes. The number beside **Prepare recording** is the number of selected lines.
3. Choose **Prepare recording** to see the full text. Use **Open in script** to check the surrounding scene. Add directions, cues or performance variants and fill in the public title and role. A session can have up to 2,000 reads including variants. Choose a smaller batch if the selected source and context exceed 8 MiB.
4. Save a draft to resume later. Check **Preview sides** before issuing a fixed copy. Export printable sides or a recording CSV from the issued session. Keep private notes in the take log. Import returned WAVs, select takes and use **Audio delivery** to export them as a ZIP.
5. Reopen an issued session after a script change to check affected reads and prepare pickups. The copy already issued stays unchanged. If the revision changes while you prepare a session, reopen the latest script before issuing.

A paged session loads the chosen lines, their preceding paragraphs and any saved cues. The cue picker searches that selection. Choose **Audio delivery → Link to script** to attach selected takes in the session language. Only a source session can fit the cue durations to its audio. Use **More actions → Update dialogue status** to review and apply recording decisions. Each operation saves a single revision across the selected scenes. A reservation can block the whole operation. Translated sessions keep their own recording outcomes separate from the source. The microphone in the reader changes a single line.

In a paged script, **Undo** and **Redo** in the recording room follow the current issued session and its take log version. Link audio and update dialogue status separately to be able to undo either step in order. Closing the room returns to the reader or the checked rows in **Dialogue**. Both share the same history for this visit. A new script revision from someone else stops that history. Undoing a script change leaves the issued session and selected takes intact.

### Checking media against local files

Open **Check external files** from the paged toolbar or the **Assets** tab in the full editor. Select files or a folder. The comparison checks SHA-256 hashes on your device. The filenames, file contents and folder paths in your selection stay local. Opening an asset preview loads the stored project version.

On desktop and in browsers that support saving folder access, choose **Remember folder** to keep one folder for the project on this device. Choose **Check saved folder** to scan it and its subfolders, including after switching editors or restarting. Allow read access again if prompted. The folder is never checked automatically. If a drive is offline, reconnect it and retry. **Change folder** links a new location. **Forget folder** removes the local link and leaves the files intact. You can still select files or a folder for a single check at any time.

For a large recording folder, choose **Pause** to finish the current group of reads and hold the comparison. **Continue** resumes with the same files and keeps the checks already completed. **Cancel** or closing the dialog releases the selection and discards the unfinished report. Choose the files again or check the saved folder to start over.

- **Identical content** counts every asset with an exact match, including renamed files. The number beside a result shows how many selected files match its content.
- **Different name** shows the local filename for matching content. **Different content** means a file with the same name was present but no exact copy was found.
- **Not in selection** covers unmatched assets. **Unverified** indicates an unreadable candidate of the expected size. Check the folder and file access, then select again.

Search by name or hash, or filter by result. The check leaves the project and local files unchanged. Closing the window clears the selection.


#### Insert, move and edit scenes

Use **Script order** to insert or move a scene. Editors can do this in the desktop reader and in the browser.

- **Insert scene** starts after the selected scene. Enter a title and optionally a heading and a unique production number. Choose **Before** or **After**, or **Choose another scene** to search the directory. Check the two scenes in the preview. **Insert** saves a new draft scene and opens its first action paragraph for writing. Closing that editor leaves the new scene in the project.
- **Move scene** searches by scene title, heading, ID, production number or position. Choose a destination and confirm the order in the preview. The scene joins the destination's outline group. Existing production numbers, story entry point and choices stay unchanged.
- If another author saves before you confirm, choose **Load latest**. Your new title, heading and number stay in the form. Verify the destination again. Comment links and unfinished scene drafts follow the scene when it moves.

Choose **Edit scene** to write several paragraphs in one revision. You can edit both sides of an emphasized word before saving. Its bold, italic or underline styling stays with it. When you replace text across several styles or type where the remaining letters meet, the new text inherits the formatting shared across that selection or boundary. Enter splits a line or adds the next one. Shift+Enter keeps a line break in the same paragraph. Tab cycles paragraph types. Use Alt+Up or Alt+Down to move the current paragraph. Change the title, synopsis and notes in **Scene details**. Save with Ctrl+S or Command+S and keep writing. Removing saved paragraphs requires confirmation before saving. This removes their production data from the current revision.

While the deletion is still in the scene’s history, use **Undo** to bring the paragraph back. You can edit both ends of a restored line before saving and keep the emphasis in the middle. Plotema retrieves the original formatting and production data from the saved revision. Changing the wording can send a translation back for review and mark a recording for pickup.

Open **Storylines** in the script toolbar to plan a thread across scenes. On a narrow screen, the panel button opens the list of storylines. If a storyline already touches the current scene, the planner opens the first such storyline.

1. Choose **New storyline** and enter a title, synopsis, status and color. Select **Add beat** to write a single event, or **Paste outline** to add several at once. Paste one title per line or copy two columns from a spreadsheet for titles and descriptions. Fix any flagged row before adding the batch.
2. Use **Current scene** in the beat form to link the scene you are reading. **Link scene** lets you find a different scene by number, title or heading. Under **When this beat happens**, select a paragraph or choice to mark a precise moment. **Unlink scene** returns the beat to the unplaced list and clears that anchor.
3. Choose **Beat order** to follow the outline. Clear the beat filter to move a beat up or down, including across page boundaries. Edit **Position** to move farther. These changes leave the order of scenes and playback choices intact. While the planner stays open, **Undo** and **Redo** step through your saved storyline changes. If another writer has saved a newer revision, reopen the latest version before continuing. **Script order** shows placed beats in scene order followed by unplaced ideas. **Current scene** and **Unplaced** narrow the list.
4. Use **Linked scenes** to see each scene once, including direct links without beats. Select a scene on a beat to jump to the linked paragraph or decision. Choose **Back** in the reader to return to your previous position.
5. On the beat that resolves a thread, choose **Add setups** or **Edit setups** next to the pencil. Filter by beat title, description, ID or storyline. **Selected** shows the setups you picked across pages and storylines. Choose **All setups** or **Any setup**. A locked beat already depends on the payoff and would create a cycle.
6. Compare **Playable paths** with **Script order** in the preview. In *The Last Signal*, open **A debt between siblings → A parting gift**. Keep **The bus fare**, add **A warning in ink** from **The missing name**, choose **Any setup** and clear **Require payoff before the ending**. The coins now have a setup on both routes to the gift. Choose **Save**, or **Cancel** and discard the experiment. **Remove rule** keeps the beat and its placement.
7. Choose **Pacing** for the selected storyline. **Script order** skips omitted scenes. A saved test counts each verified visit, including returns. Select **Words** or **Duration** to resize the bars. Click the chart, step with the arrow keys or choose the longest gap to inspect its first visit. Open the scene or a beat to jump to its source. If a choice has changed, the warning and totals show how far the test still plays. Refresh the list and reselect the test after updating it.
8. Turn on **Beat coverage** to check all playable paths from the opening scene to an ending. A choice can show **Sometimes** even when every reader visits the scene. **No route** means no path reaches an ending. **Search incomplete** means that the search limit left a result unresolved. Open a beat’s location to inspect the paragraph or choice.

Each save checks the current project revision. If another writer saved first, export the draft before loading the new revision. Existing setups and payoffs stay attached to their beats. A beat required by a payoff stays protected, and only an empty storyline without references can be deleted.

Open **Characters** to edit the cast. The profile opens on the first speaker in the current scene when available. The list shows up to 40 people per page. The microphone marks an assigned voice actor and the image icon marks a portrait. On a narrow screen, choose **Toggle character list** to switch between the list and the profile.

- Search across all pages by name, alias, role, occupation, actor or ID. Combine words from different fields. For example, `lea pilot` finds a pilot voiced by Léa. Press **Enter** to open the first match on the displayed page.
- Open **All characters** to filter the list. **In this scene** includes speakers, listeners and listed cast members. **No actor assigned** and **No portrait** help you find unfinished profiles. The search also works within these filters.
- Use **New character** to add a role. Each profile can include custom fields, a biography, voice direction and attached images, recordings or documents. Both **Voice** and **Assets** show the same attachments. **Voice** counts audio references and lets you listen while editing delivery notes. If your browser cannot play an attached WAV, **Download original WAV** saves the original file, including its recording metadata. Select **Choose from library** to search by name or description. Use the star to set the portrait. Uploading an identical file reuses the existing project file. Save the profile before switching characters.

- **Appearances** lists scenes in script order. It includes speaking parts, listeners and characters listed in the scene cast. Select a scene to jump to the first relevant paragraph or to the scene itself for a nonspeaking appearance.
- In a dialogue paragraph, press **F2** or **Ctrl+2** (**Command+2** on macOS) to change the speaker. Search by name, alias or ID. Exact matches come first, including matches outside the current scene. Use the arrow keys and **Enter** to choose. The editor restores your text selection when you choose a speaker or press **Esc**. **Show more characters** loads the next 40 results. Characters with matching names show their IDs.
- While writing dialogue, press **F2**, type a name and choose **New character**. **Save and assign** adds the character to the project immediately. The speaker change belongs to your scene draft. Undo can revert that assignment while keeping the new profile. Save the scene to publish the line.
- If another author saves first, use **Export** to keep your profile edits and **Load latest** to return to the script. Compare the changes before reapplying them. The exported draft contains field values and file references. Use a workspace backup to preserve the files themselves.

Open **Characters → Relationships** on a saved profile and use **Connections** to find a second character. You can browse shared scenes before writing their first relationship. Speakers, listeners and characters listed in the cast all count. Select a scene to open it.

1. Choose **New relationship**. The arrow points from the character whose view you are describing to the other character. Use **Reverse direction** to change the viewpoint. If the two characters feel differently, save a second relationship in the opposite direction.
2. Choose **Add turning point** when that view changes. Select the scene name to search the script, or clear the scene to keep an idea unplaced. Each relationship can change once per scene.
3. The summary follows script order through the current scene, including scenes on alternate branches. Unplaced changes stay in the history. Choose **Shared scenes** to revisit the pair's appearances.

Saving a relationship or a turning point leaves other profile edits in your draft. Save the profile separately. If another writer saves first, use **Export** in the relationship dialog to keep the fields you changed before loading the latest version.

To follow a change across scenes in a paged script, open **Characters → Character arcs** on a saved profile. Choose **New character arc**, enter a name such as *Trust in the crew*, label the ends *Suspicion* and *Loyalty*, and set **Starting level** to −2. You can link the arc to a storyline. Choose **Create**.

1. Choose **Add turning point** and give the point a title. The current scene is selected when available. Choose its name or **Unplaced** to find a different scene, even one where the character has no lines. Use **Unlink scene** to keep an idea unplaced.
2. Write what motivates the decision, what the character does and what follows. Set **Level after the scene** to +3. Enable **Check the level on arrival** if this moment depends on the character still being at −2. Choose **Create**.
3. Select a point on the timeline to read its notes. Use the arrow keys to move between points, press **Enter** to edit and choose **Save**. Reopen the character’s **Character arcs** tab to review the change. Each arc allows one point per scene. Unplaced points and points in omitted scenes stay in the list and do not affect the graph.
4. The graph follows script order across alternate branches. To check a particular route, choose **Play** in the reader, follow the choices to the scene and choose **Story tests → Save as test → Check a turning point**. Select the point, name the test and choose **Save test**. A character who revisits a scene may arrive at a different level. The levels are writing notes and never unlock choices.

Saving an arc or a point leaves unfinished profile edits in the form. Save the profile separately. If a revision conflict prevents a save, use **Export** inside the editor to keep your changed fields before loading the latest script.

#### Preview the effect on story tests

When saved tests check this arc, open **Checkpoints** in the arc or turning point editor. The button displays **New failures** or **Fixed** when the proposed edit changes which checks pass. The same preview is available when confirming a deletion.

A new point on an earlier scene can change the level on arrival at a later one, even when the test never checks the earlier scene. **Changes** shows the affected visits. **All** includes unchanged checks and visits the current route can no longer reach. Search a long list by test name, scene, point or visit number. Each pair of numbers shows the level on arrival and the level after that visit.

- **Expected** comes from the saved test. Changing the planned arrival in the editor leaves that expectation intact.
- **Current** follows the arc when you opened the form. **Draft** applies the proposed change to that arc.
- The route follows the saved script revision shown in the preview. Save any changes to branching rules first. Use **Refresh tests** to include tests another writer has added. **Back** returns to your unfinished edit.
- A repaired checkpoint may belong to a test with other failures. Run the complete test after saving to check the choices, variables and all other expectations.

On desktop, choose **Keep local draft** when leaving an unfinished scene. Reopen it from [Recover drafts](#recovering-a-desktop-draft). The quick pencil dialog only saves a correction when you submit it.

In the browser's **Edit scene** window, a lost connection can interrupt the reply to a save. Plotema checks whether the server committed that particular edit. If the server is still unreachable, **Unconfirmed** appears. Keep the tab open. You can continue writing and export your draft as text. Choose **Check save** when the connection returns.

- If the save succeeded, Plotema updates the revision. Words you typed or undid since that save remain in your draft. Use **Save** to submit them.
- If the save never arrived, the server rejects that request if it arrives later. Check your draft, then choose **Save** to submit the current version.
- After a paragraph removal, Undo and Redo pause until the result is known. A confirmed removal starts a new undo history because the deleted paragraphs may have production data.

If another author saves a different scene first, you can still save yours. **Other scenes updated** confirms that your save includes those changes. Returning to the reader loads the latest scene list.

If another author changes the same scene, review the combined draft. Choose the wording for any paragraph both of you changed, then save again. Incompatible edits to the order or a deleted line require manual reconciliation. Export your draft as plain text before leaving the editor in that case.

Use the **Comments** tab next to **Scenes** and **Script text** to search across a paged script. Filter by open, high-priority or resolved threads. Searching also finds replies, names and the original quoted text. Select a result to go directly to the discussion. **Read script** returns to your search.

Choose **Comments** above a paged scene to discuss the scene, a paragraph or a choice. Select words in a paragraph and press **Ctrl+Alt+M** to quote them. Reviewers can read the script, comment and reply. Editors can also assign, prioritize, resolve and reattach threads. If the scene changes, refresh it and check your selection before sending.

At the end of a scene, choose **Add choice** or use the pencil beside an existing choice. Select **Destination scene** to find a scene by title, heading, ID, position or production number. The arrows change the order of the choices. Use **Save**, Ctrl+S or Command+S to store one choice. Select its text in the reader to follow the link. The reader lets you inspect every path regardless of the conditions.

- **Rules** sets flag requirements, conditions and effects. Choose **Add condition** or **Add effect**. If the project has no variables, this opens **New variable**. Otherwise, open the variable selector to choose an existing variable or **+ New variable**. For more than 32 variables you can type part of the name to find a match.
- Use a switch for a yes or no decision, an integer for a bounded counter or a list for named states. For example, set **Radio batteries** to 3 with a range of 0–6. Require at least 1 and add −1 when the character sends a signal.
- Use the pencil beside a draft variable to revise its definition. **Save** on the choice commits its rules and any new variables still used by those rules in a single revision. Cancelling the choice discards the draft definitions. A variable that has already been saved remains in the project when you delete its last rule.
- If another author used the same variable name in a different scene, rename your draft variable or select the saved one in the rule. Check its type and value before saving again. If the scene itself changed, export your draft before opening the latest revision.
- **Previous choices** lets you require that another choice was taken or skipped. Pick the scene first and then the choice. You can combine up to 32 checks. Use **Use once per playthrough** on the first tab to prevent a second use.
- Changing the text or destination sends approved translations back for review. Deleting a choice removes its translations and leaves the destination scene intact. **Used by** identifies dependencies that must be removed first. For a stage trigger, open **Objectives** and change the trigger before removing the choice. Check linked beats in **Storylines**.
- If someone else edits the same scene, use **Export** to keep a text file of your changes before loading the new version. Reapply them manually. The choice dialog warns before closing an unsaved edit. Desktop draft recovery covers the scene writer only in this format.

Open **Variables** in the reader toolbar to change a saved definition or inspect where a rule uses it. Follow the choice label to its scene. A rule that depends on a variable can prevent deletion, a change of type or a narrower range.

Use **Objectives** in the toolbar for the whole project. The target icon beside **Add choice** narrows the list to the current scene and preselects it when you add a stage.

1. Choose **New objective**. Link a character, location or storyline and choose whether the journal is private or visible to players.
2. Choose **Add stage**. Write a working title and the journal entry separately. Select a scene or choice as the trigger, set the outcome and choose any prerequisites from earlier stages.
3. Select **Test this stage**. Plotema saves pending edits and looks for a route from the project start with default values. The journal highlights the selected stage, even when the same step also triggers a later entry. Rewind to an earlier update to try another route. **Back to objectives** returns to the selected stage.
4. Use **Translate journal** to work on a language, then **Save**. **Export all objectives (CSV)** includes private authoring details. Check the file before sharing it.

To test the saved rules as an editor, select **Play** in the reader toolbar. Playback starts at the selected scene. Choose **Play from start** to use the project's entry scene. On a long page, **Choices** jumps to the decisions below the text.

- A locked option shows what prevented it, including missing earlier decisions, one-time use and the values that failed a condition. Available options list their conditions and effects.
- **Inspect path** shows the current variables, most recent changes, objective updates and visits in order. Select an earlier step to rewind or choose **Undo** to go back one decision. You can take a different route from there.
- **Initial values** and the flags encountered during this run let you test different starting conditions. Applying either restarts the run. **Restart** keeps these overrides. Close playback to discard them. The project stays unchanged.
- **Back** or Escape returns to the original page. **Open scene in script** takes you to the current scene in the reader. If the script changes during playback, **Load latest** ends the run and opens the current revision.

To check a path after future edits, choose **Story tests → Save as test** during playback. Name the route and describe the expected outcome in the notes. The test records the initial values, choices and observed behavior. It is shared with project editors and stored separately from the script.

- Expand **Recorded path** to check the starting values and the decisions leading to each visit. Choose **Check a turning point** to find a point by character, arc, scene or title on this route. If the path loops, choose one visit or all of them. Search before selecting a batch to narrow it to a particular character or scene. Each test can track up to 2,048 visits to turning points.
- With more than three checks, search in the selection by character, scene, point or visit (for example, `Visit 8`). **Differences only** shows visits where the planned and observed arrivals disagree. Saving includes hidden checks too. In the results, the same filter shows mismatches and missing or unreached points. Search by step (for example, `Step 08`) to return to one occurrence.
- When a planned arrival differs from the observed value, choose which one to keep for each visit. A planned arrival can make the test fail immediately. This lets you record a rewrite that is still needed. A check also records the value on departure. To add or revise a point, return to **Characters → Character arcs** in the paged script and play the route again. Setup and payoff rules for story beats belong to **Storylines**.
- Open **Story tests** again to replay the saved paths against the current revision. Use **Run all** to refresh the list after a teammate changes a test. Search by name, author or notes. Select **Failed** to focus on differences.
- Select **Play recorded path** to restore a passing route, including its starting values. For a changed route, **Replay to this step** opens the first difference. Use **Inspect path** to rewind from there. If the script blocks a choice, you can inspect the last playable scene.
- After an intentional change, **Accept new result** asks you to confirm new expectations for the team. The whole route must still be playable. **Export suite** downloads a JSON copy without the authors or notes.
- Use **Import test suite** to compare a teammate's saved expectations with your script. When a test includes a character turning point, its row shows the arrival and exit levels for that visit. The play icon returns to that occurrence, even on a loop.
- Coverage counts distinct scenes visited and choices taken. A route that starts halfway through the story can visit scenes that are unreachable from the opening. Include tests from **Play from start** to check the opening as well.

A new scene starts without choices. Use the scene writer for screenplay edits in this format. The limit is 1 GiB of compact JSON with up to 20,000 scenes and 400,000 paragraphs and choices combined. Each scene can use up to 4 MiB. The project header can use up to 32 MiB for the cast, storylines, asset references and other metadata. All scenes together, excluding paragraph and choice translations, must fit in 128 MiB.

## Writing across scenes

To revise a transition, open **Script view** beside the scene number or on the bar above the manuscript. You can also choose **View → Script view**, open **Settings** or press **Ctrl+Shift+P** and search for `Script view`.

- **One scene** is the default.
- **Top-level group** shows the outermost group containing the current scene, including nested groups. Ungrouped scenes open individually.
- **Continuous script** shows the whole project in script order. Adjacent scenes can belong to different branches. Choices still determine the route during playback.

Click a heading or paragraph to edit it in place. Scrolling alone keeps your editing position. Click the scene name beside the crosshair to return to your heading or paragraph. Use the outline or **Ctrl+G** to jump elsewhere.

In either multi-scene view, use the bar arrows or **Alt+Page Up** and **Alt+Page Down** to move between headings within the current scope. Press **Down** at the end of the last paragraph to reach the next heading. Press **Up** at the start of a heading to return to the previous scene’s end. In an empty scene, **Enter** on the heading creates the first action paragraph.

**Ctrl+Z** undoes project edits in reverse order across scenes. **Select passage** stays within one scene. Use **Move passage** to transfer paragraphs to another.

**Typewriter scrolling** and **Resume at my last edit** are off by default. Choose **Upper third** or **Middle** to keep the line you’re typing in that part of the window. You can still scroll away to read.

These preferences apply across projects on this device. Resume saves only scene and paragraph IDs and selection positions locally for each project and named account. People sharing a login and browser profile share that position. Resume follows a moved paragraph by ID. If you delete it, the selection is lost. Turning resume off clears the current project’s saved position. The open tab can still remember the scene.

## Writing along a playable path

To revise a conversation in the order someone will hear it, choose **Play** and take the decisions leading to it. Select **Edit path in script**. The manuscript opens on the latest visit, with earlier scenes above it. For example, in **The Last Signal**, take **Answer the call**, **Continue**, **Ask Eli about the light** and **Cut the power**. The path skips the logbook scenes and ends in **Black Water**.

You can also open a recorded path with the pencil and page icon in **Story tests**, or use **Script view → Write a path from here** to start with just the current scene and default values. Opening a test retains its original start and overrides. The editor checks whether the decisions still lead to the recorded scenes. Run the test itself to compare the full baseline, including variable changes and objective progress.

- Use the arrows above the script or **Alt+Page Up** and **Alt+Page Down** in a paragraph to move one visit at a time. The counter shows the visit in this path. Printed scene numbers still follow the script. Returning to a scene gives it another position in the path. **Edits apply to all visits** and to every other branch that uses this scene.
- Select the path name or a connector between scenes. Search by visit, scene or decision. Select a visit to see the choices available at that point. A lock marks a choice that cannot be taken with that history. Use the pencil to change its rules or **Add choice** to write a new branch.
- **Next scene** follows the current decision. **Follow** takes a different one and replaces the rest of the path. **End path here** trims later visits. **Restore original path** brings back the route you opened. None of these actions removes scenes or changes a saved test. The normal script undo history covers changes to the scenes and choices themselves.
- **Play to here** replays the decisions to that visit. Use **Back to script** to resume writing or **Edit path in script** to bring a new playthrough into the editor. To keep a route for another session, choose **Save as test** in the player.
- If a decision disappears, moves, becomes locked or leads somewhere different, playback stops before that decision. Later scenes remain available for editing. Choose **Last playable step** to inspect the break. Fix the rule, undo the edit or follow another choice. If the starting scene has changed, open a fresh path.

The path is temporary. **Leave path** restores your previous script view. Opening a scene outside the path, opening a scene collection or leaving the project also closes it.

### Planning a route through specific scenes and choices

In **Script view → Plan a path**, start from the story entry and choose **Add a stop**. You can search for either a scene or a decision. If the editor is already on a later scene, that scene is the first requested stop. At the story entry, the default plan looks for any ending.

1. In **The Last Signal**, start on **The Night Watch**. Add the choice **Show Ida the page** and then the scene **First Light**. The shortest route goes through the logbook, where Mara finds the evidence for the conversation. The preview shows each decision, its conditions and its effects. Select a check mark beside a stop to find its visit.
2. Select the exclusion icon beside **Check the logbook**. The preview reports the first unmet requirement. Choose **Check exclusions** to see whether allowing some excluded items would help. **Allow in this plan** removes just the listed exclusions. The suggestions come from one working route. Other solutions may need fewer exceptions.
3. Choose **Play** to rehearse the whole sequence, use the play icon on a visit to stop there, or choose **Edit path in script** to open the route at the destination. Use **Save as test** in the player to keep a recording of your decisions.

In **Paged script**, choose **Plan a path** on the script toolbar. The search starts from the story entry and looks for any ending until you change the requirements. Choose **Play** to rehearse, then **Back** to return to the plan. **Save as test** records the planned route including repeat visits. Changes made while rehearsing stay in the player. A saved test can contain up to 10,000 decisions. If another writer changes the script, choose **Load latest** to check your stops and exclusions against the new revision. Remove or replace a missing stop before using the plan.

To extend an existing path in the Full editor, select **Script path**, pick a visit and choose **Plan from this visit**. The earlier decisions and starting conditions are fixed. Only new decisions and arrivals count toward the requirements. Accepting a new route replaces any remaining visits in the temporary path. A saved test stays unchanged.

You can order up to 32 stops and exclude up to 32 scenes or decisions. A stop may recur. Two consecutive stops in the same scene require a return visit. Other scenes can occur between stops. **Continue to any ending** requires a scene with no outgoing choices. A scene where every choice is locked does not qualify.

The planner minimizes the number of decisions across the whole route, breaking ties in choice order. If only some stops can be reached, **Play partial path** previews the matched portion. When the [search limits](../crates/core/README.md#planning-a-playable-path) interrupt the search, the result is inconclusive.

### Checking continuity at a line

In **The Last Signal**, choose **Play → Check the logbook → Continue → Keep the lamp burning**. Open **Edit path in script** and place the cursor on the first paragraph of **First Light**. Mara finds two coins in her coat. This path skipped the conversation about the bus fare.

1. Choose **Knowledge at this line**. Select **Mara Vale** under **Whose knowledge**. **Known** and **Not known** filter facts by what she knows just before this paragraph. On dialogue, the speaker and listener shortcuts select those characters directly.
2. Select **Compare → Differences only**. Mara has heard about the fare in **Script order**. On the **Current path** she has not, so the knowledge check fails. The two columns show why. Checking what one person knows still takes into account everyone involved in an exchange.
3. Select the quotation from **A Familiar Voice** in the script order column to open it alongside the draft. The editor stays on visit four. Selecting a source on the current path instead takes you to the visit where that change happened.

For a tracked object, choose **World at this line** to compare its state and checks in the same way. A different last change counts as a difference even when the resulting states agree. A different visit number for the same change alone does not.

When a scene occurs more than once, use the arrows beside the visit number to inspect its other appearances. **Show in script** moves the editor to the selected visit. If an earlier decision breaks, the inspector explains where the path stops. You can still select **Script order** explicitly. Both columns read the same draft, so editing an event affects every visit to that paragraph.

In **Paged script**, open **Edit paragraph** and choose **Inspect knowledge** or **Inspect world**. Save any wording changes first. **Story tests** lists saved paths that include this scene. Select one to start at the first recorded visit, then use the arrows to compare returns to the same scene. A warning marks the last verified visit if the route has changed. Open the quoted source on the current path to find the paragraph responsible for the change. Inspect that scene again to continue from the source visit. Changes to a knowledge event or an object state appear in both readings. Close the inspector to undo the change in the main panel, then reopen it to check the result.

### Comparing two paths

In either editor, open **Story tests**, check two test cases and select **Compare paths**. In **Paged script**, open **Play from here** first. You can pick tests on different pages of the list. The first test you checked becomes A. In **The Last Signal**, record a path through **Answer the call → Continue → Ask Eli about the light**. For B, take **Check the logbook → Continue → Show Ida the page**. At **Footsteps Below**, one path has a radio call as evidence and the other has a logbook. The rows for those two choices explain why each is locked on the other path.

In the full editor, you can also compare a temporary change in the manuscript. Take a different choice with **Follow** or shorten a path with **End path here**. Open **Path** again and select the comparison icon beside **Scene visits**. A is the original route. B is your current route.

- **Shared scenes** matches scene IDs, including scenes that happen at different points in the two paths. The comparison opens at the closest shared scene after the first split, measured by combined steps, or at the last visits if the paths never meet again. Select **First split** to check the decision where the paths diverge.
- Select **A** or **B** in the sidebar to search that path by scene or decision and choose any visit. A loop can bring a character back with new information. The arrows above each scene move only that side. The back arrow in the header returns to the previous pair.
- The two columns show the state on arrival, before taking the decision under the heading. **Taken** marks the choice followed next. A dash means the choice belongs to the other scene. **Differences only** compares availability, reasons for a lock, selected choices, values, flags, journal entries and counts of previous choices. Clear it to check matching values with different origins. The number beside a journal entry gives its order in the journal.
- Select the link under a value to visit the last decision that changed it. Links in the journal go to the visit that recorded the entry. Under **Previous choices**, they point to the last use of that choice. Switch off **Differences only** and filter by a variable name to watch it across visits.
- Use the play icon above either column to replay to that visit. In **Paged script**, the pencil opens the scene in the reader. If someone changes either test while you compare, use **Run all** and choose the pair again. In the full editor, the pencil opens the path for writing. Opening the original for writing replaces the temporary alternative. To keep the alternative, play it to the end and save it as a new test first.

Both columns use the **current script** with each route's own initial values. If an earlier decision is no longer possible, use **Last playable step** to inspect it. Comparing paths leaves saved test results and project revisions untouched. To compare a test against its recorded expectations, run the test.

#### Comparing continuity at a shared scene

In **Compare paths**, choose **Continuity**. With the two paths above, inspect *Footsteps Below*. On the radio route Mara arrives at +4 and believes Eli. On the logbook route she arrives at −4 and suspects a trap. Both routes leave her at +2. Search for *caller remembers* to see who heard the detail about the bus fare.

1. Read the value beside **A** or **B** as the state on arrival. An arrow shows a change inside the selected visit. For a character arc, the numbers show the arrival and the level after the scene. For relationships, the arrow between the names shows whose view you are reading.
2. Select the earlier scene under a value to move that side of the comparison. **Go back** restores the pair. For a disclosure or object transfer, select the pencil beside its source to open the exact paragraph in the script. The pencil next to a warning opens the paragraph where the check failed.
3. Choose **Different origins** to find identical information learned from different lines. **Changes in this scene** includes turns and state changes even when both routes agree. **All** shows unchanged values too. Search and filters apply to both paths.
4. Use **Needs review** to see failed checks, including ones that fail on both routes. For example, a character might try to pass on something they never learned. A warning about a missing object shows its state at that point in the scene, even if the next line returns it.

Only declared [facts](#checking-what-a-character-knows), [object tracks](#tracking-an-object-through-a-story), [character arcs](#following-a-character-arc) and [relationships](#tracking-relationships-through-a-story) affect this reading. The comparison stops at the last verified arrival on each route. You can switch back to **Choices and values** at the same visits to check the decisions that led there.

## Revising a selection of scenes

Use **View → Scene collections** to read and edit scenes together in outline order. You can also start from **Script view**, a character sheet or a storyline. The last two fill in the character or storyline for you.

To check how a relationship changes, choose a **Character**, set **Also present** to the second character and select **Direct dialogue** under **Participation**. Each result contains at least one line addressed from one character to the other. The preview shows an excerpt and the total dialogue count for the selected scenes.

- **By criteria** combines all the conditions. A storyline includes its linked scenes and scenes reached through its beats. You can narrow the results by linked location or scene status. Omitted scenes are excluded by default.
- **Find in scenes** searches titles, headings, synopses, paragraph text and choice labels. A match can occur anywhere in the scene, including outside a dialogue between the selected characters.
- **By hand** starts with the matching scenes. Check or uncheck any scene, including omitted scenes. Use **Show selected only** to review your list. Your picks stay selected across result pages. Changing the criteria starts a new hand selection the next time you switch.
- **Save collection** saves the criteria or the scene IDs to the workspace. Collections start out personal. Choose **Share with project editors** to let others open and copy one. Only the creating account can change or delete it. People who share a login share its personal collections. Workspace backups include collections. Project exports omit them.

Choose a result's arrow to start there. **Open collection** starts on the current scene when possible, otherwise on the first result. You edit the original scenes, with their original numbers, undo history and links. **Alt+Page Up** and **Alt+Page Down** step through the selection. Gaps show the number of skipped scenes. **Show neighboring scenes** adds one editable scene on either side of each result for context.

The selection stays stable while you write, even if you remove a search term. Open the collection again from the bar to refresh the results. **Leave collection** restores your previous script view. Jumping directly to a scene outside the current selection and its visible neighbors also ends the collection. Playback still follows the project's choices.

## Completing names and scene headings

In **Script**, type the first few letters of a name, place or phrase. For example, type `Mar` in **The Last Signal**, press the down arrow to highlight **Mara Vale**, then press Enter or Tab to insert the name. You can also click or tap a result. Escape closes the list. Until you highlight an automatic suggestion, Enter and Tab keep their usual script actions.

- **Ctrl+Space** (⇧⌘Space on macOS) opens the list with the first match highlighted, even in an empty field. If your system uses that shortcut, choose **Writing suggestions → Show suggestions** from the book icon beside the scene number. **Settings → Writing suggestions** lets you choose all script elements, headings and transitions, or requests only. This preference stays on your device.
- In a scene heading, try `INT. LI` for locations or type a spaced dash and `NI` for **NIGHT**. Suggestions can also complete a previous heading without its trailing production number. Parentheticals and transitions draw on other directions of the same type.
- Names come from the cast, aliases, locations, world entries, production elements and source glossary. The current scene and the person addressed in a line affect the order. The list skips omitted scenes and the field you are editing. It does not collect dialogue, action paragraphs, notes, actor details, translations or file names.
- Inserting a name edits the words at the caret. To change the speaker, use **F2**. A location suggestion leaves the scene's location link alone. **Undo** reverses the insertion separately from your typing. Changing a recorded line flags it for a pickup and returns approved wording and translations to review.

To reuse your own phrase, select it and choose **Writing suggestions → Save selection to vocabulary**. Set an optional abbreviation, such as `mv` for **Mara Vale**. Typing the abbreviation gives that suggestion priority. You still choose when to insert it.

Open **Writing suggestions → Writing vocabulary** to search entries, add terms or hide an exact spelling in one category. **Apply and continue editing** stages an entry while you work on others. **Save** commits the set as one edit. Delete a saved abbreviation to return to a learned spelling or restore a hidden suggestion from **Hidden**. These changes leave the manuscript and character records intact.

Project editors share saved and hidden entries. They travel with editable project JSON and revision history. Review copies, performer sheets and runtime exports omit the dictionary. A project can keep up to 2,000 saved and hidden entries in total. Each takes one line of up to 512 UTF-8 bytes, with up to 48 bytes for an abbreviation.

## Emphasizing words

In **Script**, select words in an action, dialogue, parenthetical or transition. Use **Ctrl+B** for bold, **Ctrl+I** for italics or **Ctrl+U** for underline. Use Command on macOS. Combine styles or choose **Clear formatting** to remove all three from the selection. In a narrow window, open **Text formatting** in the script toolbar.

- To write in a style, toggle it at the caret and type. Toggle again to stop. After you move the caret, new letters inherit the styles on both sides.
- Formatting stays with the words when you split a paragraph or move a passage. Copying part of a formatted paragraph between script fields can also keep its emphasis when the clipboard allows Plotema data. Other applications receive plain text.
- **Line history** shows earlier emphasis. **Restore wording** restores the words and their formatting together. Check both versions before resolving a conflict on a styled line.
- A change in emphasis alone keeps translation approvals and recording status. Add a direction if you need a different delivery. Source-language performer sheets show emphasis on dialogue and cues. Translations, CSV files and runtime dialogue use plain text.

Preview the result with **Ctrl+P**. PDF, Fountain and FDX carry inline emphasis in script paragraphs. Title fields, scene headings and speaker names use their own layout. FDX exchange covers bold, italic and underline. Check other styles in the original file.

In Fountain, `*quiet*`, `**now**` and `_here_` mark italic, bold and underlined words on a single line. Spaces at the edges of a styled phrase lose their formatting. When an asterisk after a slash would open a `/*` comment, the exporter drops the conflicting pair of markers to preserve the words. Keep a project backup for exact formatting.

## Writing two voices at once

In **Script**, write two consecutive speeches for different characters. Put the caret in the first speech and choose **Pair with next speaker** from its paragraph menu or the two-column toolbar button. You can also use **Ctrl+Alt+D** or **⌘D** in the Mac desktop app. On a keyboard that reserves the shortcut, use the button.

The two speeches share a row. A character's cue appears above any opening parenthetical. You can type in either column, use **F2** on a dialogue line to change its speaker, and add notes to individual paragraphs. Narrow views stack the speeches under a common heading. Choose **Separate dialogue** from either side to return to single-column writing.

- If the first line is an action, the toolbar button opens short instructions. **Find next pair** jumps to a suitable first speaker in this scene.
- A page break can precede the pair. An action or page break between the speakers, an empty speech or a missing speaker can pause the layout. **Pairing paused** preserves the original link. Bring the two original speeches back together or choose **Remove pairing**. Copying both sides creates a new pair. Copying just one side leaves it independent.
- **Read**, the reviewer, page preview and PDF show the paired speeches. On paper, a long speech can carry over to another page even if the other speaker has finished. **Timing** keeps existing audio and cue offsets. Set the actual performance overlap there.
- In Fountain, put a caret at the end of the second character cue, e.g. `@Cora ^`. FDX uses a `DualDialogue` group. A plain text transcript lists the speakers in order. Keep a project copy to preserve suspended pairings and production data.

## Splitting a scene

Open the paragraph menu on the last line to keep in the current scene and choose **Split scene after this line**. In a paged script, choose **Edit scene** first, focus that paragraph and open its three-dot menu. Save any pending text when prompted. The preview shows the end of one scene and the beginning of the next. A direction stays with its dialogue and both columns of a dual dialogue stay together.

1. Name the new scene. For a numbered scene, check the suggested number. Existing numbers stay in place. If the original is omitted, the second scene also needs a number and stays omitted.
2. Compare the two durations. An approximation sign means at least one paragraph uses an estimate. A cue that overlapped the preceding line can start no earlier than the beginning of the new scene.
3. Choose which story beats and unlinked shots to move. Choose whether the new scene should also link to the original cast list and assets. Dialogue retains its speakers, translations and recording links regardless of these choices.
4. Review the outgoing choices and select **Create**. The original scene keeps its incoming links, synopsis and notes. A new link leads to the second scene, which takes over the outgoing choices. **Undo** reverses the split in one step.

Breakdown tags on text travel with the text. Scene tags stay with the original scene. Storyboard panels follow their linked lines. Within a shot, unlinked frames follow the preceding linked panel, or the first linked panel if they come before it. If a shot spans the cut, the new part keeps the camera settings and the original keeps the setup minutes.

The preview lists saved story tests whose expected routes visit the original scene. The split leaves saved expectations untouched. Run those tests again and [review the new links](#reconnecting-a-recorded-path-after-a-split) before updating any paths. Canceling the preview keeps saved typing and leaves the scene intact.

In a paged script the split saves both parts in one revision and opens the first paragraph of the new scene. Choose **Read script** to use **Undo** and **Redo** while that change is current. If a teammate saves during the preview, reopen the latest script and check the cut again.

## Editing a passage

In **Script**, place the caret on the first paragraph. Choose **Select passage** in the toolbar or the paragraph menu, then click the other end. The selection can run in either direction within one scene. Starting on a dialogue line or its preceding parenthetical selects the pair. Use the arrow keys to select just one of them.

| In the script | Result |
| --- | --- |
| Alt+Shift+↑ or ↓ | Start a selection from the caret through the adjacent paragraph |
| Shift+↑ or ↓ in a selection | Extend or shrink by one paragraph |
| Shift+Home or Shift+End | Extend to the first or last paragraph |
| Ctrl+A in a selection | Select all paragraphs of this scene |
| Alt+↑ or ↓ | Move the current paragraph or selected passage by one position |
| Ctrl+C in a selection | Copy as Fountain or open the export preview if the text requires attention |
| Delete or Backspace in a selection | Review removal before committing |
| Esc | Return to the script at the active end |

On macOS, use Option for Alt and Command for Ctrl. Ordinary text selection and copy still work while typing.

**Move passage** lets you search for a scene and choose the paragraph to insert before. **End of scene** also works in an empty scene. Check the surrounding lines in the preview. Moving preserves IDs, comments, alternates, recording links and translations. Breakdown tags and knowledge events follow their lines. Storyboard panels stay in the original scene and flag a missing line if it moves away. Issued recording plans retain their original wording and location.

**Duplicate passage** starts an independent draft after the selection or at a different destination. It copies text, speaker references, custom fields, translation wording and manual timing. New IDs have fresh approval and recording states. Assignments, audio links, comments, alternates and external references remain with the originals.

When a parenthetical changes which dialogue it directs, the preview identifies affected lines. Check any approvals that return to review or recordings marked for pickup. Deleting a passage unplaces its knowledge events and leaves missing references visible on breakdown tags and storyboard panels. Each completed edit is one revision and one undo step. An outdated preview cannot overwrite a newer revision.

**Copy or export passage** offers Fountain and a plain transcript. These files contain the selected writing and speaker cues without private notes, IDs or translations. Reuse Fountain with **Insert script** below. Check the warning if the reader cannot reconstruct the same writing and formatting. If browser clipboard access is unavailable, choose **Select text** and use the system copy command, or save the file. The passage export limit is 8 MiB. Insert script has separate limits.

## Keeping a library of saved passages

In **Script**, select the lines to keep and choose **Save passage**. Give the entry a short title and optionally explain what you want to try in a later draft.

- **Save a copy** keeps the writing in place. The library stores a reference to the saved revision. Saving the entry itself adds no script revision.
- **Remove the original paragraphs from the script** switches the action to **Cut and save**. Review the affected production links before confirming. The entry and the cut are saved together. Undo restores the script and leaves the entry available. **Ctrl+Shift+X** on a selected passage opens this preview directly.

Open **Insert → Saved passages** or press **Ctrl+Alt+X**. Use Command and Option on macOS. Search the full original wording, title, note, scene title or author. Filter by source scene, cuts or copies. Browse the original speaker cues beside the current draft. The panel can sit below the script on smaller screens. **More actions → Show source in script** follows surviving paragraph IDs and otherwise opens the original scene near the cut.

### Returning material to the script

**Insert copy** defaults to the position after the current paragraph. Choose any scene and insertion point. The new paragraphs have independent IDs, draft translations and fresh recording states. The preview identifies unavailable custom fields, discarded audio links and changes to surrounding dialogue. If a character has been removed, select a current character or explicitly leave the role unassigned.

**Restore in place** is available for cuts. All original IDs must be absent and the two edges of the original gap must still meet in the same scene. A cut at the very start or end must still meet that boundary. Restoring a whole scene's paragraphs requires the scene to be empty. If the check fails, insert an independent copy instead.

Restoring the original IDs can reconnect comments, storyboard panels, breakdown tags and alternates. A changed direction or recast role can send dialogue and translations back for review. Original audio must still match its saved identity and content. Changing the speaker drops the old voice link. Check unplaced knowledge events separately. Restoring a cut never moves events back from a new location.

### Visibility and retention

Named accounts start with private entries. **Share with project editors** lets other project editors read, export and insert the passage. Only its author can change the title, note, sharing or archive state. Reviewers cannot use this library. Anyone using the same desktop workspace or shared server login uses that identity's library. Original script revisions retain their usual visibility. Revoking sharing cannot retract copies already made.

The library stays in the workspace database and is excluded from portable project files and regular script exports. **Copy or export passage** explicitly exports the saved script text and cues. **Archive passage** removes an entry from the active list. Use the archive filter to return it to the library or permanently delete its library record. Deletion leaves original revisions and any inserted copies intact. Capacity is 500 entries and 64 MiB of indexed text and metadata per project, including archived entries.

## Inserting part of a script

1. In **The Last Signal**, place the caret in Eli’s first call. Choose **Insert → Insert script** or press **Ctrl+Alt+V** (⌘+Option+V on macOS). Ordinary paste still edits the current paragraph.
2. Paste the following exchange into **Source text** and press **Ctrl+Enter** to check it. You can also open a UTF-8 text, Fountain or Final Draft XML file up to 1 MiB. Check the detected format, especially for short extracts without scene headings.

   ```text
   Keeper: Can you hear the bell?
   Meridian: It stopped at dawn.
   The glass rattles.
   Visitor: I can hear it.
   ```

3. Check **Match speakers**. Keeper and Meridian are aliases for Mara and Eli. Select Visitor to name a new character or find an existing one by name, alias or ID. Resolve any ambiguous matches before inserting.
4. Select a paragraph in **Script preview** to correct its text, type or speaker. **Revert correction** restores that paragraph. Returning to the preview keeps your corrections until you check a different source.
5. Choose a position before or after the selected paragraph, at the end of the scene or in new scenes. Select **Insert** to save the text and new characters together. In the Full editor, **Ctrl+Z** undoes the entire insertion.

In a paged script, choose **Edit scene** and select a paragraph. Use **Add paragraph → Insert script** or the same keyboard shortcut. Save any pending changes when prompted. The editor opens the first inserted paragraph after saving. Choose **Read script** to undo or redo the insertion as one revision. If another writer saves during review, return to **Change source** to recover your text before reopening the current revision.

Multiple scenes go together after the current scene in the same outline group. They follow one another. Use **Story map** to connect them to the story. Existing choices, scene numbers and the project title page stay intact. If a number conflicts, correct the source or ignore incoming scene numbers. Omitted scenes still need their numbers.

Each insertion supports up to 10,000 paragraphs, 1,000 scenes and 500 distinct speaker cues. For a large extract, open the file directly. Use **Ctrl+G** to jump to a known line ID or **Ctrl+F** to search the entire project.

For an excerpt that includes `ELI (V.O.)`, select **Keep voice cues beside speaker names** before checking the source to preserve the cue on the dialogue. With this option off, **Insert script** puts the extension in a separate parenthetical. Changing this setting changes the paragraph positions, so recheck matches and corrections in the new preview.

### Choosing the next speaker

In a dialogue paragraph, press **F2** or **Ctrl+2**. Type a name, alias or ID, move with the arrow keys and press **Enter**. **Escape** returns to the original text selection. **New character** starts with the name you typed. The list puts recent speakers and the scene cast first.

Splitting a line keeps its speaker. By default, **Enter** at the end of a dialogue line starts a reply. Plotema suggests the listener if specified, then looks at earlier speakers and the cast. Use **F2** to change the suggestion.

### Choosing what Enter and Tab do

Open **View → Writing keys** or **Settings → Writing keys**. Select a preset, adjust individual rules for the four paragraph types and choose **Save**. The settings apply to all projects on this device. Changing a preset leaves the script and other writers' settings alone. Select **Plotema** to restore the original rules.

| Preset | Enter after dialogue | Tab after dialogue | Tab on an action |
| --- | --- | --- | --- |
| Plotema (default) | Suggest a speaker for the reply | Cycle the paragraph type | Cycle the paragraph type |
| Screenplay | Start an action | Insert a direction | Choose a speaker |
| Conversation | Choose a speaker | Insert a direction | Choose a speaker |

**Choose speaker** opens the cast search. Type a name or alias, then press **Enter**. Press **Escape** to return without creating a line. Choosing **New character** adds the character and dialogue together, so one undo removes both. Tab on a blank action uses that paragraph for the new speech. On a nonempty action, move to the end first.

For example, in **Screenplay**, place the caret between two sentences of a speech and press **Tab**. Type a direction such as `whispering`, then press **Enter** to resume the second sentence. The new speech keeps the same speaker, voice extension and text emphasis. At the start of a speech, Tab puts the direction before it. At the end, it also prepares a blank continuation.

Use **Same speaker** on dialogue to start another line in the same voice. On a parenthetical it advances to the following dialogue when the cue matches. **Move focus** leaves Tab available for keyboard navigation. Rules apply at the end of a paragraph unless you choose **Cycle types** or use Tab for **Insert direction**. Enter inside a paragraph still splits the text. Shift+Enter adds a line break. A selected writing suggestion takes priority.

Turn on **Show key hints below the script** to see the rules for the current paragraph type. Select the hints to edit them again. **Keyboard shortcuts** also lists custom rules by paragraph type.

### Editing a whole speech

Two lines can share one character cue. For example, write “Wait.”, insert a direction such as `a breath`, then continue with “Stay there.” The script shows the name once. Each line retains its own text, translations and recording history. A new speaker, a change in voice placement, an action or a manual page break starts a new cue.

Press **F2** in either spoken line or click the arrow beside a continuation. The picker starts on the current line each time. To give both lines to another character, choose **Whole speech**. The number on that button counts spoken paragraphs. The highlight includes the directions. Check the range and counts of recorded or approved lines before choosing a name. A line with several approved translations counts once.

You can also choose **New character** or change **Voice placement** for the speech. **Undo** reverses the change in one step, including a newly created character and any affected approvals or pickup flags. Voice placement in dual dialogue always applies to the selected column.

To move the speech with its directions, open the paragraph menu on any of its lines and choose **Select whole speech**. Use the passage tools to adjust the selection, move it to another scene or copy it.

### Placing a voice off screen

Once a line has a speaker, click the speaker's name or press **F2** in the dialogue paragraph. Use **Voice placement** to choose voice-over, off screen, off camera, telephone, radio, filtered sound or a voice that starts before the cut. Choose **No extension** to remove the indication.

```fountain
@Mara (O.S.)
(quietly)
Can you hear me?

@Mara
There you are.
```

Both cues reference the same character. The direction `(quietly)` remains a separate paragraph. A change of placement starts a new cue in the reader and on the printed page. Splitting a spoken line keeps its placement on both parts. In dual dialogue the change applies to the entire selected column. Converting a dialogue paragraph to another type clears its placement.

A change of placement sends approved wording and translations back to review and marks recorded dialogue for a pickup. **Undo** restores the previous state. Issued recording packets retain their original directions.

Full Fountain and FDX imports recognize common extensions, including combinations such as `(V.O.) (CONT'D)`. Unrecognized qualifiers such as `(YOUNG)` remain part of the name. Existing projects keep their cast entries until you edit them. Use a Plotema project backup for an exact copy of character identities and production data.

## Trying alternate lines

Select Eli's first radio call in **The Last Signal** and press **Ctrl+Shift+L** (⌘+Shift+L on macOS). Choose **New alternate**, try a shorter call and add a delivery note. **Preview in scene** puts the new words between the surrounding lines. **Compare wording** highlights what would change. Press **Ctrl+Enter** or **⌘+Enter** to save the proposal. The script still contains the original call.

In **Paged script**, open **Line alternates** in the reader toolbar to work across the whole project. From the scene writer the same command opens just that scene. In the project library, choose **Add a line**, then search for a scene to browse its paragraphs and choices, or use **Script text** to find a paragraph directly.

- Use **Add a line** to bring in another paragraph or choice. You can also open **Line alternates** from the script, live references or the dialogue table. In a translated view the proposal applies to the source language.
- Search by scene, speaker, wording or note. Star a preferred reading for yourself. A proposal follows its line when the line moves. For a deleted line, choose **Missing lines**, open **More actions** on its proposal and choose **Copy to another line**. Select the destination and check the wording and note before saving. The copy starts private and the original stays available. If the paragraph type changes, review the proposal and duplicate it for the new type before using it.
- **Share with project editors** makes the wording and its note visible to other editors. They can choose it or make their own copy. Only its author can edit or delete the original. **A shared password gives everyone the same identity and access to the same personal drafts.** Use individual accounts for private proposals.
- Select **Choose for review** on one reading per line. **Review changes** shows the old and new wording in script order, including choices. Check which approvals, translations and recorded lines will need attention. **Apply to script** saves up to 256 changes in one revision and keeps the previous wording in your personal alternates. Undo restores the previous script in one step.
- In the paged reader, **Undo** and **Redo** apply to the entire batch while it is still the latest change. Each action records a revision. The selected scenes can total up to 32 MiB before editing, including their translations. Split larger groups into smaller reviews.
- If another editor changes a selection, the entire update stops. **Refresh alternates** loads the latest versions and clears the selection when the collection changed. Review the readings again before applying. If the script revision itself changed, copy any unsaved text before reopening the project.

Alternates, notes and stars stay in the workspace database. Portable project files, playback and production exports use the script wording. To print alternatives, filter the lines and export a **Writer’s comparison sheet**. This separate HTML file can include private readings. Use **Shared with editors** to restrict it to shared proposals. Writer’s notes require a separate opt-in.

## Finding and replacing text across a project

Use **Search project** or **Ctrl+K** to find wording, a name or an ID. For example, search for `Meridian` in the sample to see the ship in dialogue, scene material and world records. The sidebar counts occurrences by area. Narrow the results to the current scene or one of its outline groups. Add paragraph types, a speaker or a translation language as needed.

- Press **Up** or **Down** in the search box to move between occurrences, including across pages. **Enter** opens the current result. For script paragraphs the matching text is selected. A translated line opens the localization editor. A relationship change or storyline beat opens its editor.
- Use the case, whole word and regular expression buttons separately or together. Spaces count. Regular expressions use Rust syntax. A pattern must consume text and cannot use lookaround or backreferences.
- Opening a result or preparing an edit keeps the search and matching options in the current workspace's recent list. **Clear recent searches** removes the list. Search history stays out of project files.

**Ctrl+H** (⇧⌘F on macOS) opens **Find and replace** with script text selected. Choose another area or **All** to change the scope. Read-only matches such as IDs are hidden. The replacement is literal, including dollar signs. An empty replacement removes the matches.

1. Uncheck any occurrences to keep. The checkbox above the results covers every page. To start from an empty selection, clear it and tick the occurrences to change. Changing the query or filters resets the selection.
2. Select **Replace all** or **Replace selection** to inspect the proposed wording. Click a single result to preview just that occurrence. The summary distinguishes changed fields from individual matches and reports new recording pickups and approvals that would need review.
3. **Back** returns to the selection. **Confirm** applies the reviewed edits as one undo step. If another editor has saved a newer revision, resolve that difference before retrying. Narrow a search that reaches the 100,000 occurrence limit before replacing all results.

## Planning on scene cards

Open **Scene cards** for a wall of scenes in script order. Select a card to edit its synopsis, follow its choices and incoming links or attach a reference image. Use **Scene details** to change the title, heading or status. **Open in script** takes you to the same scene. These edits are part of the current script.

- Use the content menu to compare **Synopses**, **Opening lines** or **Story beats**. The first image attached to the scene is the reference image. The colored edge follows the first linked storyline. The other dots show additional storylines. A flag marks the playback entry scene.
- The strip above the cards shows top-level groups. Select a group to focus on it. The green line shows the share of scenes marked final. **Filter cards** also includes nested groups, speakers, listeners, silent cast members, storylines, status and location. The total duration adds up the matching scenes except omitted ones. Alternate routes can put more time on the wall than a single playthrough.
- Choose **Add a scene**. If the project has unplaced story beats, choose one to start with its title and description. Confirm the wording and choose an insertion point. The beat becomes linked to the new scene. Creating a scene here leaves playable choices untouched.
- Use checkboxes to select cards across pages. Shift-click extends a range in the filtered order. **Show selection only** reveals hidden selections. **Edit selected scenes** can set a status or add the same storyline to the whole selection. Clear the selection when you finish.
- With a card focused, use arrows, Home, End and Page Up or Page Down to navigate. Space toggles a checkmark. Alt and an arrow propose moving the current card or selected bundle relative to a neighbor.

### Trying and saving a different order

1. Drag a card onto the left or right side of another card. The contents of a selection move together in their original relative order. Alternatively, choose **Move selection** to specify a position before or after a scene, or at the start or end of any group. Empty groups can receive cards.
2. **Try another order** starts a proposal without a move. Try more moves, undo or redo them within the proposal, or export the result. The script stays unchanged until you apply the proposal.
3. Choose **Save order** to keep an alternative. **Share with project editors** lets collaborators open it and save their own copies. Only its owner can update or delete an order. People using a shared password share an identity. Orders stay in the workspace database and are separate from portable project files.
4. **Saved orders** reopens an arrangement with the current wording. Adding or removing scenes or changing the group hierarchy can make an older arrangement incompatible. You can still delete your own incompatible orders.
5. **Review order** compares positions and groups. **Apply to script** commits the complete arrangement as one revision. Ctrl+Z reverses the change. Playback entry, choice destinations, line identities and production numbers remain attached to their original scenes. Recheck pagination and recording sheets after a move.

### Sharing the outline

**Export scene cards** works from the current script and from a proposed order. Choose all, matching or selected scenes. Omitted scenes are excluded by default. Choose whether to include scene headings, cast and beat titles. Internal notes, dialogue text and choice rules stay out of these files. Read through the synopses and other included fields before distributing a copy.

- **Treatment** creates a continuous HTML outline for reading or printing.
- **Printable cards** produces an HTML sheet of cut-apart cards. Long synopses can increase the height of a card. Open the file in a browser to print it or save a PDF.
- **Scene breakdown** produces a CSV in the selected order, with word counts, dialogue line counts and durations in milliseconds.

## Finding your next scene

Open **Writing inbox** from **Projects** or **Tools**. It lists unfinished scenes with a writer, deadline, high priority or brief across the active projects you can edit. A named account starts on **Assigned to me**, which matches your `@username`. On desktop or in a shared workspace without named accounts, the inbox starts on **All writers**. Choose **Unassigned** to find scenes that still need a writer.

Use **Project** to narrow the list. Search by project title, scene title, scene ID, script position such as `#12`, writer, deadline or a word in the brief. The counts reflect the writer, project and search text across all pages. **Next 7 days** starts tomorrow in your local calendar. **High priority** can overlap any of the date filters. Sort by deadline, priority or project. Project order follows the script within each project.

Select a row to read the brief, word count and dialogue line count. With focus in the list, use the arrow keys, Home or End to move between rows. In a narrow window, press Enter to see the detail and **Back** to return. Choose **Open in script** to start writing at the scene heading.

While visible, the inbox checks for updates every 30 seconds and when the window regains focus. Use **Refresh** to check immediately. Opening a scene checks access and both the project and assignment versions again. If the brief changed, read the new details before opening it. Switching projects or loading a newer revision starts a new undo history.

### Reviewing scenes across projects

In **Writing inbox**, switch to **Reviews** to find submitted scenes across the projects you can edit. A scene needs no writing assignment to appear here. **Needs attention** includes pending reviews, requested changes and outdated submissions or approvals. **Approved** shows current approvals only. A manual change to **Final** does not count as approval.

With a named account, **Involving me** includes scenes whose latest submission is yours, scenes addressed to your `@username` for review and scenes currently assigned to you as a writer. Choose **My submissions**, **Me as reviewer** or **Assigned to me** to focus on one role. When another writer resubmits a scene, the latest submission determines who submitted it. On desktop and in shared workspaces without named accounts, the list starts on **Everyone**. Select a reviewer label in **People** or choose **No reviewer** to find work without a review recipient.

Search titles, project and scene IDs, script positions, people or the latest note. Sort by the time of the latest submission or decision, or group scenes in script order by project. Select an entry to read the note with its author, time and revision. An outdated review may refer to an earlier version of the writing.

- **Open review** opens the selected scene in **Scene reviews**. Use **Back to inbox** in the header to return to the same filters and page. A scene that no longer matches may have left the list.
- **Open in script** moves directly to the scene heading for a rewrite.

Both actions check project access, script revision, review version and writing assignment again before opening the scene. If another editor made a change, read the refreshed details before opening it again.

## Reserving a scene while writing

In a hosted workspace with named accounts, open **Scene details → Reserve scene**. For a paged script, enter **Edit scene** first. Review who can see the reservation and select **Reserve for 30 min**. You can restart the 30-minute timer or release the scene from the same control. Closing the tab leaves the reservation in effect until its displayed expiry. Opening a scene never starts or extends a reservation.

While you hold a reservation, only your account can save changes to that scene. Colleagues can still read, comment, schedule work or edit different scenes. A save affecting several scenes waits in full if it would overwrite a reserved scene. Keep the draft open and try again after release. An assignment by itself does not reserve a scene.

Project owners and workspace administrators can release another writer's reservation after confirmation. **Scene reservation** shows recent activity, including who released a scene. Removing an editor's access also ends their reservations. A restored backup retains the history without reactivating the holds.

## Assigning scenes to writers

For a paged script, open **Scene assignments** in the reader. Search by scene title, position (for example, `#120`), writer, deadline or brief. Choose **Select this page** for up to 40 scenes. Selections stay checked across pages and searches. Review the number outside the current page before choosing **Edit assignments**. If another editor changed a selected brief, check the highlighted scenes at the top of the preview before saving again.

Use the arrow on a row to jump to that scene. While editing a scene, use **Assign scene** or the pencil in the inspector to update a brief without saving your dialogue. **Writing inbox** opens the assigned scene directly.

In the full editor, open **Tools → Scene assignments**. To work from the wall, select cards in **Scene cards** and use the clipboard icon. Without a selection the icon opens the current scene. Omitted scenes stay off the schedule.

Both editors support the same schedule filters, calendar, deadline planner and CSV export.

1. Choose a chapter, nested group or storyline under **Part of script**. A storyline includes its beat scenes and directly linked scenes. Each scene counts once. Choose **Overdue**, **Due today** or another filter. Search within those results by scene title, writer, brief, date, scene ID or script position such as `#12`. Use **Open scenes by writer** to see the workload for those results across dates, then choose a writer to narrow the list.
2. Select a row to edit it, or tick several rows and choose **Edit assignments**. The checkbox above the rows selects all matches in the full editor or the current page in a paged script. To include every matching page in a paged script, choose **Select all matches** beside the page controls. Selections survive changes to the scope and filters, so check the number outside the current view before editing. Each preview shows what will change. For example, move three deadlines together and keep the existing writer and brief on each scene.
3. Enter a name or `@username`, a calendar deadline, a priority and a short brief. With a named account, **Assign to me** fills in your handle. **Assigned to me** uses that handle. Names are labels and never grant access or send invitations.
4. Choose **Save changes**. Use **Refresh** to see new assignments from other editors. Two editors can update different scenes independently. If a selected assignment has changed, the entire batch waits for review and your proposed edits remain visible. If the script itself has advanced, load the new revision before scheduling it.
5. **Write these scenes** opens the selection, or all matching rows when nothing is checked. Two or more scenes open as a temporary collection in script order. Use **Alt+PageDown** and **Alt+PageUp** to move through it. The arrow on a row opens that one scene directly.

**All scenes** includes final scenes. The other filters and the writer totals show unfinished scenes only. Marking a scene final in the script removes it from overdue work. Dates use the local calendar. Words measure existing paragraphs, including action. Dialogue lines count nonempty dialogue paragraphs. An empty scene can still be assigned.

**Export schedule as CSV** includes the selected rows or current results with their IDs, positions, writers, deadlines, priorities, status and counts. It omits briefs, editor names and the script text. Share this file only with people who should see the schedule.

Assignments stay in the workspace database and its backups. They follow scene IDs through reordering and return when an omitted scene is restored. Saving an assignment creates no script revision. Script undo, portable project files and screenplay exports leave the schedule separate.

### Schedule a day or a month

Choose **Calendar** in **Scene assignments**. The calendar opens on the month of the next deadline or, if all deadlines are past, the most recent one. With no dated results it opens **No deadline**. The number below each date counts matching scenes. Amber marks days with overdue work. The sidebar counts the full scope, including dates outside that month.

- Select a day to see the scenes due then. Choose **Entire month** to return to the full month. The arrows above the grid move between months. The arrows beside **Today** skip directly between dates with matching scenes.
- **No deadline** lists undated scenes across all months. You can keep a selection while switching dates, filters and views. Check the footer for selected scenes outside the current results.
- To move a selection to a particular day, select that date and choose **Set deadline**. This works on weekends too. To remove dates, choose **No deadline** and then **Clear deadline**. Review the changes and save.
- With no selection, **Write these scenes** and the schedule CSV use just the displayed day, month or undated list, including all pages.

### Spread work across writing days

Select scenes and choose **Plan deadlines** in the calendar. With no selection, the plan uses all unfinished scenes in the current results. Final scenes are excluded. Set a start date, choose writing days and set the maximum number of scenes due per writer per day. These settings apply to this plan only.

Each writer gets a separate queue in script order. All unassigned scenes share one queue. Other unfinished scenes due in the same project use up slots, even when hidden by a filter. For example, with a limit of one scene per weekday, if a writer already has a Friday deadline, their next two scenes can fall on Monday and Tuesday. Another writer can still take Friday. The limit counts deliveries and makes no estimate of hours.

Read the preview in delivery order. **Save changes** applies just the changed dates and preserves writers, priorities and briefs. If another editor changes a selected assignment or takes a slot that would change the proposed dates, nothing is saved. Choose **Refresh** and review the recalculated dates. A newer script revision requires reopening it first.

### Read a brief while writing

Open the **Scene** tab in the right inspector. **Assign scene** opens a new assignment. An existing assignment shows the writer, any deadline, a flag for high priority and the writing brief. Expand a long brief with the chevron. The pencil opens that scene in **Scene assignments**. Omitted scenes have no assignment controls.

The inspector checks the current scene when you navigate or return to the window and about every ten seconds while visible. It does not turn on activity sharing. Changes to a brief leave the manuscript and your text selection alone. If the script has advanced elsewhere, load its latest revision to see the corresponding assignment. Changing a writer or deadline does not remove scenes from an open writing queue.

### Recover a previous brief

For example, a producer has moved the deadline and a co-writer prefers the earlier instructions. To bring back just the instructions, open the assignment for one scene.

1. Choose **Assignment history** next to the scene preview. Select a version to compare with the values in the form, including any unsaved edits. Use **Older** and **Newer** to move through longer histories.
2. Check **Writing brief** and choose **Use selected fields**. Only fields that differ are selectable. Choosing another version clears the checkboxes.
3. Check the preview. The current deadline and other unselected fields stay in the form. Choose **Save changes** to record a new assignment version. If a colleague updated this scene in the meantime, review the new values first.

Clearing an assignment keeps its history. Choose **Assignment cleared** in the inspector to revisit it. A previous assignment needs at least one real edit before history is available. Workspaces created before history tracking retain the latest known values but may lack older versions, timestamps and script revision numbers. Earlier briefs are visible to project editors and included in workspace backups. They stay out of the schedule CSV and portable script.

## Submitting a scene for editorial review

In the full editor, open **Tools → Scene reviews** or use the checkmark clipboard beside the assignment in the scene inspector. In a paged script, choose **Scene reviews** beside the writing schedule. The **Reviews** tab of the writing inbox also opens a submission directly in either format. This list covers one project's active scenes. Search by title, heading, scene ID, number such as `#12`, reviewer or author. The status filter counts matching scenes across all pages. An editor can still read a selected scene that falls outside the filter. Clear the filter or select a matching scene to act on it.

1. Read the current scene. Enter a reviewer name or `@username` and a note if needed. Choose **Submit for review**. The scene status becomes **In review**. The submission records the saved revision, date and author.
2. A named editor can select **For my review** to find pending submissions addressed to their handle. Choose **Refresh** to check for new decisions. If the script has changed, choose **Load latest**. In the full editor this replaces the entire open project and clears local undo history. In a paged script it refreshes the queue and the selected scene. The review note stays in the form.
3. For a rewrite, describe the changes in **Review note** and choose **Request changes**. The scene returns to **Draft**. The writer can open it in the script, make the edits and submit it again.
4. In **Review history**, choose **Compare** on an earlier entry. The earlier submission or decision appears beside the current script. **Changes only** shows added, removed, moved and edited passages. Use the history arrows for older entries. Choose the active comparison again to return to the current text.
5. Choose **Approve as final** and confirm. The scene becomes **Final**. Dialogue lines without their own status inherit the scene status. This removes the scene from the writing inbox. Separate line statuses, recordings and translation approvals remain independent.

The review covers the scene title, heading, synopsis, source paragraphs, emphasis, paired dialogue, speaker identities and names, choices and their rules, and destination identities and titles. Changing this material or the expected scene status can make a submission or approval outdated. A pending version must still match the current scene before an editor can approve it or request changes. Returned scenes keep the request visible while the author revises. Production notes, assignment edits, recordings, translations and unrelated scene edits do not require another editorial pass.

Reviewers are labels for routing work. They do not grant access, restrict decisions to a particular account or send notifications. Anyone with permission to edit the project can make a decision, including a solo author. Users with the **Reviewer** role can still use **Comments** and suggestions. Manually setting **Final** creates no editorial decision.

Review history stays with the workspace and its database backups. It is separate from portable script files. Undoing a status change leaves the decision in history. Restoring matching writing and status can make that decision current again.

## Planning writing targets

Open **Tools → Writing targets** or select the approximate word count in the footer. The footer estimates the current scene as you type. Opening the report saves pending edits and counts the saved revision using Unicode word boundaries. These totals can differ from the live estimate, especially in scripts without spaces between words.

For example, to keep a recording session under a word limit, choose **Spoken words**, select **New target**, enter a name and a maximum, then save. After rewriting a line, reopen the report. The marker on each bar shows the earlier count. Choose **Changes only** and **Largest increases** to find dialogue that grew. Select a scene to open it in the script.

- **Part of script** can cover the entire draft, an outline group, a storyline or a single scene. The report skips omitted scenes. Each scene counts once, including mutually exclusive branches. A storyline includes whole scenes linked directly or through beats. A missing scope must be reassigned before editing the target.
- **Words** and **Text characters** count script paragraphs, including action. Characters include spaces and count a combined character as one. **Dialogue lines** counts nonempty dialogue paragraphs. **Spoken words** measures those paragraphs, while **Choice words** measures the labels on outgoing choices separately.
- Set a minimum, a maximum or both. Equal limits set an exact length. A deadline is optional. Select the days you write to see the amount to add or cut per remaining writing day, rounded up. Today and the deadline count when selected. The calendar uses your local date.
- **Compare** lets you choose an earlier revision. A new target remembers that revision or starts from the current save. Changes include work by all contributors and scenes entering or leaving the selected scope. **Export matching scenes as CSV** includes all matching pages, with scene IDs, titles, counts and any comparison. It excludes paragraph text and personal schedules.

Targets are personal to the workspace login by default. People using one desktop workspace or a shared password share that identity. **Share with project editors** lets collaborators open and copy a target. Only its author can change or delete it. Workspace backups include targets. They stay outside script history and portable project files.

## Building scenes from an outline

In **Storylines**, choose a storyline on the scene board or in **Beat order**, then select **Build scenes**. For example, a crossing and a broken promise can share a scene even if they belong to different storylines.

1. **Unplaced** lists beats without a scene. Choose another storyline or **All storylines**, search by title, description or ID, and add beats in the order you want. **Add all matches** includes the other pages. Each existing beat can appear only once.
2. **Paste outline** adds new beats to the selected storyline. Paste one title per line or copy two columns from a spreadsheet, with titles first and synopses second. Choose **Add**. Blank lines are ignored. A missing title or extra column stops the entire paste and identifies the row to fix. Use single-line cells.
3. Move scenes up or down in **Sequence**. Choose **Join previous scene** to combine the selected scene with its predecessor. The first beat supplies the scene title and heading. Edit each contribution to the synopsis separately. Use the split icon next to a beat to restore it as a separate scene immediately below. The original beats keep their wording, order and setup links.
4. Pick a scene and insert before or after it in the same outline group. **Keep choices unchanged** leaves the playable story and its opening scene intact. For a playable sequence, insert after a scene and choose one of the following options.

| Playback option | Effect |
| --- | --- |
| Extend this ending | The ending continues through the sequence. The last new scene becomes an ending. |
| Insert on a choice | Only the selected choice enters the sequence. The last scene continues to its previous destination. Conditions and effects stay on the original choice. |

**Review sequence** shows the scene order, combined synopses and route. For a connected sequence, choose **Compare tests** to inspect saved paths against both drafts. A changed choice can send approved translations back for review. If someone changes the tests during review, check the new results before saving.

**Create scenes** saves the sequence in one revision and opens its first scene. Each scene starts with a blank action paragraph. New beat descriptions and synopses stay out of the script body. Use the dialog's undo and redo buttons while arranging cards. After saving, one workspace **Undo** restores the previous script, beat assignments and choices. The saved tests keep their original expectations. Use [Reconnect paths](#testing-a-story-after-a-rewrite) to review any changed steps.

## Comparing storylines and moving scene links

Open **Storylines → Compare** and choose a storyline on each side. For example, to find scenes where the investigation overlaps a character’s return, set those as A and B and choose **Both**. **A only** and **B only** show where the threads diverge. **Neither** can include scenes belonging to other storylines. With one storyline, choose **Linked** or **Unlinked**.

- By default the list follows script order and counts each scene once across all branches. **Include omitted scenes** brings back omitted scenes. To inspect repeated visits, [choose a path](#comparing-storylines-along-a-path).
- Search by scene title, number, section, synopsis, cast, location or the title of any beat in the selected storylines. The counts reflect the search. **Export matching scenes as CSV** includes every matching page, regardless of the checkboxes. Each storyline has separate columns for its direct link, beat titles and beat IDs.
- A chain marks a direct link. A named beat also places a scene in that storyline. Open a beat to edit it, or use the menu beside the first beat to reach others in the same scene. The pencil at the end of a row edits direct assignments across all storylines.

To move a group of direct links from A to B, select scenes and choose **Edit links**. Pick **Remove direct link** for A and **Add direct link** for B. The preview shows which scenes will change and which will stay linked through a beat. **Apply changes** saves the batch together. One **Undo** restores it. Beat order, line and choice anchors, and other storylines stay intact.

Hold Shift when checking a second scene to select a range. **Select all matches** includes every page. Changing the pair, the filter or the search clears the selection.

### Comparing storylines along a path

A scene can offer two choices, each with its own beat. **Script order** shows both beats in the same scene. To see which one the reader encountered, open the **Script order** menu in **Compare** and choose the current script path or a [saved story test](#testing-a-story-after-a-rewrite). **Pacing**, **Compare** and [**Character arcs**](#comparing-character-arcs-alongside-story-beats) keep that path as you switch between them. **Refresh tests** updates the menu. Select a replacement test again to follow its new choices.

Each row now represents a visit, including returns and visits to omitted scenes. For instance, if the reader takes A on the first visit and B on the second, the scene appears once under **A only** and once under **B only**. Neither visit appears under **Both** unless another beat or a direct link also connects the scene to the other storyline.

- Click the scene title to write at that exact step. Click the choice to focus the corresponding decision in the script. The destination underneath it identifies the next scene.
- Search for the choice text or a beat. **Export matching visits as CSV** retains step numbers, visit numbers, the chosen exits and their destinations even when the filter hides surrounding steps.
- Check one visit to select the whole scene. **Edit links** counts each scene once. The preview shows the resulting number of linked visits out of all visits to that scene on this path, including those outside the filter. A direct link changes the scene on every path.

When a rewrite breaks the route, the last verified arrival has no confirmed exit. The list ends there and shows why. You can open the verified part in the script. Choose a complete route or return to **Script order** to export or edit links in bulk.

## Comparing character arcs alongside story beats

Open **Storylines → Character arcs** to see what changes for each character when a beat lands. Try this in *The Last Signal*.

1. Choose **The distress call**. Read the beats alongside Mara Vale’s **Trust in the caller** and Ida Finch’s **The keeper’s secret**.
2. In Mara’s column, select **Footsteps Below**. The inspector shows her level on arrival, the level the writer expected and the level after the turn. **Script order** can put mutually exclusive scenes next to each other. Check a path before revising a scene.
3. Open **Script order** and choose a script path or saved test that visits **The Logbook** before **Footsteps Below**. Mara arrives at −4, the scene expects +4 and she leaves at +2. Select **Unexpected arrival** to isolate the discrepancy. **Last change** clears the filter and takes you back to the evidence that changed her mind.
4. Use **Edit path in script** to work at that visit with the character in view. You can also edit the turning point or add a beat in the inspector. Editing a turning point affects every visit to that scene.

The table starts with the first four linked arcs in project order. **Compare arcs** lets you choose up to four from any storyline without changing their links. Choose **Use linked arcs** to restore the default. **New character arc** starts with the current storyline selected.

**Turns outside storyline** finds changes in scenes without a link or beat on this storyline. Those scenes may explain a later reaction. Filters, search and page changes preserve the effect of every earlier turn on the route.

**Export filtered results (CSV)** includes matching rows across all pages, the displayed arcs, IDs and levels. It leaves out the motivation, action and outcome notes. The export limit is 32 MiB. If a rewrite breaks a path, you can inspect visits through the last verified arrival. Choose a complete path or **Script order** to export.

## Comparing storyline pacing

Open **Storylines → Pacing** to see how long a thread disappears and what fills the space. Pick a row, then choose a gap to inspect its first scene. For example, a short break in scene count might last several minutes if it includes one long conversation. Switch from **Scenes** to **Duration** to bring that break to the top.

1. **Script order** includes each scene once, skips omitted scenes and may include mutually exclusive branches. Use the same menu to follow the current script path or a [saved story test](#testing-a-story-after-a-rewrite). Refresh the list and reselect a test to pick up a changed route.
2. Choose **Scenes** or **Visits** for equal widths, **Words** for the source text of script paragraphs, or **Duration** for the scene timelines. A leading ≈ marks estimated timing. Time includes gaps and overlaps within each scene. It excludes time spent choosing or exploring between scenes.
3. Each bar covers a whole scene linked to the storyline. A vertical mark means the scene contains at least one of its beats. Multiple links within a scene count once. Two storylines can cover the same scene, so their percentages can add up to more than 100%.
4. Click the chart, step with the left and right arrows or use **Jump to scene**. In the scene details, choose another storyline to see what happens there, **Add beat here** to place a new beat, or **Assign storylines** to link the scene directly. Changes also appear on the board.

A path counts each visit, including returns and visits to omitted scenes. A repeated beat counts once toward the distinct beat total. A beat linked to a choice appears only on visits that take that exit. If a route stops at the choice, the exit is still undecided. **Script order** shows every placed beat. **Edit path in script** opens the selected occurrence. Editing that scene changes every occurrence.

If a draft change breaks a recorded path, the chart ends at the last verified visit. **Export storyline pacing as CSV** needs a complete, nonempty sequence. It includes a row for each visit, even during gaps, with scene IDs, titles, start times, durations, word counts and links to the selected storyline.

## Checking which beats reach an ending

Can a reader finish the story without learning a crucial fact? Open **Storylines → Beat coverage**. In *The Last Signal*, find **The bus fare** and select **Sometimes** under **First Light**.

1. Compare **With this beat** and **Without this beat**. Both reach the same ending. One reader answers the call. The other opens the logbook and misses the conversation about the coins. **First difference** marks the decision where those examples diverge.
2. Choose **Play** to replay that route. **Back to beat coverage** returns to the selected example. In the list of steps, choose a scene to write at that visit or choose a decision to open its source in the script.
3. **Edit path in script** opens the first occurrence of the beat. On a path without the beat, it opens the first different decision or the opening scene if there is no other example. The pencil edits the beat itself. A change to a shared scene affects every path using it.

**All endings** includes every finish, even those outside the two displayed columns. If there are more than two endings, use **Ending A** and **Ending B** to change the comparison. Select a column's cell or use **Filter by ending** to set the scope for the counts. Choose a result to filter the rows. Search matches beat titles, descriptions, IDs, storylines, linked scenes and anchor captions. **Export filtered results (CSV)** includes every matching page, placement IDs and results for the displayed columns. The export leaves out descriptions and script text.

| Result | What it means for the selected ending or group of endings |
| --- | --- |
| Always | Every completed path includes the beat. |
| Sometimes | At least one completed path includes the beat and another misses it. |
| Never | There are completed paths, but none include the beat. |
| No route | No playable path reaches the selected ending or any ending in the group. |
| Unplaced | The beat has no scene. Link it to a scene, paragraph or choice to check it. |
| Search incomplete | A limit prevented a conclusion. Select an individual ending to focus the search. |

The check starts at the opening scene with the project's initial values. A scene with no outgoing choices is an ending. A scene with locked choices and a loop with no exit are not endings. A paragraph or scene beat counts on arrival, even in an omitted scene visited during play. A choice beat counts only on a visit that takes that exit. The check looks for at least one occurrence anywhere on the path. To require an earlier setup before a specific reveal, use **Setups and payoffs**.

## Checking setups and payoffs

In **The Last Signal**, Eli mentions two coins during the radio conversation. In **First Light**, Mara finds them in her coat. A reader who starts with the logbook can reach the same ending without hearing that conversation.

1. Open **Storylines → Setups and payoffs**. Choose **Needs attention** and select **A parting gift**. In **Playable paths**, choose **Payoff before setup**.
2. Select **Compare paths**. The first different choice is highlighted on both sides. One reader checks the logbook. The other answers the call and hears about the bus fare. Click a scene title to open its script.
3. Use **Replay path** on either side. Go back a step or try a different choice. **Replay this path** returns to the example. **Save as test** records the choices and playback outcome for future runs. The continuity check itself always uses the current project.
4. Return to the comparison. **Ending without payoff** shows how the reader can hear about the coins and finish at **Black Water**. If leaving that thread open is deliberate, choose **Edit setups** and clear **Require payoff before the ending**. The check for a premature payoff remains active.
5. Switch to **Payoffs** and **Script order** to read the same beats as a linear screenplay. The conversation precedes the final image in this order.

### Connecting your own beats

Choose **All beats**, select the reveal and click **Add setups**. Search by storyline, title, description, scene or beat ID. The current storyline appears first. Filter by one storyline or use **Selected** to see your full selection across storylines. Choose up to 16 beats. **All setups** requires every selected beat. **Any setup** allows different routes to establish the same fact.

For example, suppose you want to foreshadow the gift on the logbook route too. In **A parting gift → Edit setups**, keep **The bus fare** and add **A warning in ink** from **The missing name**. Switch from **All setups** to **Any setup**. The preview checks the current draft as you edit. A path can still end without delivering the gift. Try clearing **Require payoff before the ending** to see the difference. Use **Cancel** to discard the experiment.

The check follows the moments you mark. It cannot tell whether the prose actually mentions the coins. If you keep the new rule, write the clue into the logbook scene. The rule itself leaves the script, choices and runtime state unchanged.

- Select a setup to inspect its own dependencies. **Sets up** links back to the payoffs that use it. A beat can resolve one question and set up another. The editor disables links that would create a cycle.
- Unlinking a scene leaves the rule in place and flags the beats that need placement. Before deleting a beat or storyline, review which payoffs will lose setups. A rule disappears when its last setup is deleted. Undo restores the links.

### Linking a beat to a line or choice

In **Script**, place the cursor in a paragraph and press **Ctrl+Shift+Enter** (**⌘+Shift+Enter** on macOS). You can also choose **Story beats** from the paragraph or choice menu. For a beat that spans the scene, use **Scene options → Story beats**.

1. In *The Last Signal*, open **Story beats** on the line where Mara asks **Eli?** in **The Night Watch**. Find **Recognition** in **A debt between siblings** and choose **Link here**. The storyline color appears under the line number.
2. Choose **Add setups** to specify what the audience should already know. Review the path check before saving. Close the dialog and select the beat in the scene inspector to jump back to the line.
3. To place another beat at the same moment, choose **Link existing beat** or **Add beat**. You can create a storyline and its first beat together and undo both in a single step.

The list shows beats assigned to the whole scene first. Search or filter by storyline to narrow the results. **Move here** shows the old and new locations and affected relationships before you confirm. **Use whole scene** removes the specific line or choice link and keeps the beat in this scene.

#### Editing from the storyline view

In **Setups and payoffs**, edit **The bus fare**. Under **When this beat happens**, search for *walked* and choose Eli's reply. Save, then open the scene from that beat. The cursor moves to the linked paragraph. You can also link a beat to an exit such as **Answer the call** in **The Night Watch**.

- **Whole scene** works for broad outline beats. To check the order of two moments in the same scene, link both to paragraphs. The earlier paragraph comes first even across storylines. Opposite sides of dual dialogue are simultaneous.
- An exit follows the scene's paragraphs. In **Playable paths**, only the chosen exit counts. Two choices can lead to the same destination and still establish different facts. A replay includes the choice that triggered the payoff.
- If the placements do not establish an order, **Beat order** breaks ties within one storyline. Across storylines the setup needs an earlier visit. Moving a storyline up or down has no effect.
- A beat follows its paragraph when you move it or split a scene. A choice stays with its outgoing branch. Deleting the linked item leaves the beat unplaced and preserves its rules. Link it again or undo the deletion.

### Reading modes

Switch between the two checks in the editor to preview a rule before saving it. The main view uses the same checks for the whole project.

- **Script order** follows the outline, skipping omitted scenes. Rules that reference choices need **Playable paths**.
- **Playable paths** starts at the entry scene with the default values and follows available choices. It keeps different setup histories separate through loops and converging branches. A required payoff comes due once enough setups have occurred. A scene with choices blocked by conditions does not count as an ending.
- A report shows a shortest example for each outcome it finds. A later successful visit can coexist with a premature first visit. An incomplete check may have missed other outcomes. Choose **Check this payoff** to give a single rule the search budget.

Each project supports up to 1,000 payoff rules. Editable projects and revision history preserve them. Runtime builds exclude the rules.

## Checking what a character knows

Open **Knowledge** or use **Ctrl+G** to find a fact. In a fresh copy of *The Last Signal*, choose **The caller remembers the bus fare**. The first entry records what Eli tells Mara. The second checks what Mara knows when she finds two coins at dawn.

1. Choose **Playable paths** and select the check at **First Light**. **Conflicting path** shows a visit where Mara checked the logbook and missed the conversation.
2. Choose **Supporting path**. The source of Mara's knowledge is the second line of **A Familiar Voice**. Select the quotation to edit the line, or choose **Replay this path** to visit the ending.
3. In playback, **Inspect knowledge** shows who knows each fact before and after a selected paragraph on the current visit. Select a character to see the last change that explains their knowledge. In the script toolbar the default is the active path when writing along one, or script order otherwise. [Compare the two readings](#checking-continuity-at-a-line) to catch a missed disclosure.
4. Choose **Script order** in Knowledge to read all included scenes in order. This reading skips omitted scenes and ignores choices.

### Adding a disclosure

To compare two people while writing, select a paragraph in **Script** and open **Character → Knowledge**. The panel follows the speaker and listener. Choose **Compare with** to keep another character in view, or pin the first person to follow them across scenes. Switch between **Before** and **After** to check both sides of the current paragraph. **Differences only** shows facts just one of the two people knows at that moment.

Select a **Learned** or **Forgotten** link to go to the last change on that reading. **Return to line** restores the previous visit, text selection and comparison. A fact known from the start has no source line. To tell the other person, choose **Add disclosure**. The suggested sender is the person who knows the fact after all existing events on that line. Check the participants and order before saving. The plus beside a fact opens the full event editor.

Choose **New fact**, give it a title and select everyone who knows it at the start. In the script, place the cursor on a paragraph, open **Knowledge at this line** and choose **Add event here** beside the fact. A speaker and listener can suggest participants. Only the events you save affect the reading.

| Event | Effect at this point in the script |
| --- | --- |
| Learns | The character gains the fact. |
| Forgets | The character loses the fact. |
| Tells | The recipient learns the fact if the sender knows it. A failed transfer leaves the recipient unchanged. |
| Knows | Check that the character already knows the fact. |
| Unaware | Check that the character has yet to learn the fact. |

The last two events check the draft without changing anyone's knowledge. Events on the same paragraph run in the order you set. Select an event to inspect the state immediately before and after it. The source link follows the last change for the selected character on this route, even across repeated visits. Hearing the same information again leaves the original source intact.

The character sheet opens a filtered list of facts. You can bookmark a fact, keep it in the reference pane or find it by title, notes or ID. Deleting a paragraph leaves its events unplaced for reassignment. Deleting a character removes their starting assignments and any events where they participate.

Playable checks follow available choices from the entry scene using the project's starting values. Results can include both a success and a conflict. An incomplete report may have missed other outcomes. Use **Check this fact** to spend the search budget on one fact. A project can contain 1,000 facts and 10,000 events, with up to 128 distinct characters per fact. Editable projects and revision history preserve this information. Runtime builds exclude it.

## Preparing for a voice session

In **Characters**, open **Cast breakdown** for the recording workload. Filter by character, performer or a minimum number of pickups, then choose **Export results** to download every matching row as CSV. Select a character to return to the profile. Both editors use the same Unicode word boundaries. Word counts are estimates, especially for languages that use dictionary-based segmentation.

Open a profile and choose **Actor brief** to prepare a text file. The character name is always included. Select details such as name pronunciation or voice direction to share them. The preview reflects the current profile, including unsaved edits. Exporting leaves those edits in place.

- **Lines** includes the character’s own source dialogue in script order. Scene and paragraph numbers let the performer refer back to the manuscript. Repeated lines keep their separate positions. Omitted scenes, private fields, other speakers, translations and stage directions stay out of the file.
- **Only final lines** is on by default. A line’s own status takes precedence over its scene status. Clear the option to include working dialogue, or clear **Lines** for a profile-only handoff. The count shows included lines out of all nonblank lines spoken in active scenes.
- Check every selected field for spoilers. Use the arrows to preview long scripts. **Export .txt** includes all matching pages. If another editor changes a paged script during export, reopen the latest revision and review the selection again.

## Following links from a character profile

Open **Characters → Profile**. The **World** section lists entries that refer to this person, with the type and relationship for each one. Open a row to inspect the entry. Use **Link entry** to add a reference, the pencil to change its label or **Detach** to remove just this link. Linked **Chronology** and **Objectives** buttons open the corresponding filtered views.

In a paged script, make and save link changes in **World**. You can undo or redo before saving. Choose **Back → Characters** to return to the profile. A draft in the profile stays separate until you save it.

## Editing several character profiles

Open **Characters → Character table**. Each row represents one character. Select their name to open the full profile. Use **Views** to switch between voice, profile and biography columns. **Arrange columns** lets you reorder fields, show private notes or add a custom column such as *Recording unit*. A new column adds data to a profile only when you enter a value. Removing a column from the view keeps that data.

- Click a cell to edit its full value above the table. Enter commits the change and advances one row. Shift+Enter adds a line break. After typing, Tab advances to the next cell and Shift+Tab goes back. Escape cancels the current edit. Leaving the field commits it.
- Select a heading to sort. Search matches character names, IDs and values in the visible columns. **Storylines** follows cast, speaker and listener credits in included scenes, including scenes linked through a beat. **Missing value** finds empty entries in a field.
- Mark individual rows or use the checkbox in the upper left to select all matches across pages. Changing a filter or the column layout clears the selection. With no selection, **Fill column** and **Export** use all matching characters. Check the count on each button.
- To assign a performer without recasting anyone, choose **Fill column**, select **Voice actor**, enter a name and leave **Only fill empty cells** on. Compare changes before applying.
- To bring in a block from a spreadsheet, choose the starting cell and **Paste cells**. Paste tab-separated values without headers. The rows follow the current sort order, skipping unmarked characters when a selection exists. If the starting row is outside the selection, pasting starts at the first marked row. Check the starting character and field in the dialog. A blank cell proposes clearing an existing value.

### Saving a casting or recording view

Open **Views → Uncast speaking roles** to find characters with dialogue and no voice actor. The largest parts appear first. Choose **Roles with pickups** to see who needs another recording. Selecting a storyline restricts both the cast and the totals to that storyline. A character who only listens or appears silently gets a scene credit and no spoken lines. Counts exclude omitted scenes.

To make a casting list for one recording unit, start with **Views → Voice**.

1. Use **Arrange columns** to include the custom field *Recording unit*. Enter unit names if the profiles are still blank.
2. Choose **Filter → Add condition**. Select *Recording unit*, **Equal to** and the unit's name. Add a second condition with **AND** for **Lines → At least → 1**. The matching count updates as you type. Use an alternative group to admit a different combination. Quick search, storyline and missing value filters apply to every group.
3. Choose **Sort**. Sort by lines in descending order, then by character in ascending order. You can combine up to four levels. A click on a column heading replaces the list with a single sort. Production counts used by a filter or sort appear as read-only columns. They take no space in a pasted range or the editable Excel workbook.
4. Choose **Save as new view** and give the view a name. The view remembers the columns, search text, filters and sort levels. It evaluates them against the current project each time. It does not store a list of selected characters.

Open a character's profile or visit another tab, then return to the table to resume the current setup. After reopening the project, use **Views** to recall a saved setup. A dot beside the view name indicates changes. Open that name to update, copy or delete a view. Only its author can replace or delete it. If two people using the same login edit a view at once, reopen the latest version or save a separate copy.

**Share with project editors** makes the settings, including search terms and filter values, visible to other editors of this project. Personal views belong to the desktop workspace or login. Anyone using the same login shares them. Views travel in a workspace backup and stay out of portable project files and script history.

If a storyline disappears, its view stays empty until you choose another storyline or reset the view. A filter or sort that uses a column must be removed before hiding that column. Editing a cell can move a checked row out of view. If no checked rows remain visible across the matching pages, **Fill column**, **Paste cells** and **Export** stay disabled until you clear the selection or mark another match.

### Exchanging character profiles with Excel

1. Show only the columns the recipient needs and mark the characters to include. Choose **Export** and verify the list. The XLSX file contains IDs, names, the displayed fields and a review key per row. Check custom fields and private notes before sharing.
2. On the **Characters** sheet, edit the shaded cells as plain text. Keep the original headings, names, IDs and review keys together when sorting. Unhide columns and clear filters before returning the workbook.
3. In the original project, choose **Import XLSX**. This reviews the file independently of the table filters. Hidden or missing rows leave those profiles unchanged. An unchanged value from the exported revision never overwrites newer work.
4. Review the current profile and the proposal. When the current value differs from the original, you can see all three. **Select ready edits** selects eligible matches across pages. Review removals, renamed characters and conflicts individually. Formulas, numeric cells, missing characters and ambiguous fields cannot be applied. Resolve duplicate custom field names on the profile.
5. Choose **Apply selected edits** to save one revision. **Undo** reverses the batch. If another editor saved after the preview, reopen the latest revision and compare again.

A workbook can contain up to 23 editable fields, 20,000 characters and 100,000 editable cells within 8 MiB. Names, links, portraits and asset assignments have separate editors. To transfer characters into another project, use [the cast copy workflow](#reusing-a-cast-in-another-project).

## Tracking a cast across scenes

Open **Characters → Character presence** in the Full editor or the paged reader. Each row follows one character. Each column represents one scene in script order or one visit on a playable path.

1. In **The Last Signal**, select Mara in **The Night Watch**. The inspector lists lines she speaks and lines addressed to her. Open one to put the cursor on that paragraph. **Unassigned lines** opens dialogue that still needs a speaker.
2. Select **Compare characters** and choose Eli. Compare their shared scenes with the number in which both speak. The two directions count only dialogue with the other character specified as listener. **Only scenes together** keeps those shared columns. Use **Clear filters** to return to the whole script.
3. Use the arrows in **Appearances** to move between visits. **Longest absence** counts the intervening columns between two appearances within the current filters. Its two buttons jump to the scenes on either side. An absence before a debut or after a final appearance does not count.
4. Choose **Filter scenes** to follow a storyline or outline group. A linked beat includes its scene even if the storyline was never assigned directly. Choose the **Script order** menu to follow a [saved story test](#testing-a-story-after-a-rewrite). Each visit counts, including a return to a conversation. Use the play button to replay to the selected visit with the original starting conditions.

Script order hides omitted scenes by default. A test includes every visit reached in the current revision, including omitted scenes. Changing the filters never changes the playback itself. If the test diverges, check the first difference before relying on its totals. A blocked choice ends the trace at the last scene reached.

### Reading the grid

- Numbers show spoken lines by default. Change **Cell values** to inspect words, speaking time or lines received as a listener. A small dot in the corner marks a speaker who also listens. A short stroke marks an explicit scene cast assignment. The ear marks a listener, the ring a silent cast or storyboard appearance, and the center dot an absence.
- **All dialogue** shows each scene's total, including unassigned lines. The colored part of the bar belongs to the selected character. Searching for a character keeps the full dialogue count as the denominator for **Share of lines**.
- The grid counts nonempty dialogue. Speaking time adds source cue durations. An approximation sign marks totals that contain estimates. Two simultaneous speakers can contribute more speaking time than the scene's running time.
- Click a cell and use the arrow keys to move. **Home** and **End** jump to the first and last column. **Page Up** and **Page Down** move by a page of roles. **Jump to scene** searches the current columns.

In the paged reader, the grid loads scene headings and credits first. Select a cell to load that scene’s lines. If several scenes have unassigned dialogue, select a scene in **Unassigned lines** to inspect its cues. Opening a line returns to the highlighted paragraph in the reader.

### Checking casting decisions

**Edit scene cast** adds or removes the selected character in one scene, a range, or all scenes in the current view. Confirm the number of distinct scenes before saving. One undo restores the entire edit. The same scene can occur on several paths. Removing a scene cast credit leaves any speaker, listener and shot credits intact.

Filter characters by **Shared voice actor** to check where two speaking roles have the same performer name. Select a warning to see the other role and use **Change voice actor** to update the character across the project. Double casting can be intentional. Check names with the production team.

**Export** uses every matching character across pages. **Character totals (CSV)** counts repeated visits. **Scene credits (CSV)** lists each matching role once per distinct scene, with a visit count for replay analysis. Both files include stable IDs and revision information. Actor names, notes and dialogue text stay out of these files. Check character names and scene titles before sharing.

## Keeping a character in view while writing

Open **Script → Character** in the right panel. The panel follows the speaker as you move between lines. Choose **Pin character** to keep that person in view across scenes, including action paragraphs. Select the name above the profile to pin a listener, a silent role or someone outside the scene. Search by name, alias or ID. **Follow speaker** releases the pin. The pin lasts for this workspace session and leaves the speaker assignments unchanged.

In *The Last Signal*, choose **Play → Answer the call → Continue → Edit path in script**. Select Mara's line in **Footsteps Below**. Her trust changes from +4 to +2 and she believes Eli. Try **Check the logbook** instead. She arrives at −4, suspects a trap and misses the expected arrival level. Select the previous turning point to jump to the visit that set her trust.

- Without an active path, the panel uses **Script order**, which can include several branches. On a path, **Appearances** lists verified visits separately, including returns. If a choice becomes unavailable, later visits stay editable but their arc and relationship history is hidden until the path works again.
- Use the plus or pencil next to an arc to add or revise a turning point for the current scene. Changes to a scene apply on every visit. Edits to goals, voice direction and assets update the character across the project. Select the arc title to open its full chart.

## Following a character arc

Open **Characters → Character arcs**. From **Script**, select a line of dialogue and open the speaker's arc in the **Character** inspector.

1. In *The Last Signal*, choose Mara's **Trust in the caller** and select **Footsteps Below**. Choose **Compare paths**. Mara arrives at +4 after answering the call or −4 after checking the logbook. The turning point expects +4. Choose **Follow a path** to inspect the visits or **Replay path** to play through the choices.
2. Use **Compare arcs** to see **Duty to the living** alongside trust. **Script order** includes alternate branches and skips omitted scenes by default. Choose a [saved story test](#testing-a-story-after-a-rewrite) from that menu to follow the visits reached in the current draft, including repeats and omitted scenes.
3. Choose **New character arc**, name the ends of the scale and set a starting level from −5 to +5. Optionally link a storyline. Select a scene and choose **Add turning point**. Record the motivation, action, consequence and level after the scene. That level carries forward until the next turn. Enable **Check the level on arrival** and set the expected value to flag mismatches. Edits apply to every visit and leave playback rules unchanged.

**Compare paths** shows one shortest playable route per arrival level found using the project's starting values. A limited search may miss other levels. **Outside this sequence** includes unvisited turns and unplaced drafts. Removing a scene leaves its turns unplaced.

Each arc supports one turn per scene and up to 10,000 turns. A project can hold 2,000 arcs and 50,000 turns. Editors share arcs through the editable project and revision history. Reviewer copies, actor sides and playable builds omit them. **Export arc data** writes the entire selected arc to CSV, including private notes on turns outside the current sequence. The export is limited to 32 MiB.

### Reviewing all arcs after a rewrite

Choose **Characters → Character arcs → Review all arcs**. The review checks every turning point against playable routes from the project's opening scene and default values. Each arc is independent. Its levels describe the character without setting playback conditions.

1. In *The Last Signal*, select **Footsteps Below** under **Trust in the caller**. The detail opens on **Ida has heard him too**. The expected trust level is +4. Select −4 to trace the decision to check the logbook. Select +4 to see how answering the call changes the same scene.
2. Choose **Replay path** to try that route or **Follow a path** to see it on the arc chart. **Edit path in script** pins the character and opens the selected visit. The arrow on an earlier step goes straight to that visit and keeps the rest of the route.
3. Select the pencil to revise a turning point. The check runs again after you save or undo. Search by character, arc, scene, turning point or ID. Use the arrow keys, Page Up, Page Down, Home and End to move through the filtered list.
4. To keep an example for later drafts, choose **Save as test**. Select the [arrival you want to check](#checking-character-arcs-along-a-path), then save. The test follows the project's opening scene even if you change the entry later.

| Status | Meaning |
| --- | --- |
| Unexpected arrival | A playable route reaches the scene with a level different from the author's expectation. Another route may still match. |
| Varies by path | The character can arrive at different levels. This may be intentional. |
| Search incomplete | The search stopped before it could rule out additional arrivals. Use **Check this arc only** to focus the search. |
| Unreachable | No playable route reaches the scene with the project's starting values. |
| Unplaced | This turning point has no scene yet. |
| One arrival level | All playable arrivals have the same level. Several routes can share that value. |

The review keeps one shortest example per level. A partial search can still establish a conflict or variation. **Export filtered results (CSV)** includes all matching pages, stable IDs, titles and scores. The **Search incomplete** column marks partial results with 1. Private notes, dialogue and choice text stay out of the file. The export limit is 32 MiB.

## Tracking relationships through a story

Open **Characters → Relationship map**. Pick a focal character and select another portrait to see their shared scenes and the history of each relationship between them. The arrow shows whose perspective the label describes. Give the other character a separate link if they feel differently. The shared scene count includes speakers, listeners and people assigned to the scene without lines. It covers the whole manuscript.

1. Use **New relationship** to describe the starting situation. Choose a tone if useful. You can connect two people before they share a scene.
2. Select a scene on the timeline and choose **Add turning point**. Give the relationship a new label and describe what changed. You can also add or edit the change beside a line of dialogue in **Script → Character**.
3. Use the slider to check the relationship after each scene. Select a turning point to jump to it, or use its arrow to open the corresponding script page. **Script order** includes alternate branches. An unplaced turning point stays in the history and has no effect on the slider. Removing a scene leaves its turning points unplaced.
4. For a branching story, select a scene where routes meet and choose **Compare paths**. In the sample, try **04 · Footsteps Below**. Mara can arrive trusting Eli after the call or suspecting a trap after reading the logbook.
5. Expand **View path**. **Show on map** stops just before the selected scene. Step forward to see how the scene changes the relationship, or switch back to **Script order**. **Play** opens the same route in the player, where **Inspect path** follows the actual sequence of visits, including repeats.

### Finding a playable route to a relationship

**Compare paths** starts with relationships that can have different histories at this scene. Select a particular relationship by name to check it in isolation, even if it has a single history. The list shows the last turning point before the scene. The **After scene** row shows any turn in the scene itself. When you return to a scene, an earlier visit can already have changed the relationship.

The check starts at the opening scene with the project’s default values. Each history has its own result.

- **Playable** means a route reaches this scene with that relationship history. If the first route is blocked, open **View path** and switch between **Playable** and **Locked**. The numbers count choices.
- **Locked** means no playable route reaches this particular history. Another history can still be playable at the very same scene.
- **Search incomplete** means a search or output limit prevented a complete answer. Select one relationship to give it the full comparison budget.

On a locked route, the panel shows the first unavailable choice and its conditions. **Play to choice** replays only the decisions before that point. **Show in script** opens the scene where the choice is written. The remaining steps are shown for context. Checking a path leaves the draft unchanged.

Drag portraits to arrange the current view, drag the canvas to pan, and use the arrow keys to browse. Large casts are split into groups. Changing the group or canvas size resets the layout. Use the map's CSV download for the entire project's relationship history, including descriptions, unplaced drafts and stable IDs. Treat it as working material. The actor brief and playable build omit these notes.

## Revising one character's dialogue

Open **Tools → Dialogue pass** or choose **Dialogue pass** on a speaking character's profile.

1. In **Dialogue comparison**, choose a speaker. Use **Compare with** to pick another character or compare against all other speakers. **Addressed to** filters both sides by listener.
2. Use **Filter scenes** to narrow the pass to a storyline or outline group. Switch **Script order** to a [saved story test](#testing-a-story-after-a-rewrite) to follow its route. Lines appear in first-visit order. The ×2 badge marks two scene visits, but each source line counts once.
3. In **Phrases**, start with the default of one word. Try two to five words, line openings, endings or whole lines. Select a phrase to see where it occurs. Counts use saved wording. Open a line in **Exchange** to revise it in context. Use Ctrl+Enter to advance or Ctrl+Shift+Enter to go back in the list. On macOS use Command. If the line has an audio clip, choose **Original recording** to listen from its saved offset. **Download original WAV** saves the entire source file, including any embedded metadata, even if the browser cannot play it. Comparison lines are read-only.
4. Edits stay in the pass until you save. **Export edits** downloads a text file with scene titles, speaker names, line IDs and both versions of the wording. **Review edits** shows every change, including lines hidden by filters, approvals to revisit and new pickups. Choose **Save dialogue pass** to save up to 1,000 edits in one revision. **Undo** reverses the whole pass.

### Checking what the audience hears twice

Choose **Nearby repeats** in **Dialogue pass**. In the sample *The Last Signal*, pick Eli Ward and look for “the light” in his exchange with Ida Finch across scenes. Select either line to see the surrounding action and dialogue. The highlighted words are a literal match after ignoring case and punctuation. You decide whether the repetition is deliberate.

- **Script order** includes alternate branches. To check one playthrough, open the scene order menu and choose a saved story test. Plotema follows the route as far as the current script allows. A loop can bring the same line back into earshot.
- **Minimum words** starts at two. Choose **Whole lines** to match complete word sequences. **Max lines between** starts at five. Set it to zero to check consecutive spoken lines. Dialogue outside your filters still counts toward the gap.
- **Same speaker** pairs two different lines by your character. **Different speakers** pairs your character with another voice in either order. **Same line revisited** shows two visits to one source line. Editing it changes both visits. For each later line, the list shows the nearest previous match in each category.

Click a highlighted line by your character to select the repeated words in **Exchange**. Edit in place and choose **Recheck** to try the new wording without saving. You can page through the old matches while you write. **Edited lines** collects all pending changes, even after a match disappears. Finish with **Review edits** and **Save dialogue pass**.

## Preparing a dialogue handoff

Both dialogue tables show 40 rows per page. For longer results, enter a page number and press **Enter** or choose **Go to page**. Use **Escape** to discard an unfinished page number. Changing pages, searching and filtering keep the checked lines. You can leave **Dialogue** and return to your selection during the same project session. Switching a project to a paged script while working in **Dialogue** opens the same table with your layout, filters, position and checked lines. When the project fits the full editor again, reopen **Dialogue** to resume. **Include omitted scenes** changes which lines are shown without clearing the selection. These temporary selections stay out of the project file.

In the full editor, select a target language and choose **Status → Final** on a row or on the selection toolbar. Plotema checks every selected translation, including rows on other pages. If a placeholder is missing, repeated too often or out of order, choose **Edit cell** in the warning to open the translation on its page. This shortcut appears when the translation column is visible. Press **Escape** to cancel or **Enter** to accept your correction, then try approving again. A failed or incomplete check keeps the selection and leaves every status unchanged.

If a filter or edit hides checked lines, both tables pause export and batch changes. The full editor also pauses recording preparation. Broaden the search to recover the lines, choose **Remove from selection** to keep only the matching lines, or choose **Clear selection** to start again.

### From a paged script

Choose **Dialogue** in the reader to see 40 lines at a time in script order. Each row identifies the speaker, listener, scene, source text, line ID, approval and recording status. **Include omitted scenes** starts on. Omitted lines can be exported but cannot be edited from this table.

In either dialogue table, select a line ID to copy the full identifier, including the part abbreviated on screen. If clipboard access is unavailable, the full ID opens in a text field for manual copying.

1. Choose **Filter** to select a speaker, listener, conversation in either direction, recording status or target language. With a target language, search checks the source and translation. Choose **Missing** in the translation status filter to find missing work.
2. Open a source line with the arrow or use **Ctrl+Enter** (**Command+Enter** on macOS). With a target language, use the translation icon to open that line in **Translate scene**. To edit in place, click the wording in either column. **F2** edits the target language when one is selected and the original otherwise. Press **Enter** to save, **Shift+Enter** for a line break or **Escape** to cancel. **Tab** and **Shift+Tab** move to the next or previous editable line in the same column, saving any changes first. The up and down arrows beside **Cancel** do the same. Navigation follows the filter across pages and skips omitted scenes. Moving without changing the text creates no revision. A changed translation returns to draft. Each save creates a revision and rechecks the selection. If someone changed the same scene, copy your draft before reopening the latest version.
3. Press **Space** on a row or use its checkbox. **Select page** affects only the current page. When results span multiple pages, check a line and choose **Select all results** to include every match. You can uncheck individual exceptions. Cancelling while the list loads keeps your previous selection. Within the same project session, return to **Dialogue** after saving a scene or translation. The table follows the edited line to its new page. If it leaves the results, the table reopens the previous page or the last available one.
4. Check the selection after a save. If any checked lines are missing from the current results, export stays disabled. Choose **Remove from selection** to keep just the matching lines. If none remain, select other lines or use **Clear selection** to start again.
5. Choose **CSV** to export the marked lines or all matching dialogue if nothing is marked. Check the count beside the button. The file uses stable line IDs and includes only the requested translation track. Choose **Cancel** while loading to discard the export. Choosing **CSV** again starts at the beginning. A revision change or loss of access between requests interrupts the export before any partial file is downloaded.

#### Returning translations to Dialogue

In either editor, choose **Import translations** next to **CSV**. Select a UTF-8 file exported with a target language. Each file can contain up to 100,000 rows and 8 MiB. Keep line IDs, context and the language column intact. Edit only the translation column. Use separate filtered exports for larger deliveries.

Review the whole file even when the table has a search or checked rows. New translations are selected automatically. Check each replacement yourself. A changed line, speaker or delivery context can disqualify a row. Empty values never remove work. **Import** saves the accepted wording as drafts.

In a Paged script the table keeps your filters and rechecks the checked rows. **Undo** and **Redo** cover the whole import. If another writer saves first, **Load latest** checks the same file against their revision. Select any replacements again. A reservation in another writer's name blocks the whole batch if it touches that scene.

#### Preparing a recording from the table

Choose **Prepare recording** to start a session draft with the checked lines, or all matching lines when none are checked. You can prepare up to 2,000 lines at once. Exclude omitted scenes and give each line a speaker first. For a translated recording, choose the language under **Filter** and approve the translations before issuing the session.

Lines enter the draft in script order even if you selected them in reverse. For multiple speakers, choose a character and use **Add matching lines**. Keep **Limit to selected lines** checked to stay within the original selection. Save the draft to continue later. Closing the recording workspace returns you to the dialogue table.

#### Updating dialogue production

Choose a status in the **Status** column to update the original line or mark its recording as **Pending**, **Recorded** or **Pickup**. With a target language selected, use the status below the translated text to review that language independently. **Final** requires a translation with matching placeholders. Choose **Assign** in the **Production** column to add a name. Select an existing name to change it or choose **Remove assignment**.

For multiple lines, check the rows and choose **Edit selection**. Pick a field and a new value. The preview counts the lines that will change and the scenes they belong to. For example, if 12 of 20 selected lines are already recorded, marking the selection as recorded changes eight lines. **Apply changes** saves the entire batch in one revision.

In **Paged script**, if you choose **Final** on a single translation and its placeholders do not match, a preview opens for that line alone. Any other rows you checked stay selected. For both single lines and batches, look for the first affected line ID beside the mismatch count. With the translation column visible, choose **Edit cell** to jump to the first mismatch in script order, even on another page. Press **Escape** to cancel or **Ctrl+S** (**Command+S** on macOS) to save the corrected translation as a draft. Review the correction, then choose **Final** again for the line or selection you want to approve.

If the preview reports omitted lines or missing translations, adjust the selection or resolve the issues first. If another editor reserves a scene or saves a new revision before you apply the change, review the latest state before trying again. A rejected batch leaves every line unchanged.

In **Paged script**, use **Undo** or **Redo** beside the revision number to reverse or repeat a saved dialogue edit. A batch or paste counts as one step. With focus in the table, press **Ctrl+Z** to undo and **Ctrl+Shift+Z** to redo. On macOS use **Command** instead of **Ctrl**. Inside a text field these shortcuts edit the draft.

The reader remembers up to 40 consecutive dialogue edits while the project stays open. Each undo or redo saves a new revision. A new edit clears redo. If a different editor or workspace saves a change, load the latest version and use **Version history** to review earlier work.

#### Removing translations

Choose the target language, check the lines and open **Edit selection → Remove translations**. For one line, open its translation status menu or clear the translation in the cell editor and choose **Remove translations**. In the full editor, use **Remove translations** on the selection toolbar.

Check the language code and the number of final translations before choosing **Delete**. Already untranslated lines are unchanged. The source, recording state and other languages stay intact. A selection containing omitted scenes is blocked. In the full editor, **Undo** restores the whole batch. In a paged script, the batch is saved in one revision.

### From the full editor

Open **Dialogue** and use **Production fields** to add up to 32 project columns. Try a list called Studio, an integer called Call day and a switch called Remote. Field and option names can change without rewriting lines. Clear every use before deleting a field or an option. A paragraph keeps its values if you change its type. Open the **Line** inspector to edit them.

1. Select **Columns** to hide, reorder, resize or pin columns. Up to three columns can stay on the left. A narrow table temporarily releases pins to keep the other columns accessible. Text columns can expand to fill spare space.
2. Use **Filter** to combine conditions. All conditions in one group must match. A match in any group qualifies. Quick filters and **Changed since checkpoint** narrow the result further. The checkpoint comparison includes new lines, moves, changes to wording, cues, translations and production values. It includes unsaved edits. Deleted lines remain in version history.
3. Use **Sort** to set up to four keys in priority order. A click on a column heading makes it the first key. Lines with the same keys keep their script order. Select across pages and choose **Edit field values** to apply several changes together. Confirm before replacing existing values. Use **Clear value** to remove a value.
4. Choose **Save as new view** to remember the layout, language, filters and sort order. The current view name opens the list. A shared view is available to project editors. Only its creator can change it. Other editors can save a copy. Personal views belong to the account or desktop workspace, so people using one login share them. Views stay in the workspace database. Project files contain the field definitions and values.
5. Use **Custom CSV** for a handoff. Check the columns and inspect the preview before exporting. The file follows the current row and column order. With no selection it includes all matching rows across pages. For a translation round trip use the regular **CSV** button instead. That file uses a fixed set of columns and lists the selected or matching lines in script order in both editors.

Filters and hidden columns are display preferences. Anyone with project editing access can still open the full script. A shared view includes its search terms and filter values.

## Comparing dialogue workload

Open **Dialogue → Workload** in either editor. The full editor also offers **Tools → Dialogue workload** and saves pending edits before calculating the report. In a paged script, the report uses the saved revision shown in Dialogue.

1. Check **Line scope**. The report uses selected lines first. With no selection it follows active filters or uses **All dialogue**. A selection or filter follows the same current line IDs in both drafts. Choose **All dialogue** to see deleted lines. Omitted scenes are excluded by default.
2. Group by **Voice actor** to combine roles with the same actor name, or choose a production field such as Studio. In **Progress**, approvals follow **Text language**. **To record** counts pending lines and pickups in the source language.
3. Choose **Compare with** and pick a revision or checkpoint. You can compare with checkpoints saved before the project switched editors. In **Changes**, a line can be edited (source or translation), recast (speaker or actor) and moved (scene) at once. A transfer keeps its ID and changes groups. A line can count as removed if it becomes blank or its scene is omitted.
4. Group search narrows the table only. Click a number to inspect its lines. Search the details to narrow the batch by current or earlier wording. The word and time totals include matching lines on every page. **Select in Dialogue** selects all matching current lines, switches to the report language and clears filters as needed. Removed lines stay available for comparison.

Each nonblank dialogue paragraph counts once across the script. Words follow Unicode word boundaries. Speaking time adds source cue durations, including overlaps. The ≈ symbol marks estimates.

**Export workbook** includes every group in scope, even during a group search. The XLSX contains totals, group labels and line IDs. It excludes dialogue text. Check names and production field values before sharing. If the report exceeds 16 MiB or the workbook exceeds 32 MiB, select fewer lines.

## Translating a project

Open **Localization** from **Go to** (Ctrl+G). Choose the target language independently of the interface language. The first translation or glossary entry saves the language in the project. Each nonempty script paragraph, choice caption, objective title and journal entry has its own identity, even when two rows have the same wording.

1. Filter by speaker, type or status, or search for a scene, phrase or ID. Select a row to see the source and edit its translation. Scroll down in the editor for neighboring lines, incoming choices, speaker and listener details, direction, timing, recordings and linked images when available. Ctrl+Enter moves to the next matching entry from the text field. Add Shift to go back.
2. Open **Glossary** to set preferred translations for names and recurring terms. You can preserve the original spelling, match case and add up to twelve accepted alternatives and a usage note per term. Use **Show matching entries** beside a term to see where it occurs. **Insert preferred term** adds the preferred form at the cursor.
3. In **Quality checks**, optionally set character limits for dialogue and choices and a reading speed limit for timed dialogue. These limits apply while the view is open. Check **Missing** separately from **Issues**. Warnings about terminology, inconsistent final wording, length and reading speed call for judgment. Choose **Status → Placeholder mismatch** to isolate rows with missing or extra placeholders or changes to the order of unnumbered format codes. These errors block approval. If the check is incomplete, narrow the list and choose **Translation actions → Check selection**.
4. Use **Include a saved revision** in **Quality checks** to compare earlier wording with the current row. **Reuse translations** proposes drafts for empty entries with one unambiguous final translation for the same source, language and context. For example, choices must lead to the same destination. Dialogue must match the speaker, listener, cue and direction. Review the proposed changes and exclude any you want to handle by hand.
5. Check rows across pages to limit a batch. Without checked rows, **Reuse translations**, **Change status** and **Export XLIFF** use all matches. Undo reverses a batch in one step. Editing approved wording returns it to draft. Changes to source text or delivery context can return final translations to review.
6. **Translation actions → Export issues CSV** includes source and target wording, context, IDs, missing translations and check results for the selected or filtered rows. This report can include unpublished objectives and journal entries. Review it before sharing.

Before you apply a batch, **New pickups** counts the selected lines that will need a new take in this language across all pages. Clear the checkbox beside **Pickup on save** to leave that translation and its take unchanged. Undoing a batch after it has been saved restores the translations. The recording team still needs to review any flagged takes.

Use **Status → Inconsistent final translations** to isolate final entries with different wording for the same source and context. In Full, this includes omitted scenes, objective titles and journal entries. A search or **Check selection** can narrow the results to one entry while the comparison still finds its counterpart elsewhere in the project.

For dialogue with a dubbing track, check **Dubbing** below the translation. A changed performance shows **Pickup on save** while the edit is pending and **Pickup** once saved. A **Recorded** label alone does not mean a clip is linked. Table reads use a linked, recorded take only for a final translation in the selected language.

Choose **Compare translation** beside a warning to read both versions. **Show other translation** opens its details without clearing the search or checked rows. Use the previous and next arrows to return to matching entries. **Use as draft** replaces the translation of the selected entry and leaves its counterpart untouched. You can undo that edit with Ctrl+Z.

### Exchange translations with a localization team

In a Paged script open **Translate scene**, set **Target language** and save or discard any pending edits. Choose **Export XLIFF** for the entire project, matching strings in the current scene, an inclusive range of scene positions or just the objectives and journal entries. Scene positions start at 1 and follow manuscript order, including omitted scenes. A scene range excludes the journal. Use a smaller range or narrow the current scene search if the file exceeds 8 MiB.

A file issued in the Full editor can come back after the project grows. Open **Import XLIFF** in **Translate scene** with the corresponding target language. The review covers the whole returned file. **Import drafts** locks the selection while saving all accepted items as one revision. If another writer saved first, **Load latest** checks the same file against the new wording. Review the replacements again. A reserved scene blocks the entire selected batch. In the reader, **Undo** and **Redo** apply to the whole import while its revision is current.

1. In the Full editor, open **Localization**, choose a target language and select the rows you want to send. With no selection, the export follows the current filters. **Export XLIFF** shows the unit count. Enter the actual source language, which must differ from the target.
2. Check what will leave the project. Each unit contains source text, the existing target translation if present and stable IDs. Unpublished objectives and their journal entries stay out unless you explicitly include them. **Include context notes** can add scene and objective titles, speakers, listeners, cues, direction and choice destinations. Leave it off when sharing the wording alone. Author notes, internal stage names, branch rules and media are excluded.
3. Send the UTF-8 `.xlf` file to the translator. Use the plain-text [XLIFF 2.0](https://docs.oasis-open.org/xliff/xliff-core/v2.0/os/xliff-core-v2.0-os.html) format. Keep the file, unit and segment IDs, language tags, source text and single segment per unit intact. Edit only `<target>`. Avoid resegmentation, inline markup and embedded resources. Split large jobs into smaller selections to keep each file under 8 MiB. A single target may contain up to 65,536 UTF-8 bytes.
4. Choose **Import XLIFF** for the same project and target language. Preview checks every unit in the file, including those outside the current filter. New translations are selected automatically. Review each replacement against its current translation before selecting it. **Pickup on save** flags a line whose recorded take would need review if you import it. **New pickups** counts only selected lines, including any hidden by filters or pagination. Blank, unchanged, unmatched and stale units are skipped. A changed speaker, listener, cue, direction or choice destination can make a translation stale even when the words match.
5. Choose **Import drafts**. Incoming translations start as drafts, including any marked final by a translation tool. Review them before approving. To revise a stale unit, export its current text and context again.

The file ID identifies a project and language pair. Unit IDs distinguish script paragraphs, choice captions, objective titles and journal entries. Segment IDs fingerprint the source and context. These checks detect accidental mismatches. Exchange files through a trusted channel because the fingerprints do not authenticate the sender.

## Organizing a long script

In **Structure**, choose **New group** to create an act, chapter, episode, sequence, quest, conversation or folder. Choose its parent and use **Group existing items** to wrap a contiguous range. A group can contain empty groups while you plan. **Ungroup** keeps every child in place.

Drag a row onto a group to put it inside, or to the upper or lower edge to place it beside that group. **Move to** lets you search for a parent and set the exact position. The synopsis, character list, incoming and outgoing scenes, dialogue count and word count in the details panel refer to the current selection. The fraction in the status column counts final scenes in each group.

- **Read** opens the selected part. In either editor, **Read → Export** issues the entire group, including nested scenes, to Fountain, Final Draft, PDF or subtitles. The export keeps script order even when you are reading the last scene. Fountain and Final Draft keep issued numbers and omit contacts, choice notes and summaries. Subtitles skip omitted scenes. In a paged script, reopen the group if another editor changes the revision. To read across groups in a paged script, choose **File → Read**.
- **Story map** opens only the selected scenes. Follow a link across the boundary or use the path above the graph to go up a level. Use **Group view** to see the outline and [expand selected branches](#following-a-choice-across-chapters). Each connection shows the number of choices that lead to the next group. Click its row to find the original choices, see their conditions and edit one of them. The full graph, group views and individual scopes keep separate layouts.
- **Set as start** changes where **Play** begins. Moving a chapter preserves the entry scene and all choice destinations. Deleting the entry scene makes the first remaining scene the new starting point.

Projects with older section labels appear as groups of consecutive scenes. The first structural edit saves an explicit outline.

### Editing an outline as a table

Choose **Structure → Scene table**. To work on one episode, select its group in the tree first or choose it above the table. The table follows script order through nested groups. Search and status filters apply across pages. In both editors, search covers the entire script, including text beyond card previews, line directions, tags, assignees, choice rules, linked world entries and timeline events. It also finds locations and cast members without dialogue. Changes to scene details and groups affect results before you save. In a paged script, wait for the results before pasting into filtered rows. Omitted scenes are labeled and remain editable.

Click a scene name, heading, synopsis or notes cell to edit the full text above the table. The letter identifies the field and the number gives its position in the full script. The left column shows production numbers when assigned. Click that number to open the scene in **Script**. Location and cast are shown for reference.

- **Enter** commits the cell and moves down. **Shift+Enter** inserts a line break in a synopsis or note. A scene name must fit on one line.
- After typing, **Tab** commits the edit and advances to the next field. **Shift+Tab** goes back. **Escape** cancels the current edit. Leaving a valid cell commits it.
- **Paste cells** starts at the active field. Copy a rectangle from a spreadsheet and paste the tab-separated text. Choose whether the first row contains headings. Check the current group and filters. Each row updates the next matching scene, including on later pages. A blank row skips one scene. Empty cells in a populated row keep their previous values unless you clear that option. A scene name cannot be cleared.
- **Append scenes** creates new scenes at the end of the selected group, or at the end of the project under **All scenes**. Paste one title per line. To add more detail, include columns for heading, synopsis and notes in that order. Keep the same number of columns on each populated row. Blank rows are ignored. Connect new scenes in **Story map** when ready.

For either paste operation, choose **Review changes** and check the row numbers, scene names and proposed values. Use **Back** to correct the table or **Apply changes** to commit it. **Ctrl+Z** reverses the whole batch. Both operations preserve existing dialogue and choices.

### Following a choice across chapters

In **Story map**, turn on **Group view**. In the example project, two choices run from **The Call** to **The Crossing**. To see which one comes from the logbook, follow these steps.

1. Click the row leading to **The Crossing**. In **Connections**, find **The Logbook** and choose **Show both ends** on that row. The map opens just the groups needed to reveal the two scenes. A highlighted line shows the connection.
2. Select either scene name above the map to jump to that end. The pencil beside the prompt edits the selected choice, including when several choices share a name or destination. **Clear connection highlight** closes this bar.
3. Use **Expand here** on a group to replace that tile with its immediate children. Other branches stay in place in the outline. Click the parent label above any child to collapse that branch, or choose **Collapse all**. **Open** on a group takes you inside it.
4. To jump to a scene without following a choice, use **Find scene on map**. Search by heading, title, scene number, ID or parent group. The result includes the path through the outline. Picking a scene opens its ancestors within the current scope.

When you have opened a single chapter, **Cross-group links** lists choices crossing its boundary. **Show both ends** on one of these choices returns to the entire project. Each scope remembers its expanded groups on this device. The single-level view keeps its manual layout. A mixed view remembers the last arrangement you moved by hand and restores it when the same set of groups is open.

### Seeing only direct connections

Select a scene or group on the map and turn on **Direct connections**. Incoming paths appear on the left and destinations appear on the right in choice order. A neighbor that leads back to the selection appears once, with its return path. **More connections** shows how many other routes were hidden on that tile. Choose it to make that neighbor the center of the view.

Dragging tiles in this view affects only the temporary arrangement. Turn off **Direct connections** to return to the larger map. If the selection, group layout and window size stayed the same, the previous zoom and position return. Navigating and arranging the map leave the screenplay revision unchanged.

### Reviewing a screenplay before import

Choose **Projects → Import** and select a UTF-8 Fountain or Final Draft XML file. Use **Preview file** to inspect the title page, open folders and scenes, and search for a heading, speaker, line or note. The preview uses the import parser. On a hosted workspace, the file goes to your server for processing. The preview does not save a project. Choose **Import** to keep the draft or **Back** to change the file. The preview limit is 8 MiB.

For FDX, **Outline 1**, **Outline 2** and **Outline 3** open folders. A **Summary** following a folder describes that folder. After a scene heading it adds to the scene synopsis. **Note** and script notes go into scene notes. A note between a folder heading and its first scene travels with that scene. These elements stay out of the spoken text and action. If a draft has only folders, Plotema creates one editable scene in the last folder.

### Reviewing a Final Draft import

Choose **Import** or **Preview file**. If Plotema detects a conversion issue, **Import review** opens before anything is saved. The same check runs when you compare a revised FDX file. You can still import a file directly when the check finds nothing.

1. Choose a category to see examples. **XML** gives the line in the original file. A scene button opens the corresponding scene in **Script**. Switch back to **Import review** to continue.
2. Check **Text left out** for writing inside unsupported elements. Choose **Add to scene notes** on a complete excerpt to share it with your team. Your selections appear after existing notes in source order. They never become spoken lines. You can remove a selection before importing.
3. Check for omitted scenes, alternate dialogue, unattached notes, custom elements converted to action, unsupported formatting, revision marks and production data such as page locks or images. Omitted text stays out of the scene. Unattached text is never assigned to a scene automatically.
4. **Save report** downloads a text copy of the findings. It can contain private excerpts, including text you did not select. **Back** clears your selections. **Import** saves the reviewed project.

Counts include individual XML text runs. Each category shows up to 100 examples with up to 320 characters each. The report covers known conversion patterns. Keep your original FDX for production, including page layout and revision history.

### Importing a Fountain outline

Open **Projects → Import** and choose a UTF-8 `.fountain` file. Start a section with `#` on a new paragraph. Another hash opens a nested folder. A summary after a section belongs to the folder. A summary after a scene heading belongs to that scene.

```text
# Night shift

= A clerk has one hour to find the parcel.

## Left luggage

INT. STATION - NIGHT

= The last locker is empty.

A key turns.
```

Open **Structure** to rename the folders or change their type. In **Script**, select **Top-level group** to work on the whole section. Scenes before the first section stay outside the folders. A jump from `#` to `###` creates one child. Repeated titles create distinct folders. An outline can contain up to 10,000 groups in 12 levels.

**Insert script** places incoming scenes in the destination group and skips source folders and their summaries. The dialogue CSV includes each scene’s innermost section name.

### Sending an editable screenplay

Choose **File → Export** and select **Fountain** or **Final Draft**. Use **Preview file** to read back the generated text before saving it. **Back** keeps your settings. Exporting from the preview saves the file you just inspected. For pagination, use **Page preview** separately.

In FDX, an unnumbered opening with text, no heading and the default title **Scene 1** can begin directly with the writing. Set a heading or change that title to print a heading. Plotema also keeps the heading when the export needs it for numbering, a manual page break, an outline, a synopsis or branch notes.

- **Include outline headings** sends folder titles in script order. Headings return as folders, including empty ones. FDX supports three levels. Use Fountain for deeper outlines.
- **Include scene synopses** adds descriptions under the scene headings. With outline headings selected, the summaries option also sends any folder summaries.
- **Include choices and rules as notes** is on by default. Turn it off to withhold branch labels, destinations and logic. Choices in a screenplay are text only.
- Private scene notes stay in the project. Outline headings, summaries and contact details are off by default. Check the title page for any other details you want to withhold.

A screenplay section continues until another heading of the same or a higher rank. For example, a scene placed directly in an act after its last sequence would move into that sequence. Plotema leaves the headings option unavailable for such layouts. You can still export the script. Keep a portable project or JSON to preserve group types, exact structure and playable choices.

## Reading a manuscript

Choose **View → Read** in the Full editor or **File → Read** in a paged script. Select **Entire script**, a group or **Custom range**. The first and last scenes are included. Filter the outline by scene title, number, heading or section. Selecting a result moves your reading position and keeps the chosen range. **Edit** opens the selected scene.

The paged reader loads neighboring scenes as you scroll. **Export** uses the entire selected range at the saved revision, including scenes you have yet to open. Choose Fountain, Final Draft, PDF or subtitles. To print, use **Page preview** with **Ctrl+P** or **Cmd+P**, then **Save PDF**. The browser's own print menu cannot assemble unloaded scenes. If another writer saves changes, reopen the reader to work from the latest revision.

## Rehearsing a script or a played path

Choose **View → Read** in the Full editor or **File → Read** in a paged script. Select the manuscript, a group or a custom range and open **Table read**. Blank paragraphs and omitted scenes are skipped.

To follow a branch, play from a scene and take the decisions you want to test. Choose **Read** in the Full player or **Read · Path** in the paged script player. The outline lists visits in play order, including returns to the same scene. Open **Table read** to rehearse from a visit or **Export** to hand off the path. The path uses visit order in place of issued scene numbers. Close the reader to resume the same decision. **Show in script** opens the original paragraph for editing.

A paged rehearsal starts at your reading position. It indexes roles and cue durations across the selection, then loads each scene as you reach it. **My next line** can jump directly to a later scene. Changing narration or language keeps your place by scene and paragraph. If another writer saves, loading a new scene or changing settings requires the latest script. Reopen the rehearsal to use the new revision.

In **The Last Signal**, turn off **Action**, open **Voices** and select the microphone beside Mara Vale. Go back to **Playback**, choose a local voice if available and press **Play**. After Eli calls North Point, playback waits for you. Try Mara's reply, then choose **Show my line** to check it. **Continue** takes you to the next cue. Turn off **Hide my lines** to keep your part visible. The cross beside the role returns you to listening to everyone.

- **Playback** lets you choose which elements the narrator reads and whether to loop a scene or pause at the next scene. **Silent timing** advances using the durations from **Timing**, including any estimates. The displayed total is the sum of cue durations at the selected speed. A table read goes through one paragraph at a time, including dual dialogue. Use **Timing** for gaps, overlaps and precise synchronization.
- Choose **Default voice** to hear speech. **Voices** assigns a different voice to a character or narrator. Use the speaker icon to hear a character's name or the project title for the narrator. Plotema offers only voices the browser or desktop webview identifies as local. Availability depends on your device. A missing voice stops playback so you can select another voice or use silent timing. The selections last until you leave the table read.
- **Text language** uses available dialogue translations, including drafts, and marks missing lines with **Source text**. The narrator still reads the original stage directions.
- **Play linked audio first** shows how many cues have audio in the selected language. In the source language, playback starts at the assigned offset and lasts up to the cue duration. In a translated read, Plotema plays the entire linked take for a final translation marked **Recorded** in that exact language. A `pt-BR` take plays only for `pt-BR`. The time estimate stays based on the script.
- A draft, a requested pickup or a missing translation uses the selected local voice or silent timing. Source recordings stay off throughout a translated read. Turn off **Play linked audio first** to hear a rewrite with the selected voice.
- Click a paragraph to start there. With the script area focused, press **Space** to play, pause or continue, **Left / Right** to step between cues, **Shift+Left / Right** for your previous or next line and **Enter** to reveal it. Resuming a paused cue starts that cue again. Use the slider to jump through the reading or **Scenes** to find a visit by name or number.
- **Back** returns to the current visit in Read. **Show in script** opens the original paragraph for editing. A rehearsal leaves the script, recordings and history unchanged.

## Preparing a screenplay

In the Full editor or the paged reader, choose **File → Screenplay setup**. Give a scene a production number such as `010A`. **Fill gaps** keeps existing numbers and assigns the rest. The editor marks assigned numbers with `#` so they remain distinct from row positions as scenes move. **Renumber all** changes labels across the entire script, including rows hidden by a search. Review the changes, then save them together. A scene marked **Omitted** keeps its number and original text in the project. Its screenplay heading becomes `OMITTED` and its contents stay out of the screenplay. Playback, discussion, recording, CSV and project backups still use the original scene.

When importing Fountain or FDX, Plotema skips the contents of scenes with the numbered heading `OMITTED`. If an active scene would export with that heading, rename it before exporting. Check the scene title if the heading is blank. This also applies to automatically numbered reading copies. In Fountain, move notes starting with `[[` and comments starting with `/*` out of the heading or use FDX to keep those characters.

Use **Start on new page** on a scene or **Insert page break** in a paragraph's actions. Automatic breaks can change after edits. Page numbers are calculated for the current selection and paper size each time.

The **Title page** tab holds credits, authors, source, draft date, contact and notes. Anyone with project access can read these fields. The contact is excluded by default from PDF, Fountain and FDX output in the editor. Choose **Include contact details** for an individual export. Project backups include every field.

Open **File → Page preview** with **Ctrl+P** or **Cmd+P**. In the paged reader, use **From scene** and **To scene** to look up both ends of a selection by number, title or heading. Use a smaller selection if the entire script exceeds the limit of 2,000 pages, 125,000 lines or 12 MiB of printed text. A new selection starts its own page count and keeps issued scene numbers. In either editor, **Read → Page preview** supports a group or range. The Full editor also supports a playback path. Choose Letter or A4, then check **All pages**, **Title page only** or a **Page range** such as `1–3, 5`. A range uses script pages only and preserves their printed numbers. Select a scene in the preview outline, then use the pencil to open that scene in the editor. Use **Save PDF** for a searchable copy with scene bookmarks. If the embedded fonts cannot represent a character, print from a browser with a compatible local font.

### Updating dialogue from spreadsheet cells

1. In **Dialogue**, filter or check the lines you want to update. With nothing checked, Plotema uses every matching line across all pages. Omitted scenes are excluded. For translated text, first choose the target language in **Translation**.
2. Choose **Paste rows** and paste the cells from your spreadsheet. Keep IDs as text so leading zeros survive. By default column A holds the exact line ID and B holds the text or translation. If the ID is in another column, choose **Line ID** there to swap the two assignments. Map the other columns to text, direction, translation, assignee, tags or **Excluded**. Mark the first row as headings if needed.
3. If you have no IDs, check the destination lines first, then choose **Use selected rows in grid order**. This option requires one row per checked line, in the current sort order, with no omitted scenes selected. A blank row occupies one position. Verify the speakers and scenes in the preview because a different sort order can send text to the wrong line.
4. Choose **Compare changes** or press Ctrl/⌘ + Enter. Blank cells keep existing values. A duplicate or out-of-scope ID stops the comparison. Correct the indicated row and compare again. In the browser, comparison sends all pasted cells to your server, including excluded columns. Remove private columns before pasting.
5. Review the original and proposed values together. Search by line ID, scene, speaker or wording. **Select all matches** affects every matching page and leaves other selections alone. Each check includes the entire row. **Apply selected edits** saves the checked rows together. Use **Undo** to reverse the batch.

Changed translations become drafts. Editing source text or direction flags approved wording for review and recorded lines for a pickup. If someone saves a newer revision, choose **Back**, copy your input, reopen the latest revision and compare again.

Use up to 20,000 destination lines, 12 columns including the ID and 4 MiB of tab-separated text per batch. The project must still fit within 8 MiB. For a new project use **Import → Paste table**. For edits returned against an earlier revision, use **Excel review** to check changes in context.

### Reviewing dialogue and direction in Excel

1. Open **Dialogue** and choose **Excel review** in the toolbar. Both editors let you send selected lines, filtered results, all dialogue or the open scene. Narrow the scope to a speaker if needed. The full editor also offers **File → Excel review**. The export follows the grid order across pages. Check the line and scene counts before sharing the workbook.
2. On the **Dialogue** sheet, type proposed dialogue in **F · New text** and performance notes in **H · New direction**. Use literal text. Leave a cell empty to keep the current value. Keep the header, reference columns, line IDs and review keys intact. Sort entire rows together. Sorting only the proposals can attach them to the wrong lines and cannot be detected reliably.
3. Clear filters, unhide rows and save as XLSX. In the same project, open **Excel review → Review returned edits**, choose the file and click **Compare changes**. Plotema compares the workbook against its original saved revision, even if the project has since switched between the full editor and paged script. Plotema checks visible rows on the Dialogue sheet. Missing rows leave the script intact. A changed reference makes that row unavailable. Duplicate IDs or invalid keys prevent comparison.
4. Search by cell address, line ID, speaker, scene or wording. Filter by column or status. You can accept a direction and leave the dialogue untouched. **Select ready edits** adds eligible results across the filtered pages. Check changes to the current script and its context one cell at a time.
5. **Review selection** shows every selected cell, including those outside the current filter. **Apply selected edits** creates one revision. Review affected approvals, translations and recording pickups. In the full editor, **Undo** reverts the batch. In a paged script, restoring a previous revision affects the entire script. If someone saved during the review, **Load latest and compare** clears your selection and compares the same file again. In the full editor this also clears local undo history.

The workbook includes source lines, directions, scene titles, speaker and listener names, line IDs and review keys. Omitted scenes, profiles, translations, private notes and media stay in the workspace. On a hosted workspace, the whole returned file goes to the server, including other sheets.

Use smaller batches if the workbook exceeds 8 MiB, 20,000 lines or the XML or comparison limits. Formulas and numeric cells cannot supply replacements. To clear a direction, edit it in Plotema. To start a new project from an ordinary spreadsheet, use **Projects → Import**.

### Reviewing wording in Word

1. Open **File → Word review** in a project you can edit. Choose **Screenplay** or **Prose manuscript** under **Document layout**. Select the whole work, a chapter, the current scene or an inclusive range by outline position. Choose A4 or US Letter and save the DOCX. Share it yourself.
2. Ask the reader to edit inside each paragraph and keep the title, bookmarks and paragraph breaks intact. They can turn on Track Changes and add comments to words within a single paragraph.
3. In the same project, open **Review returned edits**, choose the returned DOCX and click **Compare wording**. Plotema reads the final wording of tracked insertions and deletions. It compares each linked paragraph with the exported revision and the current draft. The original revision must still exist in this workspace.
4. Search the versions by text, scene or speaker. Select a result and use the up and down arrows to move between edits. **Select ready edits** adds all eligible matches across pages and keeps previous selections. **Clear selection** clears the entire batch. Nothing is selected initially.
5. Check competing changes one at a time. A change to a speaker, listener, scene or direction can affect how an unchanged line reads. Changes to the document's cues, headings or paragraph order require individual confirmation throughout the copy. Missing links, removed lines, empty replacements and unsupported edits cannot overwrite script text.
6. Choose **Review selection** to see all selected paragraphs, then **Apply selected edits**. Changes keep the existing line IDs and create one revision. Review affected approvals, translations and recording pickups. Use **Undo** in the script to revert the batch. If another writer saved first, **Load latest and compare** clears local undo history and the selection before comparing again.

Both layouts include the project title, revision, speaker names and paragraphs in outline order. Paired speeches appear in sequence. Choices, notes, profile fields, contact details, translations and media stay in the workspace.

**Screenplay** includes scene numbers and headings. Omitted scenes retain only their number and an omission label.

**Prose manuscript** uses double-spaced paragraphs with first-line indents. Start with the **Novel** template or group scenes into chapters in the outline. Write narrative paragraphs as **Action**. Check the chapter list and paragraph count before saving. The outermost chapter titles appear as navigable Word headings. Later chapters start on a new page. A centered `#` marks a scene break within a chapter. Empty and omitted scenes, working titles and scene headings stay out of the manuscript. Selecting a chapter includes its nested scenes. When a paragraph changes chapters or its chapter is renamed in Plotema, review its returned edits and comments individually.

Resolve new, split, moved or merged paragraphs in the editor. Formatting stays in Word. Use a smaller range for large scripts. A review file can be up to 8 MiB, with up to 32 MiB of main document XML and a 16 MiB comparison report.

### Bringing Word comments into the project

In **File → Word review → Review returned edits**, compare the DOCX and choose **Review Word comments**. This option also works when the reader made no wording changes.

1. Search for a name, comment, reply or quote. Select a discussion to see its messages beside the current passage. A highlighted span shows precisely where the discussion will attach. A point comment attaches to the whole paragraph.
2. **Select ready comments** adds matching discussions across all pages. Check changed passages and context individually. When the wording differs, a quote must still occur exactly once in the same paragraph. Comments marked resolved in Word need individual confirmation and arrive resolved.
3. Choose **Review selection**. Check the names and messages before sharing them with everyone who has project access. On desktop or with a shared password, supply your display name. **Import comments** records the importing identity separately from each unverified name in the file. The timestamp is the import time.
4. Choose **Compare wording** to resume reviewing edits. The two selections are independent. If no other selection is pending, **Comments** with the thread number opens that discussion directly. Later, use **Comments → Filter → Word comments** in the editor.

Only comments on a single linked script paragraph can be imported. Review comments on headings, speaker names, deleted paragraphs, ambiguous quotes and unsupported content in Word. A thread stays together with its replies. A damaged comments part can prevent importing comments while still allowing wording review. Each copy can contain up to 5,000 messages including replies. Use a smaller range for heavily annotated scripts.

Importing comments leaves script revisions and approvals intact. **Undo** in the script does not remove discussions. Importing the same discussion from the same copy again preserves the existing thread, even if Word renumbered it. Later replies added in Word stay in the document. Changing the original comment or its range can produce a new discussion. Use **Comments** for follow-up replies.

### Issuing pages to cast and crew

**File → Script editions** opens the same archive in the Full editor and in a Paged script. When a project grows, continue the existing page sequence. Returning to the Full editor keeps every issued edition. Reprinting an earlier edition uses its saved pages, scene labels and cast, even if the script has changed since then.

The archive uses the whole screenplay. For a script beyond the print limits of 2,000 pages, 125,000 lines or 12 MiB of printed text, use **Page preview** to print a scene range separately. A range print does not replace an issued edition.

1. Open **File → Script editions → New edition**. Choose a name, color, date and paper settings. Review the saved script, then click **Issue edition** to archive the layout. The editor keeps the working script editable. Each edition covers the entire saved script and excludes the title page contact field. Nothing is sent automatically.
2. After rewriting, choose **Continue page sequence**. Extra pages receive labels such as `1A`. An empty slot keeps its number and reads `PAGE OMITTED`. Unchanged pages retain their earlier issue stamps. Use **Compare pages** to check a page against the previous edition. Asterisks mark changes in the printed lines.
3. Choose **Changed pages** for a replacement packet, or **By page label** for a selection such as `1, 1A–3, 5`. **Save selected PDF**, **Print** and **Page list CSV** use that selection. The CSV identifies each sheet by its printed label, issue, color, date and scene numbers.
4. To change paper settings or renumber the script from page one, start a **New page sequence**. Previous editions remain available.

Page locks follow surviving scenes and paragraphs in script order. Check the preview after moving scenes or replacing an entire passage, since earlier page boundaries can shift. If another editor saves the script or issues a copy during preview, reopen the current saved script before issuing.

The archive lives in the workspace database. Back up the database to keep issued layouts. Exchanging a project file transfers the script without its edition archive. Keep a copy of the exported PDF when you need the exact original file.

### Updating a recipient’s copy

Open **File → Script editions**, select the edition you want to deliver and choose **Replacement pages**. Under **Recipient’s copy**, select the last issue the recipient received. You can skip several issues within the same locked page sequence. Choose **First copy** for someone joining the production or switching to a new sequence.

Choose **Complete script**, **Speaking roles** or **Scenes**. For roles and scenes, select one or more entries. A page appears once if any selected role speaks on it or any selected scene appears on it. The same selection applies to both editions. If someone previously received a different selection, check their existing pages separately. Changing the edition or filter type clears your picks.

| Instruction | What to do with the page |
| --- | --- |
| Insert | Add the new sheet in label order, including any lettered pages. |
| Replace | Swap the old sheet for the current one. Use **Compare pages** to read both. |
| Withdraw | Remove the old sheet. The preview shows the recipient’s copy. |
| Keep | Leave the sheet in place. **Show retained pages** lets you check its stamp. |

For example, someone with issue 1 needs a sheet revised in issue 2 even if issue 3 left it untouched. The comparison shows the printed stamp on each sheet. Asterisks still reflect the issue that printed the sheet.

**Save selected PDF** and **Print** include only inserts and replacements. **Change list CSV** includes all instructions and stamp numbers without script text. You can save the list even when the only task is to withdraw old pages. Nothing is sent to recipients automatically.

**Check the whole sheet before sharing it.** A page can include other scenes and other actors’ dialogue. For selected excerpts use **Characters → Actor sides**.

## Renaming a character

Open **Edit → Rename character** from a dialogue line to start with its speaker, or choose **Rename character** on a profile in **Characters**. Enter the **New display name**. For a credit change alone, choose **Change linked credits only**. Speaker labels and cast lists follow the same character ID. Actor, speaker and listener assignments stay intact.

1. Select **Keep the old name as an alias** if you still use it for speaker lookup. Use **Add spelling** for short forms or nicknames. For example, enter `LEA VALE` for the credit, set **Replace with** beside `Mara Vale` to `Lea Vale` for prose and add `Mara` → `Lea`. Leave a replacement blank to check that spelling without changing it. You can review up to 24 spellings, each up to 256 UTF-8 bytes.
2. Choose **Find mentions**. The longest spelling at a given position wins, and replacements are never searched again. Turn off **Whole words** for names embedded in unspaced text. You can also keep the display name and check an old nickname.
3. Check shared names and aliases in context. Filter by spelling, scene, speaker or text. **Select filtered matches** covers all matching pages. Check **Selected only** before choosing **Review changes**. Translations are read-only.
4. Compare **Before** and **After**, then **Apply changes** to save one revision. **Undo** reverses the rename and wording edits together.

Replacement text inherits emphasis shared by the entire match. Changing dialogue, direction or the immediately preceding parenthetical can send final lines and translations back to **In review** and recorded lines to **Pickup**. Check affected translations in **Localization** and tagged passages in **Breakdown**. Existing tags retain their original quotes. Previously issued recording packets and review documents can still show the old name.

## Planning a location across floors

Open **Locations**. Select a location, then use **New floor** beside **Floors** to add a plan. A floor can represent a room, a deck, or an earlier version of a set. Start on the grid or choose an image in the location inspector. In **Assets**, the uses of a shared image open each plan separately.

1. Choose **Attach** to find an existing scene, or select a scene already on this floor and choose **Place scene**. Pick a position. Moving a scene from a different plan asks for confirmation. **Unplaced scenes** finds scenes assigned to this floor that still need a pin.
2. Use **Spot** to mark a prop, **Path** to trace movement, or **Zone** to outline an area. Pick successive points and choose **Finish** for a path or zone. Plotema closes the zone for you. Add a name, notes, a color and an optional link to a character, scene, location or world entry. Drawing a route leaves the script and its choices unchanged.
3. Choose **Edit points** to drag a vertex. Turn on **Move all points together** to shift the whole drawing. **Snap to grid** aligns pointer placements with the grid. For precise placement use **Coordinates (%)**. X increases from the left and Y from the top. While drawing a new path or zone, Undo removes the last point. Escape cancels the draft.
4. Drag empty space to pan. With the map focused, use the arrows to pan, **+** and **−** to zoom, **0** to fit the plan and Enter to place a point at the center while drawing. **Map layers** controls labels, scene pins, story connections and each kind of drawing.
5. Check **Story connections → Floor transitions** for choices that leave or enter this floor. Follow an endpoint to inspect the other side. Dashed connections indicate conditional choices. The list includes choices with unplaced endpoints.
6. On busy plans the map limits the number of items drawn together. Search **Scenes** or **Map annotations** below the map to find and focus an item, even if it overlaps another one. Project search also finds names and notes across floors.

Changing or removing a background keeps the positions. Check alignment after switching images. Deleting a floor moves its drawings to the main floor with their coordinates and links. Its scenes return to the main floor without pins. Deleting the location removes its plans and drawings and detaches its scenes. Use an editable project export to carry these plans to another workspace. Include the media in a portable project when sharing images.

### Sharing location plans

Open **Location plans** from the toolbar beside the floor name or from **More actions**. The first preview uses the current floor of the saved revision. It shows the full drawing regardless of your zoom, pan or layer visibility in the editor.

1. Choose **A4** or **US Letter** in landscape orientation. To enlarge the drawing, enable **Full-page maps**. The numbered key then starts on the next sheet.
2. Select the floors and the kinds of items to include. **Select items** lets you search by label, floor or type and toggle individual records. **Select all matches** applies to all matching pages. Check the preview after changing the selection. The limit is 250 items per floor and 2,000 overall. Clear a layer and add just the items you need from the list to reduce a large selection.
3. Enable **Background images**, **Story connections**, **Linked names** or **Annotation notes** as needed. Each starts off. A background can itself contain labels or other identifying details. Inspect it before sharing. Omitted scenes stay out of plans. Names of linked characters or world entries can reveal information even without their descriptions.
4. Square numbers identify scenes. Rounded numbers identify annotations. These numbers belong to this selection. The key also gives the scene number from the script. Grid references run from A1 at the upper left to H6 at the lower right. A path uses its first point. An unplaced scene has a key entry without a pin.
5. With **Story connections** enabled, an arrow in the key lists the destination numbers, including those on other selected floors. An asterisk marks a conditional choice. Lines connect pins on the same floor. Only choices with both endpoints selected are included. Duplicate connections with the same condition status appear once.

Use **Page Up** and **Page Down** to check the sheets. **Save SVG** saves the current sheet, including a continuation sheet if selected. **Save HTML** produces one self-contained, searchable file with every sheet and no external dependencies. Open it in a browser to print or save as PDF. **Print / PDF** is also available directly in supported browsers and on Windows. The print dialog controls the final destination.

Before saving or printing, Plotema checks your access and the project revision again. If someone saved a newer version, refresh the script in the preview and make a fresh selection. This does not replace the script open in your editor.

## Updating shared artwork, audio and documents

Open **Assets** to browse thumbnails, search by file name, description, ID or linked text, or use the filter to find images, audio, documents, unused files or references of a particular type. **Used in** opens the relevant record, floor, panel or timed line. Each use of a sound in the same scene has its own row. A portrait and the same image attached to that character count as one record.

For a character brief, open **Characters** and select the profile. Use **Add files** under **Profile** in the full editor or **Assets** in the paged editor. Choose a PDF or UTF-8 plain text file up to 6 MiB. Select **Download document** to retrieve the original. Plotema never embeds the document in the editor. Only open files from sources you trust.

**Detach** removes a link from that profile. Use **Choose from library** to link the file again. A portable project includes the documents and their contents. Review private material before sharing it.

To add the same reference to multiple places, select a file and choose **Attach to records**. Search for characters, scenes, locations and world entries. Check the records and choose **Attach**. Records already using the file are excluded. Existing portraits, maps and covers stay in place.

To update only part of a project, for example two storyboard frames that share a photograph with a character profile, use **Replace references**.

1. Choose a library file or **Choose file** to preview a local replacement. The replacement must be in the same category as the original file. PDF and plain text are both documents. The local preview stays on this device until confirmation. Plotema reuses an existing library file if the content matches.
2. Filter by **Storyboard** and select the two panels. **Select all matches** includes results on other pages. Changing filters preserves the selection. Choose **Selected only** to inspect the full list before applying it.
3. Choose **Replace selected**. The two panels now use the replacement. Unchecked references, including the character's portrait, still use the original. Both files stay in the project. **Undo** reverses the entire edit, including the addition of a new file to the library.

On a selected character, world entry or location, an original used as both an attachment and a portrait, cover or base map changes in both places. If both files were already attached, the earlier slot is retained. Other floors keep their own references. Check pins and drawings after replacing a map because the geometry stays fixed.

For an audio cue, compare the offset and duration. Plotema preserves both. When the replacement's length is known, a warning identifies offsets past the end or a manually timed cue that runs beyond it. Automatic durations still need a listening pass. For supported studio WAV files already in the library, the comparison includes a waveform and duration even on devices where playback is unavailable. Local previews depend on the device's media decoder. Changing timing links leaves the recording session and its takes intact.

## Tracking an object through a story

A passenger can board a train by two routes. At the gate the conductor takes a pass. Only the longer route visits the ticket office. To check this handoff, create a **Boarding pass** entry in **World**, then open **Tools → World continuity**.

1. Choose **New track**. Name it **Custody**, add **At the office**, **With the passenger** and **Collected**, then set the initial state to **At the office**. A state can link to a character, location or another world entry and carry a reference image. Use a second track for an independent property such as wear.
2. In the script, select the pickup paragraph and choose **World at this line**. When writing along a path, the inspector opens on the active visit. Choose **Compare** to check how the object arrived here in script order. Add an event that changes the state to **With the passenger**. At the gate, set **Expected state** to **With the passenger** and **Next state** to **Collected**. Events on the same paragraph run in the displayed order. A check alone leaves the state untouched. An explicit next state applies even when the check fails.
3. Compare **Script order** with **Playable paths**. Script order visits each included scene once. Playable paths start at the story entry, follow available choices and account for repeat visits. Select the gate event to compare a **Conflicting path** with a **Supporting path**. Open the last change to check the pickup in context, or use **Replay this path → Inspect world** to inspect states on that visit.
4. To fix the story, add a pickup to the shortcut or change the scene so the pass is optional. Review **Needs attention** again. If a check stopped early, retry that track before drawing conclusions. A missing example on an incomplete check leaves that outcome unknown.

Plotema checks the events you mark. It does not infer handoffs from prose. Moving a paragraph keeps its events attached. Removing it leaves the events available to reattach. Remove the tracks before deleting their owning entry. **Export continuity** includes the tracks matching the filters, identifiers, labels, check results and indicators for available examples. Script paragraphs, notes and images are omitted. Review the labels before sharing the file.

## Reusing a world across episodes

Open the destination project and choose **Tools → World library**. The same command is available in **World** and **Locations**. Choose another active project you can edit in this workspace. The source stays unchanged. A copy has its own identity and can develop independently in a sequel, alternate timeline or adaptation.

1. Choose **Entries**, **Locations** or **Templates**. Inspect a record by name and check the ones to include. Search matches across pages. Filter entries by template to narrow a large collection. **Check names** shows conflicts in the current group.
2. Selecting an entry includes its template. A new template contains the whole schema, including unused fields and list items. To reuse a local template, choose **Match fields → Match existing**. Check the proposed matches and adjust or skip fields. The choices apply to every selected entry in that template. Text and long text are compatible. List values need a unique matching label in each list.
3. Give a new record a distinct name or match a specific existing record. Existing entries must use the matched template. A new copy starts with its text and compatible values selected. On existing records, select each replacement or use **Fill empty fields**. Zero and off are values. Aliases and tags replace their respective fields as a whole. A blank source field never clears a local value.
4. Choose covers, attachments and maps explicitly. Files include their descriptions. Existing attachments remain. When replacing a map, check the scene pins on the new image. Their coordinates stay fixed.
5. For linked entries and locations, include both records and check the link, or choose an existing local target. Links to characters, scenes, storylines and variables always need an explicit local target. Changing a match clears affected selections. The operation never copies a linked scene or imports its script.
6. **Preview** lists the proposed changes. **Save to project** creates one revision. New entries start as drafts. Changes to final entries return them to review. **Undo** reverses the transfer in the active project. Earlier revisions can retain the copied data. Anyone with access to this project may see it.

With **Remember matches on this device** enabled, the device stores up to ten sets of IDs and revision numbers for the destination and current account. Use **Compare again** to see the previous source, current source and local values together. **Source changes** filters the list to changed and new source records. Matched records start with no overwrites selected. Missing matches are counted and skipped. The previous source is the snapshot at transfer time, including fields you chose to leave local. **Forget match** removes a saved comparison from this device. It leaves project data intact.

A transfer can include 256 templates, 500 entries, 500 locations, 5,000 links and 128 MiB of distinct original files. The resulting project must still fit its normal limits. If either project changes before saving, reopen the library and review the current versions.

## Reusing a cast in another project

Open the destination episode, book or game. In **Characters**, choose **Copy cast** and pick an active project in this workspace. You need permission to edit both projects. Copied profiles are independent. Changing a character in one episode leaves other episodes intact.

1. Select the characters to include. **Select matches** includes all matching pages. **Selected only** shows your choices. Use **Check names** to find conflicts. Give a new role its own name or explicitly confirm that two people share a name.
2. To update a recurring role, choose **Use existing character**. Check the portrait, role and ID before choosing a match. Existing characters keep their local names, dialogue and scene links. Choose which values to replace. For example, copy a returning character’s pronunciation and portrait while keeping the new episode’s occupation and age.
3. **Choose fields in bulk** applies across selected characters, including those hidden by search. It skips filled fields on existing characters. Choose actors, private notes, custom fields and attachments on individual profiles. A custom field with the same name replaces the local value. Resolve repeated field names first.
4. **Relationships** shows connections between selected people. Choose which to copy. Each keeps its direction, label, description and tone. The history of changes tied to scenes stays in the source. Changing either endpoint clears that selection.
5. Choose **Review changes** and check every page. **Save to project** creates one revision. **Undo** restores the previous cast. If a project changes before saving, reopen the latest version and review the selection again.

Copied files include their original bytes, embedded metadata, filenames and descriptions. People with access to the destination can see the copied material according to their permissions. Earlier revisions can retain it after undo. One transfer can include up to 500 characters, 500 relationships and 128 MiB of distinct original files. The destination must still fit the 8 MiB project limit, which excludes file bytes.

## Reconciling imported characters

A script may credit the same role as `Dana Vale`, `Dana (O.S.)` and `Station 14`. To change a single record's name and review mentions in the script, [rename the character](#renaming-a-character). If only a few lines have the wrong speaker, use **F2** on each line in **Script** to choose the right speaker. A merge treats the selected records as one identity across the whole project.

1. Open the character to keep and choose **Merge characters** below the roster. To look for repeated names and aliases throughout the project, open **Cast breakdown → Merge characters**. **Entire cast** lets you start from a different character.
2. Select up to 100 additional records. Compare IDs, actor credits and line counts. Use **Keep instead** to change the surviving identity. Name matches, short names, delivery cues and similar spellings are suggestions. Roles may share an actor or a name for story reasons.
3. Choose between conflicting profile values. **Use values from** fills the decisions that a particular record can supply. Check the remaining fields individually. Assets and custom fields from the selected records are combined. Other portraits stay available in the media list.
4. Review the merged profile and the affected records. **Affected lines** shows the old and new speaker and listener for each changed paragraph. Check any relationships, turns, knowledge transfers, listener assignments or link labels that will disappear. The editor asks for confirmation before removing them. A former display name containing an alias separator is also flagged and excluded from the alias list.
5. Confirm **Merge characters** to save one revision. **Undo** restores the previous records. If another writer saves first, reopen the latest version and review the merge again.

The retained character keeps its ID, name and color. The editor redirects cast lists, dialogue assignments, shots, chronology events, objectives, relationships, knowledge and world links. Other names become aliases where possible. Names inside action, dialogue, notes and other prose remain as written. Check actor briefs for unintended reveals.

Affected final lines and approved translations return to review. Recorded lines become pickups. Existing clips stay linked and can still play. Issued scripts and recording sessions keep their original identities. Check saved filters and personal bookmarks for references to retired IDs.

### Recovering a recording draft

In **Recording**, open a draft whose original speaker is missing. Compare the number of matching reads before choosing a replacement. Review any lines assigned to a different character and repair missing cues. **Reassign speaker** retains the read IDs, variants, direction, time slots, public role and brief. Use **Save draft** to confirm the new speaker. The issued session stays unchanged.

## Building a world

Open **World** to keep a project database of objects, organizations, events or other concepts. **New template** can start from a preset or a blank form. Add short text, long text, integer, switch and list fields. Names and list labels can change without rewriting entries. Clear any values that use a field or list option before removing it.

- Select a template to compare its entries side by side. **New entry** creates a record. In the inspector, add a description, comma-separated aliases, tags and typed values. The **Assets** tab accepts images, audio and documents from the project library or local files.
- Under **Links**, choose **Add link** to connect an entry to another entry, a character, scene, location, storyline or variable. Give the relationship a label. **Connections** shows the incoming and outgoing links. Click a name to open the record, or edit the relationship from either end. Deleting a record detaches its links.
- **Mentions in the script** suggests unlinked scenes by matching the entry name and aliases. Open a result to check the passage. Use the plus button to confirm a scene link. Editing the text never changes a confirmed link.
- In the sample, select **Bus fare**. Follow the connection to **Mara’s coat**, then return to the coins and review the suggested mention in **A Familiar Voice**.

Use the checkboxes to select entries across pages. **Select all results** includes every row matching the current filters. Changing a filter clears the selection. Change the status or add or remove a tag in one undoable step.

Use **Export selection** for the marked entries or **Export table** for all filtered rows in their current sort order. The table includes internal notes, fields and relationships. Review it before sharing. World data is stored in JSON and portable project bundles. It is omitted from screenplay and dialogue exports.

## Breaking down a script for production

In a paged script, open **Breakdown** from the reader or use **Tag passage** in **Edit scene**. If the scene has unsaved changes, save it when prompted so the tag points to the exact words you selected. The scene sheet shows existing requirements in context. Save any changes to the breakdown and use the back arrow to resume writing at your selection. **Show passage** opens the tagged words in the editor.

You can search, compare revisions and prepare a handoff without switching editors. Changes to the breakdown stay in the draft until you choose **Save**. **Changes** compares saved revisions, including revisions made before the project grew.

1. In **The Last Signal**, press **Ctrl+G** and search for **Bus fare coins**. **Breakdown → Elements** shows the prop, its owner and the scenes that need it. Follow the linked **World** record for the story context. Use **Show in scene sheet** to see a tag alongside other requirements.
2. Select words in one script paragraph and press **Ctrl+Alt+T** (⌘+Option+T on macOS). Choose an existing element or create one with a category such as Costume, Sound or Animation. Set the quantity needed in this scene. In **Scene sheets**, use **Add scene requirement** for work that the text never mentions.
3. In **Elements**, select an item and choose **Find mentions**. Search by its name and linked record aliases or enter a phrase. Mark the passages you want and choose **Tag selected passages**. Each new tag starts at one unit. Undo removes the batch in one step.
4. After a rewrite, open **Check tags**. Compare the original words with the current script. Confirm a unique new position or use **Reattach tag** to select a replacement passage or a whole scene. Check tags with multiple matches or a removed source before handing off the work.

**Peak quantity** is the highest quantity requested within the current scope. If two passages each call for three coins, the peak remains three. Set the required total on a tag when the scene needs more.

Filter by name, owner, category, status, scene or outline group. Omitted scenes are excluded unless you enable **Include omitted scenes**. Select elements across pages to update their owner or status together. Changing the filters clears the selection.

**Export breakdown** creates a CSV with one row per tag or printable HTML grouped by scene and category. In **Elements**, the export covers marked elements or all filtered results when nothing is marked. **Check tags** exports just the unresolved results. **Scene sheets** always exports the entire open scene, even if it is omitted. Owners and status are included. Notes and script excerpts require separate opt-ins.

A project supports 5,000 elements and 30,000 tags. Keep a passage within 4,096 UTF-8 bytes. Narrow the search when **Find mentions** reaches 1,000 matches.

### Sending changes to a production department

1. Name a saved revision in **Version history** before handing off the breakdown. After a rewrite, wait for **Saved**, then open **Breakdown → Changes**. The comparison starts with the latest earlier checkpoint and the open revision. Without a checkpoint it uses the preceding save. You can choose any two saved revisions in the project.
2. Search by element, scene, location or owner. **Category** and **Owner** match either side of a handoff. When using both filters, the two values must occur together in at least one version. In a narrow window use **Show filters** beside the search field.
3. Open a row to compare the two scene requirements. **Needs review** lists changed requirements with unresolved tags in the later revision. When that revision is open, **Show passage** takes you to a surviving paragraph and **Show in scene sheet** opens the current scene. Use **Check tags** to find all unresolved tags, including ones unaffected by this rewrite.
4. Choose **Export changes** to create a printable HTML brief or a CSV. By default the export includes every match across all pages. Mark individual rows to narrow the handoff. Changing the filters or revisions clears the marks. Check both sides before sharing. The report includes owners, scene headings, locations, linked record names and status. Changes to notes are flagged without including the notes or script excerpts.

Each row represents one element in one scene. Moving the last tag from one scene to another can remove one requirement and add a second. Omitting a scene releases its requirements. Reinstating it brings them back. Renumbering a scene keeps the two sides together. An element without a tag in either version stays out of the report.

Compare individual tags when the peak stays the same. If one tag changes from two coats to four and another still requests five, the scene still needs five. The CSV records each tag as `tag ID:paragraph:quantity:state` with `|` between tags. The paragraph is blank for a whole-scene tag or a missing paragraph. The comparison leaves both revisions untouched.

## Writing and testing a branch

1. Open **Variables** and add an integer named Trust with a minimum of 0, maximum of 5 and initial value of 0. Use a switch for facts such as whether a door is open. Use a list for named alternatives such as the source of a clue.
2. Edit a choice in the script or story map. Under **Effects**, add 2 to Trust. In a later scene, make one response require Trust of at least 2. Choose whether all conditions or any one of them must hold. An existing flag requirement must also hold.
3. Press **Play**, open **Inspect path** and take the first choice. Check the last change and compare the required and actual values of any unavailable responses. Select an earlier step to rewind. **Initial values** lets you try a different starting state for this run. **Restore defaults** resets the form. **Apply and restart** replays from the same starting scene with the selected values.
4. Return to **Variables** to find every use of Trust. Open a scene or edit its choice directly. Rename the variable without breaking its references. Remove those references before deleting the variable or changing its type.

An addition stops at the variable's minimum or maximum. Each choice can change a given variable once. The sample project uses Trust, Evidence and Lamp lit on two routes through the lighthouse. A new project starts without any declarations. JSON and portable project files preserve editable rules. Fountain, FDX and CSV include readable descriptions.

## Comparing the lead-ins to a scene

Use **Tools → Scene lead-ins**, the playback menu or the icon beside **Incoming** in the scene inspector. In a paged script, choose **Scene lead-ins** beside the **Story map**. Use **Destination** to switch scenes without moving the script cursor.

In *The Last Signal*, select **04 · Footsteps Below**. After **Answer the call**, Eli has just mentioned the bus fare. After **Check the logbook**, his last words were a request to turn off the light. The second path passes through a scene with action and no dialogue. Both paths lead to the same warning from Ida.

1. Select one example and choose **Pin for comparison**. Select another to compare the two lead-ins above the same scene opening. On narrow screens the comparison stacks vertically. Use the back arrow to return to the list.
2. Filter by speaker, wording, scene or choice. Search covers the last dialogue and the choices leading from it to this scene. **View path** shows earlier decisions when there are any. Use the arrow keys on a result to move through matches. Click a paragraph to edit it in the script or a pencil to inspect a choice.
3. Choose **Play to here** to rehearse the selected example. **Edit path in script** opens its scene visits for writing. Edits to shared scenes affect every path. When a scene has several entrances, [create a reply variant](#giving-one-path-a-different-reply) to change one entrance. If multiple examples use the same final choice, that variant applies to all of them.

The check runs against the current draft from the story opening with default values. It includes one shortest playable example for each pair of choices. The first leaves the most recent scene with nonblank dialogue, or the opening when nobody has spoken. The final choice enters the destination. They can be the same choice. Alternate middle routes with the same pair share an example. A first visit at story start has no choices. Returns can have their own examples.

**Unconfirmed** lists incoming choices for which the check found no example. Inspect the choice and its requirements before changing the script. If the search reaches a limit, other playable examples may still exist. The report does not cover playback from custom starting scenes or values.

## Inserting a scene on an existing path

Suppose both **Take the ferry** and **Follow the lights** lead to North bank. You want only the ferry passengers to hear a new conversation in the wheelhouse.

1. In **Script**, open **More actions** beside **Take the ferry** and choose **Insert scene on path**. In **Story map**, click the choice text and use the same command. In a paged script, choose **Edit choice** beside the prompt or select the choice in **Story map**, then **Insert scene on path**. Save any edits to the choice first.
2. Enter a title or pick an unplaced **Story beat**. Plotema fills an empty title from the beat, links it to the new scene and copies its description into the synopsis when you save. You can add a heading and opening paragraph. Choose a speaker for dialogue or leave the speaker empty for action.
3. **Script order** places the new scene after the departure or before North bank. Check the suggested scene number if you use production numbers. Moving the scene on the page leaves the starting scene and playback order intact.
4. Leave **Follow the lights** unchecked to keep its direct route. To share the conversation, select additional choices that reach North bank. In a long list, search by scene, choice text or ID. **Select matches** covers all pages. Clear the search and use **Show selected** to check the extra paths.
5. Check **After insertion** for final translations that will return to review and tests that cross the selected paths. **Visits** counts each crossing, including repeats within a single test. If someone changes the tests, **Recheck** refreshes this list and keeps your draft.
6. Choose **Compare tests** to see how each recorded path changes. Select a step in the **Original** or **Draft** column to play from that visit. For example, try the ferry in the draft and follow **Continue** to North bank. Use **Back to comparison** to inspect another path, then return to your draft. These rehearsals leave the manuscript and recorded expectations unchanged.
7. Choose **Insert scene**. The original choice keeps its ID, conditions and effects. A new **Continue** takes the reader from the wheelhouse to North bank. **Undo** reverses the insertion, including the beat link and all rerouted choices, in one edit.

Saved recordings keep their original expectations. Run the affected tests and [review the proposed paths](#reconnecting-a-recorded-path-after-a-split) before changing any recordings.

## Giving one path a different reply

Suppose North bank opens with “The bridge is closed.” Readers who took the ferry should hear a warning about the crossing. Those who followed the lights should still hear the original line.

1. In **Script**, expand **Take the ferry** and choose **Create reply variant** beside the shared scene warning. The same command appears in **More actions** and in the choice editor on the **Story map**. In a paged script, choose **Edit choice** beside the prompt or select it on the **Story map**, then **Create reply variant**. Save pending edits to the choice first.
2. Give the variant a title and check its heading, number and position in the script. In **Reply text**, rewrite the warning. Search long scenes by original wording, speaker or line ID. **Edited** shows just your changes. **Restore** resets one paragraph.
3. Leave **Follow the lights** unchecked. Select any other arrivals that should share the new warning. Plotema checks that the original keeps a path from the start if it had one. This check ignores choice conditions, so play both routes afterwards.
4. Check **Choices in the variant** and **Still linked to the original**. A loop back to North bank now returns to the variant. A choice leading inland still goes to the same inland scene. Rules inside the variant that check its own choices use the new IDs. A rule further inland that checks an original choice still requires that original choice.
5. Optionally copy the **Storyboard** or **Breakdown**. Review affected translations and choose **Compare tests**. Select a step in the draft to rehearse the edited reply and try its exits before saving. If another editor changes the tests, **Recheck** refreshes the list and keeps the draft.
6. Choose **Create variant**. Play each route and rerun the affected tests. **Undo** reverses the entire change in one step.

The selected arrivals keep their IDs, conditions and effects. Plotema copies one scene with fresh line and choice IDs. Each copy of a once-only choice has its own history. Copied translations start as drafts. Recordings, comments and story beat links stay with the original.

## Separating replies after a shared choice

A passenger asks about a key. A dispatcher asks how many people are on the train. Both paths pass through the same empty tunnel and end with **Knock twice**. A single answer at the door no longer works.

1. Open [Scene lead-ins](#comparing-the-lead-ins-to-a-scene) and select the scene at the door. Pin the passenger's path, then select the dispatcher's path.
2. Choose **Separate replies**. Look at the two entrances at the top. The passenger keeps the original answer. Name the new scene, rewrite its reply and check the suggested names for the copied scenes.
3. Choose **Preview both paths** to read the questions, choices and answers together. Use **Play pinned path** and **Play new path** to continue either version without saving. Check the results of any saved story tests.
4. Choose **Back** and **Create variant**. Plotema opens the new reply in the script. A single **Undo** restores the original routes.

Plotema works back from the final choice to the last point where the two routes entered the same scene by different choices. Everyone who takes the selected entrance now visits the copied tunnel. **Knock twice** there opens the new reply. Side exits still lead to their existing destinations and a self-loop stays in its copy. If other routes use the selected entrance, review them too.

In a paged script, **Edit path in script** starts at the selected destination. Use **Alt+Page Up** and **Alt+Page Down** to move along that route. You can save the current scene before moving to another visit. **Separate replies** saves the whole new branch in one revision of the same project.

The shared stretch can include up to 64 scenes without spoken lines. The selected path cannot revisit any scene in the copied stretch or the reply. The selected entrance must also be absent from the pinned path. If a separate entrance exists directly at the reply, use [Create reply variant](#giving-one-path-a-different-reply). **Vary shared reply**, when available, changes the destination of the shared final choice for both examples.

## Writing a conversation

In the Full editor, open **Conversations** with **Ctrl+G** or use **Edit conversation** beside the choices in a scene. In a paged script, choose **Conversations** in the script toolbar. Start with the scene where the reader chooses a question. Use **Conversation scene** to switch to a different one.

1. Choose **New topics**. Enter a question, a reply and an optional speaker. An action can stand in for a spoken answer. **Add another topic** carries the speaker forward. In **Ask after**, select a preceding question to make the new one a follow-up.
2. Keep the existing exits or add a choice leading to another scene or a new ending. Review the return wording and the optional outline group. **Create topics** inserts the new questions before existing choices, each with a separate reply scene and a return choice. One undo removes the entire insertion.
3. Search by prompt, speaker or reply. Use the checkboxes to change several responses to **Once** or **Repeatable**. The bulk action applies to selected rows matching the current filter, including other pages. **Open reply in script** lets you write the full exchange. When several choices share a reply, check the other incoming links before changing its lines or adding a return.
4. Choose **Rehearse** to play from the selected scene with the project defaults. Take a question, return and check which follow-ups opened. Select a step to rewind to just before that decision. **Open this path in Play** carries the route into the inspector, where you can save a story test.

In a paged script, the list shows a short excerpt. Selecting a topic loads the full reply. Wait for the search to finish before selecting all matching responses. Each saved batch creates a project revision. Use **Undo** and **Redo** in the conversation toolbar during that session. If a teammate has saved first, use **Copy changes** to keep your proposed menu before reopening the latest revision. Review the current choices before reapplying your edits.

**Use once per playthrough** remembers the individual choice. Two prompts can share a reply and remain independent. Under **Previous choices**, select up to 32 other choices from anywhere in the project. Each can require **Taken** or **Not yet taken**. Match all or any within that group. The result must also satisfy the flag and variable conditions. Starting midway through a story gives you an empty choice history. Start earlier to reproduce a conversation that depends on a previous scene.

The return route shows a shortest sequence of links back to the conversation. Conditions along it can still block a return. A warning appears when the editor cannot find a repeatable, unconditional choice leading outside the loop. Use **Rehearse** to check the actual exits after the last question. For large numbers of independent questions, story analysis can reach its state limit. Treat incomplete checks as inconclusive and save tests for the critical paths.

## Writing reactive dialogue

Use **Tools → Reactive dialogue** for a situation that can happen repeatedly, such as a train arriving. In a paged script, choose **Reactive dialogue** in the script toolbar. The host calls an event by key and receives one response or silence. Editing a line in the script updates every response that uses it. Removing an event leaves the script intact.

In **Add response**, search by speaker, scene title, dialogue or an exact line ID. Select lines in playback order. Your selection stays in place as you search or change pages. **Open source line** takes you back to the original paragraph. In a paged script, choose **Save** to commit your event edits and any new variables together. Rehearsal and export also save pending edits before using them.

1. Choose **New event**, enter `train.arrival` and set **Event cooldown** to 5 seconds. Use **Add response** to link an announcement. To start from existing lines, choose **Use in reactive dialogue** in the paragraph menu, on the **Edit scene** toolbar in a paged script or on up to 500 selected rows in **Dialogue**.
2. Add a special announcement for a late train. Give it a higher **Priority**, require an integer variable called Delay to be at least 10 and enable **Only once per session**. Keep the ordinary announcement available at priority 0. For a call and reply, arrange up to 16 lines in playback order. **One response per line** makes them independent alternatives.
3. Choose **Rehearse**, set the delay to ten minutes and press **Fire event**. The late announcement wins. Fire again immediately to see the event cooldown, then set **Wait (seconds)** to 5 and fire again. The ordinary announcement now plays. **Why this response?** explains each decision. **Undo last event** lets you try a different input.

Only the selected response applies its effects. Its own cooldown can leave other responses available. At equal priority, **First in list** follows the order you set, **Least used** favors responses played fewer times and **Shuffle without repeats** randomizes those ties. The quick rehearsal starts a fresh session for each event. The host passes in any state from the playable story.

### Testing events together

Open **Tools → Reactive dialogue → Event sequence** to run several events with one clock, one set of variables and a shared shuffle seed. **Continue in sequence** carries over the calls from a single-event rehearsal. A sequence starts at the initial values of the response bank. It uses the saved project's source dialogue, including drafts.

1. Pick an event, enter a wait in seconds and choose **Fire event**. A zero wait calls the next event at the same instant. If a station announcement has a four-second cooldown, try firing it twice with a two-second wait.
2. Set a variable before firing to simulate a value supplied by the game. The new value persists even when the call produces silence. The call inspector distinguishes **Incoming values** from the selected response's effects. Clear an override to inherit the previous value.
3. Select an earlier call in **Session history**. Use **No response** to find silent calls. Search by event key, speaker or words in any line of the selected exchange. **Why this response?** explains how the rules, priority, previous use and remaining cooldown affected the decision. Select a candidate to inspect it in the response editor.
4. **Edit call** lets you change the event, wait or input values. **Replay changes** reruns the entire sequence. Changing the wait shifts subsequent calls by the same amount. **Remove call** leaves all remaining timestamps unchanged. Changing the shuffle seed can affect every call. **Changed** shows calls that selected a different response ID or switched to or from silence compared with the preceding run. A wording edit alone keeps the same ID.
5. **Undo** recovers the preceding sequence while the window is open. Return to the response editor to revise the rules, then reopen **Event sequence** to run the same inputs against the saved project. Save a trace before closing **Reactive dialogue**.

**Load trace** accepts the [runtime JSON input format](../crates/runtime/README.md#reactive-dialogue). Check the first failing call number if the recording references an unknown event, invalid variable value or unfinished event. A rejected import leaves the previous run available. The editor accepts up to 2 MiB of UTF-8 JSON and 10,000 calls, with a maximum of 100,000 candidate evaluations and a 16 MiB report. Shorten the trace if it exceeds these limits.

**Save trace** exports event keys, absolute times in milliseconds, the shuffle seed and explicit input values. Dialogue, decisions, initial values and rules stay in the project. Share a matching [response bank](#exporting-a-response-bank) separately to reproduce the run outside Plotema. A trace can reveal event names and story state. Review the file before sharing it.

### Reviewing a play session

Use **Tools → Reactive dialogue → Game capture** to compare what a game played with the current script. The [Godot bridge](../integrations/godot) and the [runtime protocol](../crates/runtime/README.md#streaming-responses) both use the same Rust session. Start the runtime with an exported bank and a new recording path.

```sh
plotema-runtime responses station.json --stream 42 --capture arrival.plotema-live
```

1. Send events from the host. The editor can join a session already in progress. On desktop, **Watch file** opens the system picker. In browsers with file handle support it follows the chosen file. **Open recording** in a browser reads a single snapshot. The workspace server receives the selected recording for comparison. Only project editors can run this comparison.
2. Select an event to keep it in view as more calls arrive. **Follow latest** returns to the end of the current filter. **Pause** suspends reading while the game continues. The editor reads complete records only. A partial snapshot may be from a running or interrupted game.
3. Review **Changed** or **No response**. The two sides show the recorded and current response IDs and effects. The comparison uses the bank's locale, including current draft translations with source fallback. When an earlier saved revision reproduces the recorded dialogue digest, Plotema highlights changed words side by side. The capture itself contains no dialogue text. Old wording may be unavailable if the revision is missing, fails verification or exceeds the 2 MiB historical text budget.
4. Use the arrow beside a current line to edit it. **Inspect in sequence** opens the recorded inputs at that call. Sequence rehearsal uses source dialogue. Choose **Save as test** there to keep the current result as a project test. A capture does not update the script or its tests.

Use the project that exported the bank. An unrelated project or a newly imported copy has a different ID. If a renamed event or removed variable prevents replay, the captured calls remain available for inspection. Keep recordings private. They contain event keys, timing and variable values.

### Checking dialogue after a rewrite

In **Event sequence**, rehearse the run you want to keep and choose **Save as test**. Give it a name that describes the expected behavior, such as *A late arrival gets a greeting only once*. The test captures the entire run, including silent calls, even if you have filtered the history or selected an earlier call.

1. In **Tools → Reactive dialogue → Dialogue tests**, choose **Run test** or **Run all**. Each test starts a new session with its own recorded inputs and seed. **Run all** includes tests outside the current search and status filter. You can stop after the current test.
2. Select **Changed** to review differences. The report separates changed defaults, event or response identity, the performed lines and variable assignments. A later input can overwrite an earlier effect without hiding its change. A wording edit alone can change a test even when the live **Event sequence → Changed** filter shows no change in selected responses.
3. Select a changed call. Compare the expected reading with the current draft. The arrow beside a current line opens it in the script. **Inspect in sequence** opens that call with the current rules, candidate responses and rejected conditions. Use **Save as test** to keep an alternative run under a new name.
4. **Cannot replay** identifies a broken recording, for example after an event key was renamed. **Save trace** still retrieves the original inputs. Repair the event in the project, or revise the input file, load it in **Event sequence** and save a separate test.
5. Once you have checked every difference in a test, **Accept new result** replaces all its expectations for everyone on the project. It keeps the original inputs. A changed test or project must be refreshed before updating it.

Tests belong to the workspace database, alongside saved story tests. They do not add script revisions or travel in an individual project file. A project can hold up to 100 dialogue tests and 50,000 calls within a 16 MiB suite. Use a workspace backup to carry the test library and the original script revisions together.

For a build check, **Export suite** writes all test names, IDs, inputs, variable values and dialogue checksums. Review these details before sharing. Export a separate source-language bank with **All events**, then [run the suite against the bank](../crates/runtime/README.md#checking-a-response-bank). The command reports differences without needing the workspace or its account information.

### Exporting a response bank

Choose **Export responses**, then **Current event** or **All events** and one language. Fix empty events and any missing, omitted, blank or unassigned dialogue before export. **Require approved dialogue and translations** is on by default. Each source line must be **Final**, using the scene status when the line has no status of its own. **Fall back to source text** allows an absent or unapproved translation to use the source. It never waives source approval. Clearing the approval requirement permits draft wording.

Review **Delivery checks** before choosing **Save response bank**. The playable story and the bank are separate exports. The bank exposes event keys, IDs, rules, referenced variable definitions, speaker names and linked wording. It excludes other dialogue, directions, audio, profiles and private descriptions. Keep the editable project for later changes. **Save build settings** lets you [repeat the export from the command line](#automated-builds).

## Following objectives across branches

Open **Objectives** in a fresh copy of **The Last Signal**. Under **Bring the Meridian home**, select **Meet Ida on the stairs**. Its two prerequisites are alternatives. Select **Test this stage** to find a shortest playable route from the project's start with default values. **Inspect path → Journal history** shows the earlier updates. The tested stage opens on the correct page and is highlighted. For longer journals, search the current entries or switch to history and search earlier ones. Use the rewind arrow beside an entry to return to its scene and try another choice.

1. Choose **New objective**. Give it a title and optionally link a character, a location and a storyline. Use the links to move between the plan and the rest of the project. From the script, **Open objectives for this scene** includes stages triggered by its outgoing choices.
2. **Add stage** creates an internal stage name and a separate journal entry. Choose **Enter scene** or **Take choice** and search by title, label or ID. **Unassigned** keeps a draft in the plan. Removing a trigger's scene or choice preserves the draft.
3. Pick earlier stages in **Prerequisites**. **All of** requires every selected stage and **Any of** requires one. The arrows move independent stages while keeping prerequisites first. Each stage fires once. A choice is processed before its destination. A missed condition needs another visit to the trigger. Stages that share a trigger run in plan order.
4. Choose **Active** to continue the objective. **Completed** and **Failed** end it for that run. Use **Test this stage** on each ending. A search that hits its limit reports that separately from a stage with no playable route. Starting directly in a later scene starts a fresh journal.
5. The sample and new objectives start **Private**. Authors can follow these in **Inspect path**. To share updates with players, change the objective's visibility to **Player journal**. Assign triggers and write journal entries before building. The player sees only updates reached so far. The package itself contains definitions for future updates.
6. In **Translate journal**, enter a language tag and translate the objective title and individual journal entries. Set reviewed translations to **Final**. Editing the source returns its approved translations to review. A language issue in **Delivery** opens the affected entry. **Run test** previews the exported journal.
7. For team review, **Export all objectives (CSV)** includes private objectives and author notes, even when the list is filtered. Full project files also contain private material. In the merge screen, a **Publication decision** requires a writer to resolve visibility when another draft adds private text.

**Story tests** recorded with objectives track the order, stage IDs and outcomes of both private and published updates. A change to wording alone does not break the test. Tests captured before the project had objectives keep their original checks. Record a new test or update the baseline to include progress.

## Testing a choice before saving

In **Script**, open a choice with the pencil under **Choices** or add a new one. Select **Test choice**. Plotema follows playable routes from the start using the project's initial values. You can try a new destination or a variable created in the dialog before either exists in the saved script.

1. Look at the verdict first. A scene that no route reaches needs an incoming path. A choice that is **Always locked** needs attention to its requirements. A **Never met** row identifies an individual condition that never passed. If each condition can pass separately, check whether they can all hold on the same visit.
2. When both outcomes exist, the comparison opens with an available example in A and a locked one in B. Choose other examples from the menus. **Differences only** hides rows with matching results and values. The number under a value points to the last decision that assigned it on that path, even if the value stayed the same.
3. Press **Play** in either column to arrive at the scene with that history. Take a response or step back to try a different decision. **Back to comparison** keeps your selections. Use **Back to choice** to edit the draft. Esc returns one level at a time.
4. After changing an existing choice, test again and switch between **Original** and **Draft**. For example, suppose answering a call sets both `contact` and the only evidence that qualifies for an interview. Requiring `!contact` while keeping the evidence rule can make the interview impossible. Compare the two paths to see which requirement fails on each.
5. Return to the editor and **Save** or **Cancel**. The preview leaves the script and story tests unchanged.

The counts show different combinations of condition results. Many routes can produce the same combination. Plotema keeps up to 64 shortest examples per outcome, one for each sampled combination. If the search stops early, you can still play the examples it found. A missing result in a partial search is inconclusive.

### Checking saved paths before editing a branch

In *The Last Signal*, [record a test](#testing-a-story-after-a-rewrite) that begins with **Answer the call** and another that begins with **Check the logbook**. Edit **Answer the call** and enter `manifest` in **Requires**. Leave the edit open.

1. Select **Compare tests**. Plotema runs every saved test against both the saved project and the proposed edit. Both tests now fail. The first can no longer answer the call. The second can still check the logbook, but the opening menu has changed.
2. Select **New failures**. Search by test name, note or ID. **Fixed** lists recordings that fail on the saved project and pass with the edit. **Still failing** can include two different problems. Each column shows its own first difference from the recording.
3. Check the number of decisions played. A changed flag can show up several steps before the reader reaches a locked choice. Select the last scene in either column to play from the last reachable step, or select a visit under **Recorded path**. On long paths, enter the step number to jump to a particular visit. Step 0 is the starting state.
4. Choose **Back to comparison** to keep your search and selected test. **Refresh tests** checks the latest recordings. If someone changed the script, reopen the updated project. Choose **Back** and **Cancel** to discard the example edit.

Use **Test removal** to check deletion separately. This compares the saved script with a copy that omits the choice, ignoring other changes in the open form. **Compare tests** is also available when adding a choice, inserting a scene on a path or creating a reply variant. For a new scene, try the new destination during playback before committing it.

Comparisons preserve custom starts, flags and variable overrides. A passing result covers only the behavior checked by the recording. To explore unrecorded alternatives, use **Test choice**. Comparing never changes the script or the recorded expectations.

### Exploring fixes for a locked choice

In **The Last Signal**, open **Footsteps Below** and edit **Show Ida the page**. Change **Requires** from `manifest` to `!manifest` and leave **Evidence = Logbook** in place. **Test choice** now reports **Always locked**. Reading the logbook sets the flag and supplies the evidence on the same turn. Answering the call leaves the flag off but gives Mara different evidence.

1. Select **Explore fixes**. **Never met** lists requirements that fail on every visit. **Cannot be met together** identifies one group of otherwise possible requirements that conflict. There can be other conflicts.
2. Check **Keep** beside **Evidence = Logbook**. The remaining proposal removes the flag requirement. **Play with changes** follows **Check the logbook → Continue**. Take **Show Ida the page** to reach **Thirty-One Names**.
3. Select **Back to fixes** and **Use in draft** to review the edit. Only **Save** commits the edit to the script. To keep both requirements, change the earlier branch instead. The **Original** tab only allows rehearsal.

Plotema offers fixes only after a complete search reaches the scene and finds the choice locked on every visit. It tries fewer removals first, then shorter paths. Each proposal keeps the choice's effects and once-only setting. A group that accepts any alternative counts as one requirement. Removing just one alternative would make the group harder to satisfy.

The fraction counts distinct combinations of condition results from the original search that would now allow the choice. It does not estimate player frequency or count visits unlocked later in a loop. Up to 12 proposals appear at a time. Selecting requirements to keep searches all combinations again, including those outside the displayed examples.

## Reproducing a story problem

Open **Story checks** or the **Issues** tab below the script. Filter by issue type or search for a scene, choice or message. Press **Reproduce** to play the shortest route found to a blocked state or to a state with no path to an ending. A choice that is never available opens at the first reachable state of its scene. Select the choice label in the report to edit it directly.

The inspector shows the choices taken along the path and the values behind each unavailable response. Step back to try a different route, then choose **Replay this path** to return to the reported state. **Open scene** returns to the editor. An unreachable scene has no replay. If analysis stops at a limit, the report keeps confirmed blocked states and skips conclusions that need a complete search.

## Testing a story after a rewrite

Open **Play**, make a decision and choose **Save as test**. Give the run a name and explain why it matters in the notes. You can save the first scene alone, a partial route, a dead end or a complete ending. **View test** opens the saved path. Tests live in the workspace alongside the project's revisions. Project editors share the list and can update or remove tests. Back up the workspace database to preserve them.

1. In **The Last Signal**, take **Answer the call → Continue → Ask Eli about the light**. Save this test. Then start again and use **Check the logbook → Continue → Show Ida the page**. Save a second test.
2. Open **Tools → Story tests** and choose **Run all**. Use the checkboxes to run or export a subset. The search box filters the list. Selecting the filtered rows preserves earlier selections outside the filter. Review the count and names in **Export suite**.
3. Edit the first choice's effect on Trust from +2 to +1. Run the tests again. The first path differs immediately after the first decision, even though its third choice becomes unavailable later. The second test still passes.
4. Choose **Replay to this step** to inspect the first difference. On a partial replay, **Last playable step** stops before the missing or locked choice. Click a scene or choice action to edit the current script. The recorded path shows current labels for the original IDs.
5. For a deliberate change that still permits the full route, **Accept new result** records a new expectation for all editors. After a scene split or insertion, try [Reconnect paths](#reconnecting-a-recorded-path-after-a-split). For other broken routes, correct the choice or play and save a replacement. Editing the name or notes alone preserves the old expectation.

**Coverage** describes the latest run. A visited scene can contain choices that no test has taken. **Seen both ways** finds choices observed both available and locked. Select **Untested choices** or **Unvisited scenes** in the filter and use **Find playable path** to search from the project's normal start. For a choice, the suggested path includes the decision itself. Save it as a new test to keep it. The search reports an exhausted budget separately from an unreachable target. An explicit starting scene, initial flag or variable override can exercise states outside normal play.

The checks compare scene IDs, available and locked choices, flags, variable values and outcomes at every step. Rewriting dialogue, changing a translation or reordering the same choices will not fail a test on its own. Use version history to review those changes.

### Finding continuity errors across saved paths

A route can still lead to the right ending while a character acts on information they never received. **Run all** or **Run selected** checks both the saved results and the current draft's continuity rules. The two reports answer different questions. **Test cases** compares each path with its saved baseline. **Continuity** checks the expected level at each character turn, who knows a fact when they use or share it, and the expected state of a tracked object.

1. Save the two paths above before editing the first decision. Run both and open **Continuity**. Choose **Seen both ways** to find rules that pass on one visit and fail on another.
2. Open **Trust in the caller** at *Footsteps Below*. Mara arrives at −4 after reading the logbook and at +4 after answering the call. The turn expects +4. Follow **Last change** on the failing side to open *The Logbook* with Mara in the inspector.
3. **Compare paths** opens the two visits at the point of disagreement, even if they occur at different positions or on different visits to the same scene. Clear the search to see other differences. For knowledge or object checks, **Open source line** takes you to the exact paragraph.
4. Revise the scene, the route or the rule, then rerun the tests. Accepting a new baseline leaves the current draft's continuity rules intact.

Pass and failure totals count every check on every visit. The detail view keeps the first example of each outcome. **Untested** counts rules that no visit reached, including unplaced rules. The report only covers paths in the last run. A custom starting scene uses the initial continuity values and skips earlier events.

After a missing or redirected scene, the report covers only the matching part of each recorded path. Use **View test** to inspect the first interrupted case. When all paths can be followed, **Export filtered results (CSV)** saves one row per matching rule with counts, stable IDs and examples. Review the names and labels before sharing it.

### Checking character arcs along a path

In *The Last Signal*, Mara leaves **Footsteps Below** at +2 whether she took the call or read the logbook. A check of the exit alone would miss two different starting attitudes.

1. In **Characters → Character arcs → Review all arcs**, choose **Trust in the caller → Footsteps Below**. Select −4 and choose **Save as test**.
2. For a rewrite, choose **Use the planned arrival**. This records the author's +4 and the exit of +2. **View test → Run test** shows the difference immediately. If the colder response is deliberate on this branch, choose **Keep this path’s arrival** when saving to protect −4 and +2 instead.
3. **Turning point** opens the exact visit in the script. **Last change** opens the earlier visit that supplied the arrival level, with Mara pinned in the inspector. If the level comes from the start of the arc, there is no earlier change.
4. Revise the script or the character arc and run the same test again. Changing the planned value in the arc editor leaves the test's original numbers intact. **Accept new result** replaces the recorded route observations and both levels with the replayed values. Review the numbers before confirming. A missing or reassigned point requires restoring the point or recording a replacement test.

#### Following several characters together

Play a path and choose **Save as test → Check a turning point**. You can also add checks to a test started in **Review all arcs**. Each check belongs to one visit. The first visit corresponds to step 0 in **Story tests**.

1. Search for a character, arc, point or scene. Choose one visit or use **Check all matches** to add every matching visit across pages. For a repeated scene, open a point to compare its arrivals and choose a single visit or **Check all visits**. Adding more checks preserves earlier choices.
2. For a full route, clear the search and choose **Check all turning points**. On the logbook route to **Footsteps Below** this gives seven checks across Mara's two arcs and Ida's secret. Decide separately whether Mara's trust should match the plan while the other arcs keep their observed values.
3. Run the test. The first differing check opens automatically. Select **Differences only** to focus on changes, then select any row to inspect its levels and open the relevant visit. **Missing** means the recorded check no longer resolves at that step. **Not reached** means playback stopped before the visit.
4. Before using **Accept new result**, review the changed levels together. Accepting replaces the observations for the entire path, including planned arrivals that differed. If any check is missing or unreachable, the original test stays intact.

A test can include up to 2,048 visits to turning points, subject to the test size limit. Split larger selections by character or arc. Omit all checks to test the path alone.

### Planning tests for untested branches

Open **Tools → Story tests → Plan tests**. You can start with an empty suite or build on existing recordings. Choose what you want to check.

| Tab | What counts |
| --- | --- |
| **Choices** | A player actually takes the choice. |
| **Scenes** | A player reaches the scene, including the opening scene. |
| **Endings** | A player reaches a scene with no outgoing choices. A menu with all choices locked is a blocked path. |
| **Choice availability** | Each conditional choice has two separate targets. A player sees it available or sees it locked. |
| **Continuity** | A player's visit meets the expected character level, knowledge or object state, or exposes a mismatch. Each outcome counts separately. |

For example, record **Answer the call → Continue → Ask Eli about the light → Cut the power** in **The Last Signal**. In **Choice availability**, search for *Ask Eli*. Follow the path number beside the locked result. At **Footsteps Below**, the player has read the logbook. **Show Ida the page** is available and **Ask Eli about the light** is locked. Select the play icon beside this visit to inspect the menu. **Back to tests** returns to your draft.

1. Select a suggested path to see its decisions and edit its test name. A path can stop as soon as it demonstrates the relevant behavior. When a scene repeats, a target links to the first visit on that path that demonstrates it.
2. Check the paths you want to keep. The meter counts overlapping targets once. **New coverage** shows the combined effect of your selection. **Still untested** includes reachable targets outside the current suggestions.
3. Choose **Add tests** to save the checked paths from the current tab as shared tests and run the suite. This clears selections on other tabs. Existing tests and script revisions stay unchanged. If another editor changes the suite during review, refresh and review the updated plan before saving.

The planner counts playable steps from the normal project start, including the steps that still play in a failing test. It excludes tests with a custom start or initial overrides. **Unreachable** means the search finished without finding a way to reach a target. **Unconfirmed** means the search stopped at a limit. In that case the meter counts only targets found so far.

Each plan suggests up to 16 paths. Reopen the planner after saving to find more. A project can hold up to 128 shared tests, subject to recording size limits. Full coverage of a tab can still leave combinations of decisions, variable values or dialogue variants untested.

#### Planning a test for a continuity rule

In *The Last Signal*, record **Answer the call → Continue** and run that test. Open **Continuity** and choose **Trust in the caller** at *Footsteps Below*. On this visit, Mara's trust is +4. A passing example alone leaves open whether every other arrival also works.

1. Choose **Plan paths for this rule**. The right pane narrows to the outcomes for the selected turn. The planner considers all saved tests from the normal project start, even if you ran only a selection. Choose **All** to see the other targets.
2. In the proposed route through *The Logbook*, the highlighted visit shows an expected level of +4 and an actual level of −4. Use **Last change** to play from the earlier visit that set the level. **Back to tests** returns to the proposal. A value that has never changed is marked **Initial state**.
3. Check the proposed path and choose **Add tests**. In **Continuity**, open **Compare paths** to examine the two arrivals together. The new test records the route so future runs can check it against the draft's current rules. A mismatch adds coverage and remains visible for review.

A rule can have a matching visit, a conflicting visit or both. If the search finishes without finding a conflicting visit, the planner omits that outcome. A rule with no matching visit stays visible so you can investigate a blocked scene, an unplaced event or an expectation that can never hold. One loop can demonstrate both outcomes. The planner counts each once per rule.

### Reconnecting a recorded path after a split

**Reconnect paths** also handles scenes inserted on existing choices. If **Take the ferry** charges a fare, the reader still pays it when boarding. The proposal shows a new visit to the wheelhouse and a **Continue** to North bank. A recording that follows the lights directly needs no update. If Plotema cannot verify the original objective progress, check the route manually.

Suppose you split scene 18 just before a decision. A test that used to take **Board the train** in scene 18 now finds **Continue** there. The decision has moved to 18A. You can insert the extra step in every affected recording without playing through the entire story again.

1. In **Tools → Story tests**, run all tests or a selection. **Reconnect paths** opens the failures from that run. Nothing is selected initially.
2. Select a test name to see where each new link fits. **Play proposed path** lets you try the route and return to your selection. For a test under **Needs review**, check the first difference before editing the script.
3. Search by test name, notes or the new scene title. The header checkbox selects eligible matches across pages. Selections outside the filter stay selected. Check the total and use **Export originals** to save a copy of the selected recordings.
4. Choose **Update paths** to change the selected tests for all editors. Plotema checks the project revision and selected test versions together. If another editor changed one, refresh and review again. The tests keep their IDs, names and notes. The script stays unchanged. Plotema reruns the original set so you can see which failures remain.

Only a new, unlabeled **Continue** with no other way out, condition or effect can be inserted. The proposed route must still match the recorded decisions, state changes, objective progress and outcome. For example, adding a Trust reward at the cut requires review even when the path still reaches the same ending.

### Bringing tests into another workspace

Choose **Export suite** in **Story tests**. If the recipient needs the project too, send a portable `.plotema` file or a paged `.jsonl` script with any required media. Keeping tests separate lets the author send a revised set of paths without sending a second copy of the script.

1. In the receiving draft, open **Tools → Story tests** in the full editor or **Play → Story tests** in a paged script. Choose **Import test suite** and drop the `.tests.json` file into the dialog. A preview runs the recorded decisions against the saved revision. Closing the preview leaves the test list unchanged.
2. Review the first difference for each failure. For example, a rewrite may raise a character's trust by one point where the route expected two. Select that test to keep the original expectation and investigate the difference. Use **Accept new result** later if the change was intentional.
3. Use the filter and search to narrow the list. The header checkbox affects matching tests across pages. Selections outside the filter stay selected. Passing tests are preselected when they fit. A repeated recording is skipped. A different recording with the same name gets a numbered suffix.
4. Opening a portable project creates a new project ID. Check the destination title and confirm the transfer when the IDs differ. The receiving project must contain the recorded starting scene for each transferred test. A new scene with the same title has a different ID.
5. Choose **Import**. The paged player refreshes combined coverage and selects the first imported failure if there is one. The full editor initially reports the tests just added. Choose **Run all** for combined coverage or **Storylines → Pacing** to inspect the routes. If another editor changed the test list, refresh the preview before importing.

The receiving workspace assigns new test IDs, credits the importing editor and starts with empty notes. Existing tests and script history stay intact. To use the command line with the new project ID, export the project and suite again from the receiving workspace.

### Running tests outside the editor

Choose **Export suite** and pair the suite with an editable JSON, portable `.plotema` or paged `.jsonl` export that retains the same project ID. The suite contains the chosen test names, routes, state and expected outcomes. Keep test names and IDs suitable for the recipient. Notes, author identities, dialogue and media stay outside the suite. A project export includes private data, so keep it in a trusted build environment.

```sh
cargo build --locked --release -p plotema-core --bin plotema-test
target/release/plotema-test story.plotema --suite story.tests.json
target/release/plotema-test story.jsonl --suite story.tests.json --continuity
```

The runner reads a `.jsonl` export one scene at a time, validates the translations and keeps the source script for cross-scene checks. You can also pipe a paged export into `plotema-test - --suite story.tests.json --paged`. The report shows revision 0 for these exports because the file omits revision history. Keep the script and suite together with the report for the build you tested.

On Windows use `target\release\plotema-test.exe`. The command prints a JSON report to standard output. Exit code 0 means every test passed, 1 means at least one test differed and 2 means invalid input, a limit or a file error. The [core contract](../crates/core/README.md#story-tests) describes the limits and result fields.

To check the draft's current rules in the same run, append `--continuity` after the suite filename. The JSON gains a `continuity` report. This mode also exits 1 if any rule fails or a path or report is incomplete. Untested rules alone do not change the exit code. Check `continuity.untested` separately if every rule needs a recorded example.

## Desktop development

Install stable Rust, a current Node.js 24 LTS release with npm, and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for the target system. Run the following in the repository root.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

The UI build compiles the offline reader for WebAssembly using Cargo and packages its sources with `tar`. Install the target once per Rust toolchain and keep `tar` on the path. Restart the development server after changing the standalone reader.

Build on the target operating system. Packaging uses the local toolchain. Distribution signing and notarization require separate credentials.

The desktop, reader and engine package commands remap local Rust source paths in compiler diagnostics embedded in the binary. When distributing standalone tools, run `node scripts/rust.mjs build` with the same arguments as `cargo build` from the repository root. Check any separately supplied native libraries before packaging them.

| Platform | Command |
| --- | --- |
| Windows | `npm run package -- --bundles nsis` |
| macOS | `npm run package -- --bundles app,dmg` |
| Linux | `npm run package -- --bundles deb,appimage` |

For a local macOS package check on either Apple Silicon or Intel, build with an [ad hoc signature](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing) and run the verifier in the repository root.

```sh
CI=true APPLE_SIGNING_IDENTITY=- npm run package -- --ci --bundles app,dmg -- --locked
node tests/desktop.macos.mjs
```

The verifier checks the app identity, version, icon, native executable architecture, code signature and disk image checksum. It leaves the image unmounted. These local checks do not cover Developer ID distribution, notarization or the Finder installation experience.

The Rust desktop shell embeds the built interface. It stores a SQLite database named `workspace.sqlite3` in the application data directory for `com.plotema.studio`. Set `PLOTEMA_WORKSPACE` to an absolute directory before launching to use a separate local workspace. The desktop app does not require the web server.

## Browser workspace

Follow the [hosting and backup guide](hosting.md) for a local server, HTTPS access, the container configuration and source distribution. A hosted workspace uses its own database. Use a shared password for full editing access or configure individual accounts with `PLOTEMA_ACCOUNTS`.

**For teams with separate projects**, include an `admin` account. This permanently enables project permissions on that database. [Back up an existing workspace before enabling them](hosting.md#enable-project-access-on-an-existing-workspace). Only administrators can see pre-existing projects until they grant access. Without an administrator, named accounts on an unmanaged database share all active projects.

1. Open **Projects** to create, import or find work. Each new project or copy starts private to its creator and administrators.
2. Open **Project access** from the project list or editor. Find a colleague by name or username and select **Add**. New members start as reviewers. Use the role menu to grant editing rights or transfer ownership. Select **Save changes**.
3. Editors can write, export and restore revisions. Reviewers can navigate the script, propose wording, comment and reply. Review access includes the entire current project, including internal fields, plus discussions and their original quotes. Share only with people who can see that material.
4. To withdraw access, remove the person and save. An open editor or reader returns to the project list when it detects the loss of access. Writers can download their unsent comments, edited proposal text and replies as plain text. An editor with unconfirmed script changes can also download a local JSON draft without media. Closing a recovery prompt asks for confirmation before discarding that draft. Cancel to return to the download.

For unsaved project changes in **Full**, leave the recovery window open while the owner restores editing access. **Resume writing** checks your current role. If the project is unchanged, check the text and press **Ctrl+S** (**Cmd+S** on Mac) to save. Typing resumes autosave. A newer revision opens **Merge changes** for review. If the server already saved your draft, it opens the saved revision. **Download draft** instead saves the JSON on your device and returns you to Projects.

If access changes while you are typing in a **Full** dialogue table, **Download draft** saves the unfinished cell with its project, revision, scene and line IDs. A translation also includes the language. Empty text records a cleared cell. If you also have unsaved project changes, a second download keeps the project separately.

In **Glossary**, closing an edited term asks whether to discard your changes. If you lose editing access, **Download draft** keeps the term, including unfinished alternatives and usage notes, even while you are confirming its removal.

If you lose editing access in **Insert script** or **Paste rows**, use **Download draft** to keep your input. The file includes corrections already accepted in the script preview or the column mapping and row selection in the spreadsheet preview. A correction or speaker match you are still editing appears separately in `pending` until you confirm it or cancel the dialog. Opening a preview does not save to the project.

In **Dialogue pass**, the draft contains only the lines you revised, including any you cleared. It stays available during **Review edits**.

For **Line alternates**, the download identifies the target line and includes only the fields you changed. A note-only edit leaves out the original dialogue. A copied alternate points to the source alternate and version in `copiedFrom`.

In **Recording**, keep the download for your unfinished session plan or take log. It identifies the draft or session and each affected read. It can contain private directions, performance notes and pickup reasons you typed. Store it privately. Once access returns, compare it with the current session and reapply the changes by hand. If you also had an open dialogue cell in Full, save each download in turn.

## Reviewing a revised script

When someone returns a new draft, open the existing project. Choose **File → Compare draft** in the Full editor or **Compare draft** next to **History** in Paged script. You need editing access. The current project retains its existing scenes, line IDs, cast, assets, storylines and timing. Only choices you explicitly reroute change destination.

1. Choose the **Starting revision** the writer worked from. If you sent a copy of revision 12 and your team has reached revision 18, select 12. A checkpoint made when sending the script makes this easier.
2. Load the revised Plotema, JSON, Fountain, FDX, Twee, Twine HTML or spreadsheet file. You can also paste a table or Twee source. Reuse the original speaker and column mappings where possible. On a hosted workspace, preview sends the script to that server. Media files inside a Plotema bundle stay on your device.
3. Compare **Original**, **Current** and **Incoming**. Search a line ID, wording, character or scene. If a scene was renamed or the script contains similar lines, use **Match scenes** or **Match lines**. Each match is one-to-one. Reassigning a match clears decisions that no longer apply.
4. Choose **Use incoming**, write **Custom wording** or use **Combine wording** when both writers edited a line. Leaving a line unselected keeps its current text. **Select matching edits** includes eligible edits on all pages of the filtered list. Conflicts, manual line matches and matches inferred from position need individual review.
5. **Review result** shows each selected change and counts affected lines, pickups and approvals. A change to a parenthetical can affect the following dialogue. **Apply changes** saves one revision. Undo reverses the batch.

Paged script reads the saved wording in batches. The review desk keeps source lines in memory for search and manual matching. The incoming file still needs to fit the regular import limits. For a larger return, ask for the revised sections with their original IDs. Lines outside that selection stay in the script.

Plotema uses stable IDs where available. For scripts without them, it looks for unique production numbers, scene headings or titles, then uses text, speaker and choice destination within matched scenes. Check production numbers before relying on a match. Missing lines, cast changes, different choice destinations and unavailable lines are shown for reference. A partial export never deletes a scene or line. New passages require separate placement.

If another writer saves during review, choose **Check latest revision**. Your manual matches remain. If the script changed, select edits and place passages again. Open **Earlier wording** on an incoming line to recover its most recent custom text. To keep your selections while you check a newer script, save the comparison first and reopen it from the library.

### Saving a comparison for another editor

Choose **Save comparison** above the change list. Give the comparison a name and optionally leave a note about what to check next. For example, you might stage a new exchange, match the visitor to an existing character and ask another writer to check the new route before recording. Saving preserves the incoming script, starting revision, manual matches, selected edits, custom wording, placements, speaker assignments and current row. It leaves the production script and revision history untouched.

1. Open **Compare draft → Saved comparisons** in either editor. Comparisons follow the original project when it grows into Paged script or returns to the Full editor. Search by name, note or last editor. Choose **Open** to continue without the original file. If a row was selected when you saved, the list opens on its page. Search terms and filters are local to the previous session.
2. If the production script has advanced, Plotema compares against the current revision. It keeps decisions that still match, checks affected dialogue cues and sets aside placements with changed destinations, occupied scene numbers or changed routes. **Go to** steps through the lines to revisit, clearing any filters that would hide them. Check **Earlier wording** for custom text. Confirm any new placements before saving again.
3. To preserve an alternative, choose **Save comparison → Save a copy**. If another editor has changed or deleted the same comparison, saving a copy keeps your decisions without overwriting theirs. Refresh the library to see their version.
4. **Review result** recalculates the impact on the current project, including the latest saved route tests. **Apply changes** writes one production revision. The library retains the comparison as last explicitly saved. Delete it when your team no longer needs it. Deletion removes that comparison for all editors and leaves production revisions alone.

Everyone with editing access to the project can read the full incoming script, notes and decisions. Reviewers cannot access the library. Comparisons live in the workspace database and travel with workspace backups. A project export excludes them. Media files are excluded from comparisons. Each project can keep up to 64 comparisons with up to 15 MiB of comparison data each. Use a name of up to 120 characters and notes of up to 8 KiB.

### Placing new passages from a returned draft

For example, the new draft might add a short exchange to the terminal and a ticket hall scene between the terminal and the west gate. Your current script already has choices for visiting the gate and walking to the bridge.

1. In **Compare draft**, select **New passages**. Adjacent added paragraphs appear together, even across pages of results. You can also select a new line and press **Place passage**. Check the script preview on either side of the insertion.
2. To take part of the exchange, choose **First line** and **Last line**. **Destination scene** and **Insert before** control where it lands. When the neighboring line moved in a scene split, the suggested position follows it. Verify the destination when both authors have moved material.
3. For a new scene, choose **New scene**, its position in the outline and an optional unused production number. The new scene joins the same outline group as the chosen neighbor. The original opening scene stays the starting point. To take only some lines, switch to **Paragraphs**.
4. **Leave unconnected** puts the scene in the script without changing playback. To include the ticket hall on the gate route, choose that specific option under **Playback route**. The original choice keeps its conditions, effects and ID. A new continuation leads to the gate. The path to the bridge stays unchanged. Several scenes assigned to one choice play in the order they occur in the incoming file.
5. Under **Match speakers**, check the suggestions from character IDs, names and aliases. Resolve ambiguous names and choose an existing character or create one. An assignment applies to that speaker in every selected passage. Select **Add to review**. Reopen **Review placement** to edit the passage or remove it from the selection.
6. **Review result** lists the additions, routes, existing performances affected by directions, and saved tests that traverse the changed choices. A saved test can change independently of the script. Check the latest revision to refresh the counts. After applying, rerun the affected tests and [review their proposed paths](#reconnecting-a-recorded-path-after-a-split).

A new passage retains its paragraph types, emphasis, page breaks and line IDs. New scenes keep their heading, title, synopsis and notes. New text starts in draft. A new character starts with a name and color. The import leaves out external choices, production assignments, shot lists, timing, media and approvals. The team decides separately how to connect scenes and assign production work.

## Writing a paragraph together

Two or more named editors can work on one paragraph at the same time. Open the same saved project revision, select the paragraph in **Script** or **Edit scene**, then choose **Write together** in the toolbar. Look for the two-person icon on narrow screens. Save local changes to the selected paragraph first. In the full editor, wait for the project to finish saving.

1. Review the selected paragraph. **Join session** shares your name and the text you type in the shared field with other editors who join that paragraph. Tell a colleague which scene and line to open. Other paragraphs and scene notes stay out of the session.
2. Try changing the first word while your colleague changes the last. The editor combines separate changes. For overlapping changes, choose **Combine wording**. Step through the highlighted phrases and select **My draft**, **Shared paragraph** or **Original** for each overlap. Review the complete paragraph before choosing **Share combined text**. To use your entire paragraph, choose **Keep mine**.
3. **Undo** and **Redo** work on your changes. Undo stops before it would replace a colleague’s edit. If both writers enable **Share my cursor**, each can see the other’s position when the copies match.
4. Ask one person to select **Use in script**. If a newer version has arrived, review it before trying again. The full editor uses its normal save behavior. In **Edit scene**, choose **Save** to commit the scene. The project history records the account that saves it.
5. The other participants can close the session and review the saved change. Use **Export** to keep a text copy before leaving if needed. The shared draft is temporary. It disappears when the last participant leaves, the server restarts or access changes. After two minutes away, a tab may need to rejoin.

If someone changes the text during comparison, choose **Refresh comparison**. Your decisions stay attached to phrases whose original position and three versions still match. Review any remaining differences. If another author edits the paragraph while your decision is in transit, Plotema keeps your proposed text for a new comparison. Sharing a result updates the temporary session. Only **Use in script** transfers it to your editor.

The [hosting guide](hosting.md#shared-paragraph-drafts) covers the size and inactivity limits. A shared paragraph has a 64 KiB UTF-8 limit. Existing reservations still apply when saving.

## Following saved scene changes

Sign in with a named editor account on a hosted workspace. Open **Edit scene** and choose **Follow saved changes** in the title bar. The radio icon alone appears on small screens. Following applies to this editing session. You can leave **Share my current scene** and **Share my cursor** off.

- If you change a stage direction while a colleague saves a different line, the saved wording appears in place. **Undo** and **Redo** still act on your own edits. Select **Changes** in the footer to inspect the previous and new wording. The name beside the revision identifies the last save. Several people may have contributed since the previous check.
- If someone changes the paragraph you are typing in, a line in your undo history, the order of the scene or a branch, choose **Review changes**. The editor checks for newer saves again. Choose a version of each conflicting line, then **Keep editing**. This starts a new undo history. **Save** publishes your draft. If the two versions cannot be combined, use **Export** to keep a copy of your work before reopening the scene.
- Select **Following** to stop. A hidden tab pauses checks. After a connection failure the footer offers a retry. Following never sends unsaved text, reserves the scene or turns on cursor sharing.

## Checking project activity

In the paged scene editor, expand **In your scene** under **Scene details** to see other editors who chose to share that scene. Select **Share my current scene** to appear in their list. Sharing is off when you enter the editor. Closing the inspector or leaving the editor stops sharing. Collapsing the list keeps the sharing indicator visible. Sharing does not reserve a scene or publish draft text.

In either editor, enable **Share my current scene** to receive cursors from writers sharing that scene. You can then enable **Share my cursor** separately. Both options start off. Turning off scene sharing also resets cursor sharing.

A colored tag marks a colleague's paragraph. The caret shows their position when you are viewing the same saved text and revision. Rewriting an existing paragraph hides the exact position. New paragraphs stay private until saved. Select the line number in **In your scene**, or the writer in **Project activity**, to jump to that paragraph. Other writers moving their cursors leave your selection and scroll position alone.

Open **Project activity** next to the project name in a browser workspace with named editors. The people icon counts other writers sharing a scene. Amber indicates another editor in the scene you have selected. A merge icon counts scenes updated during your saves. A newer revision number takes priority when a save is waiting for review.

1. Turn on **Share my current scene** to let other project editors see your name and selected scene. Sharing starts off for each open project. It follows the scene selection, including when you switch views. It never sends keystrokes or the contents of your draft.
2. Choose another editor to open their scene in your copy. A scene added after your current revision might be unavailable. Check for incoming changes before jumping to it.
3. Under **Incoming changes**, compare the script you have open with the reviewed version. **Current scene** includes lines moved into or out of this scene. **All changes** includes other fields such as character descriptions and choice destinations. Check **Recent saves** for the people who submitted the intervening revisions.
4. **Load revision** loads the whole reviewed project. **Load and open here** loads the same revision and takes you to the new location of the selected line. Both clear local Undo and Redo history. Closing the panel leaves your current copy alone.
5. If a newer save arrives, choose **Refresh comparison** and review it first. If your draft has unsaved changes, finish saving or [combine the edits](#combining-parallel-edits).

Scene sharing is advisory. Two people can still write in the same scene. A hidden tab stops announcing its selection. Leaving the project, reloading the page or entering focus mode turns sharing off. After a connection loss the previous selection can remain visible briefly. A shared-password workspace can show incoming revisions but has no individual scene sharing.

## Combining parallel edits

Each editor works on a local draft. If you rewrite dialogue in one scene while another writer edits a different scene, Plotema can save both changes together. Open **Project activity → Merged scenes** to see which scenes your save picked up. Select a title to read the scene. The number beside it identifies the revision that brought the changes into your draft. **Mark as read** clears this list in the current tab without saving a revision. The list also clears when you reopen the project.

**Undo** and **Redo** keep the other writer's changes. History stops at the first older step that could replace their work or change the project structure.

When both writers edit the same scene, change the scene order or make incompatible changes to linked material, Plotema keeps the unsent draft open and offers **Review changes**. The comparison uses the revision you started from, your draft and the latest saved revision. To keep working on a separate project, choose **Save a copy** instead.

1. Review conflicts in script order. For example, a rewrite follows its line when another writer splits the scene. When you both changed the same words, check the original and the surrounding lines. Choose **Keep mine**, **Keep latest** or **Write another version**.
2. Use **Next unresolved** to move through conflicts. To handle several text edits together, filter the list and choose **Resolve matching text**. The count includes matching text on other pages. Existing decisions and structural conflicts stay separate.
3. **Review result** shows the proposed changes relative to the last saved script. Select **My draft** to see how the combined script differs from your own copy. Check changes to the outline, choice destinations, speakers and any flagged recording or translation approvals. If the combined draft breaks a project rule, revise the decisions or return to the original draft to edit it.
4. Choose **Save merge** to apply the result. A further save by a colleague stops this write. **Check latest revision** refreshes the comparison. Review changed conflicts again and expand **Earlier wording** to recover custom text. If editing access is withdrawn, a separate download preserves text typed into the comparison.

The comparison stays in memory until you save or leave it. Leaving keeps your original unsent project edits. A successful merge resets local undo history to the saved revision it was merged into. One undo removes the merge while preserving that revision's work. Comments, recording sessions and project permissions keep their own history outside the script.

### Combining words in the same line

Suppose the original line is “We leave at noon.” You change “leave” to “sail” and a colleague changes “noon” to “dawn”. Open **Combine wording** to see “We sail at dawn.” If both drafts also change “We” to different names, the preview keeps “We” in place until you choose a name or explicitly keep the original.

1. Select a highlighted passage or use the arrows to move through changes. Plotema includes independent edits and takes identical edits once. You can restore **Original** for any passage.
2. For each overlap, pick **My draft**, **Latest saved** or **Original**. Use **Next unresolved** to skip ahead. An ellipsis marks competing insertions at the same spot. An empty selection appears as ∅. These markers stay out of the script.
3. Choose **Use combined text** to put the result in **Custom wording**. Check punctuation, meaning and emphasis, then edit the sentence as needed. Reopening the comparison starts from the three source versions. **Cancel** keeps any custom text you have written. **Replace custom wording** overwrites it.
4. Choose **Review result** and check any changes to recording or translation approvals. Only **Save merge** creates a revision.

This option appears when both writers changed the wording of an editable text field, including scene notes and character descriptions. Extensive rewrites may appear as one choice. You can always use **Write another version** to compose the text yourself. For a custom screenplay line, emphasis survives only when both drafts agree on how it fits the new text.

## Tracking versions and recovering a line

Open **Version history** to see who saved a revision, when it was saved and what operation created it. Named accounts retain their display name at save time. Desktop saves, shared accounts and older versions without an author have separate labels. A save identifies the person who submitted it. It does not establish authorship of every word in a merged draft.

1. Select a saved version and choose **Name this version**. Add a name, marker color and optional release notes for a table read, translation handoff or recording session. Each revision can have one permanent checkpoint. Filing one leaves the script unchanged and records who filed it.
2. Select **Checkpoints** to hide ordinary saves. Search for a name, note, username or exact revision such as `#18`. Use the filter menu to narrow results by author or operation.
3. Use **Compare with** to pick a second version. **Lines** highlights dialogue, choice and translation changes in chronological order. **All changes** also covers the cast, branching rules, world records and other project fields. **Script** shows the selected snapshot.
4. Open **Line history** from a comparison, a paragraph or choice menu, or the clock in **Dialogue**. A line keeps its history across scene splits. **Wording changes only** separates text edits from moves and production changes. Select a language to see its earlier translations. **Inspect changes** shows which fields changed in that save.
5. **Restore wording** copies the selected text into a new revision. Other dialogue, current speakers, links and rules stay in place. The preview identifies approvals to revisit. A changed parenthetical can also affect the next spoken line. Use Undo to reverse the operation as one edit.

Use the separate **Restore** action at the bottom of a project comparison to bring back the entire selected snapshot. It creates a new revision and keeps the intervening versions. If another writer saves first, reopen the project to compare against the new head. The workspace database holds history and checkpoints. Back it up to preserve them.

### Recovering a desktop draft

After an unexpected exit, the desktop app offers **Recover drafts** on the next launch. Select a project and time to compare the last local edits with the revision you were editing. **Decide later** leaves the draft on this computer. Reopen it from **File → Recover drafts**.

For a paged script, select a scene to compare the draft against the original wording. **Resume writing** opens the scene at the last active paragraph. Plotema uses the original revision to restore emphasis between separate edits in the same paragraph. If the project has a newer revision, **Review changes** opens the comparison first. Save the scene to create a revision. When the original scene or revision is unavailable, use **JSON** to keep the editable fields and paragraph order. This file omits production metadata and translations and cannot be imported as a project.

If the app closed while saving a paged scene, it checks the latest version and looks for the first change to that scene within 64 revisions of your draft. This helps detect a completed save even if other authors saved first. If the result is uncertain, compare the draft before saving it again.

For a regular project, choose what to keep.

- Choose **Save as new revision** to keep the edits in the original project's history. If the project has changed, choose **Review changes** to compare and merge the two versions.
- Choose **Save a copy** for a separate project, or **JSON** to keep the draft as a file. An invalid draft may need repair before it can be imported.
- If the edits already appear in history, **Delete local draft** removes the recovery file after confirmation. It leaves saved revisions in place.

While you edit, Plotema periodically writes pending project changes to the `Drafts` folder beside `workspace.sqlite3`. A scene edit can depend on the original revision in that database. Keep the two together. Draft files can contain **unencrypted manuscript text**. Protect the workspace directory and any JSON copies. Workspace backups and project exports exclude pending recovery files.

A crash can still lose the latest keystrokes or text in a form you have yet to apply. If a recovery warning appears, check free space and folder permissions. Wait for **Saved** before closing. Browser sessions do not create desktop recovery files.

### Retrying after a connection failure

If the browser loses its connection while saving, keep the tab open. Reconnect and choose **Try again** in the save alert. Plotema checks whether the server already saved that exact draft. If it did, only subsequent edits need saving. When the server is still on the original revision, the editor can send your current draft. If the saved content has changed independently, choose **Review changes** to compare both versions. Wait for **Saved** before closing the tab. Closing or reloading it can discard unconfirmed edits.

## Reviewing a script

1. Open **Comments** in the top bar. In the margin, choose the speech bubble beside a scene, paragraph or choice. To quote specific words, select them in the script and press **Ctrl+Alt+M** (⇧⌘M on macOS). In the desktop app and shared-password mode, enter a display name. Named server accounts use the signed-in identity.
2. Enter a comment, optionally mark it as high priority and assign it to a name or `@username`. The assignment is a label, with no email or access changes. Filter the queue by status, assignee, scene, priority or changed material. Search includes authors, messages and quoted text.
3. Choose a discussion to reveal the passage. Use **Ctrl+Enter** to post a reply. Updates appear when you refresh or during periodic checks. If another writer changes the script during a review, refresh the script to check the latest wording before posting.
4. A moved paragraph keeps its discussion. If its wording changes, compare the original with the current text. A deleted paragraph leaves the discussion available under **Removed**. Editors can use **More actions → Reattach** to select a new scene, paragraph or choice. The old quote remains in the activity history.
5. Editors can resolve or reopen a regular comment thread. Comments and proposed edits live in the workspace database and survive restoring a previous script revision. Copies, screenplay exports, JSON and portable project bundles omit discussions. Back up the database to keep them.

### Suggesting and deciding on edits

Select words in a paragraph and press **Ctrl+Alt+M** (⇧⌘M on macOS), or open a comment on a whole paragraph or a choice. In the reader, select the words and use the plus icon in the margin. Choose **Suggest an edit** and enter the proposed wording. The comparison shows the change in context. For a shorter line, **Delete selected words** removes just the selection. The resulting paragraph or choice must still contain text.

In a paged script, open **Comments** on a scene to propose a change or review the suggestions for that scene. To find proposals elsewhere, switch the sidebar to **Comments** and filter by **Suggestions**. Opening a result takes you to its discussion.

Use the optional comment to explain the change. **Send suggestion** starts a discussion and leaves the manuscript untouched. In **Comments**, choose **Filter → Suggestions** to work through the queue. Search includes proposed text as well as messages. A reviewer can contribute suggestions and replies. An editor makes the decision.

- **Review edit** shows the result and any approvals that will need attention. This can include final translations and recorded dialogue, including the line following a changed delivery cue. **Accept edit** saves a new revision and closes the discussion in one operation. It keeps formatting outside the replacement and applies the styles shared by the replaced text. In the full editor, **Undo** restores the previous script, including approvals. For a paged script use revision history. The decision stays in the discussion.
- **Decline** closes the discussion without changing the manuscript. Both outcomes keep the original quote, proposal, replies and decision in **Resolved**. Decisions are permanent. Start a new suggestion for a further change.
- A moved paragraph can still receive the edit. A different speaker, paragraph type, choice destination or change anywhere in the original wording blocks acceptance. Review the current passage and make a fresh suggestion. A new reply also requires reopening the confirmation.
- If someone has saved a newer revision, save your work before using **Load latest script**. This command replaces the local undo and redo history. It refuses to overwrite unsaved changes.

### Accept several suggestions together

In a paged script, choose the **Comments** tab beside **Scenes** to review suggestions across the entire project. The **Comments** button above the reader opens the current scene instead.

Use the filters or search to narrow the inbox. Choose **Review suggestions** to see pending edits from every matching page grouped by passage in script order. For example, two reviewers might shorten the opening and rewrite the last question in the same line. Accept both together to preserve the original selection for each edit.

1. Select the proposals you want. **Select non-overlapping edits** skips competing versions, changed or missing passages and threads with an unsent reply. Choose between alternatives yourself. You can combine adjacent selections. A whole paragraph or choice takes one proposal.
2. Check the combined wording. Search within the window to find a passage, author or comment. Selections stay checked when you change the search. Use **Selected** to inspect the passages you picked.
3. Choose **Preview selection** to check every affected passage and see which recordings, translations or approvals need attention. Use **Review edit** to return to a passage with the selection intact.
4. Choose **Accept selection** to save up to 128 edits in one revision. Each discussion keeps its own decision. If the script or a selected discussion has changed since preview, reopen the review to check it again. A failed save leaves all selected discussions open.

In the full editor, **Undo** restores the script and its approvals in one step. Restoring an earlier paged revision restores the entire script, including changes outside this selection. The decisions remain in **Resolved**. Open an accepted discussion to compare the original proposal with the combined wording and jump to the replacement in the script.

## Planning story time

Open **Chronology** to plan when things happen in the world of the story. The script keeps its own reading order. Moving an event leaves the scene order, choices and dialogue timing intact.

- Choose **New event** for backstory or something that happens off screen. Double-click empty space on the timeline to start at a particular time. A duration of zero marks an instant.
- Open **Scene options → Chronology** to find a linked event or draft one from the current scene. You can link several events to one scene. **Add scenes as events** creates unscheduled events for all remaining scenes except omitted ones. Each event takes a snapshot of the scene's title, synopsis, status, cast, location and storylines. Edit the event independently afterward.
- **Day 1** starts at midnight. Day 0 is the preceding day. Use **Calendar** to give Day 1 a date such as `2024-03-01`. Day 0 now falls on February 29. Clearing the date returns to relative days. Story time stays fixed when changing computers or time zones.
- Group the timeline by storylines, characters, locations or branches. Filter by a branch to include events shared across branches. Combine this with a character, location, storyline, scene, status or text search. Open **Event list → Script order** to spot jumps back in time. A clock with a back arrow marks an earlier event in a later scene.
- Under **Must follow**, select an earlier event and enter any minimum gap after its end. Drag a bar or press Shift + Left or Right to preview a move. Shift-click to move several events together. The preview can push dependent events later, even outside the current filter. Check the proposed times and remaining issue count before confirming. One **Undo** reverses the entire move.
- **Continuity** reports missing times on linked prerequisites, unmet gaps and simultaneous appearances of one character at different known locations. A shared event applies to all branches. Two different named branches represent alternatives for location checks. Explicit prerequisites always apply. These are editorial checks and do not simulate playback choices.
- **Export visible events as CSV** includes all matching rows in the selected order across pages. Use a portable project to transfer the editable schedule with the script and media.

### Reviewing a rewrite against the timeline

A scene can cover several events. A conversation at the pier might include a caller who is at sea. Keep separate locations and cast lists where the story needs them.

1. In **Chronology**, filter the events you want to check. Choose **Compare with script** in the toolbar or the selected event’s script section. The comparison covers all matching events across pages. It skips unlinked events and omitted scenes.
2. Select an event to compare its title, description, status and location with the linked scene. Pick individual characters or storylines to add or remove. Cast includes speakers, listeners and explicitly assigned characters. Storylines include direct links and beats. Differences can be deliberate. Plotema compares current values and makes no assumption about which record changed first.
3. Search by event title, scene title, branch or ID. **Select across results** picks one field across all matches. Earlier picks survive filtering. Use **Selected** to inspect the full selection.
4. Check **Continuity** before applying. A new overlap shows the character, both events, locations, times and overlapping duration. The check covers the entire calendar, even events hidden by a filter. For example, adding the caller to the pier event might put them in two places at once. Clear their checkbox to keep the separate appearance at sea. If either report reaches its limit, narrow down the causes in **Chronology → Continuity** before relying on counts.
5. **Apply changes** updates only the selected event fields. The script, calendar times, duration, branch, color and prerequisites stay intact. One **Undo** reverses the batch. Close the comparison to discard the preview.

## Timing a scene

Open **Timing** or choose **Scene timing** in a paragraph's menu. Each script paragraph has a cue. Dialogue appears on speaker tracks. Action and transitions still take time, including between spoken lines.

1. Choose a cue and drag its right edge to change its duration. Drag the body to change the gap before it. The next cues follow. A negative gap starts the cue during the preceding one. Plotema keeps start times in script order and flags overlaps that it had to shorten.
2. With the tracks focused, use Left and Right to select a cue, Up and Down to change tracks, Shift plus Left or Right to move by 100 ms and Alt plus Left or Right to resize by 100 ms. Escape cancels a drag. Drag the ruler to seek or click the time display to enter a value such as `1:04.500`.
3. Upload a recording in **Assets** and choose it under **Audio clip**. Scrub the waveform, set the start offset and select **Fit to audio** to use the remaining recording length. Changing the clip alone leaves the cue duration untouched. An audio link follows the paragraph through changes to its text. Review the recording after a rewrite.
4. Use the controls below the monitor to play the scene, change speed, mute, loop the scene or repeat a single cue. The monitor can show overlapping dialogue and the first reference image attached to the scene. The script stays editable in **Script**. Use **Show in script** to return to the selected paragraph.
5. Choose a subtitle language and review **Timing warnings**. A missing translation falls back to the original in the monitor. Adjust the reading speed limit to suit your audience. **Match reading speed** extends a short line to meet that limit. The limit is a local review setting. It does not certify compliance with a delivery standard.

If the script has translations, use **Audio language** in **Timing** or **Storyboard** to listen to a dub with any subtitle language. The count beside the language shows how many spoken lines in this scene have a recorded take for a final translation. For example, **fr 1/3** plays one French take and leaves two lines silent. Sound effects keep their original offsets. Switching audio pauses at the current position. The selection stays active when you move to another scene, even when it has no matching takes. Omitted scenes skip dubbed dialogue.

Each dub starts at the beginning of its cue and stops at the cue boundary. Changing the listening language leaves the script, cue lengths and subtitle exports untouched. The clip picker and start offset always edit the source.

To check a single line, select it in **Timing** and choose **Check dub** in the inspector. Play the entire take, scrub its waveform and check how much of the end would be cut off or how much silence follows it. **Fit cue to dub** changes the shared cue duration for all languages and shifts later cues. Both audio links and the source offset stay in place. Choose **Original audio** in the inspector to return to the source clip controls. Use the **Audio language** menu to switch the whole scene back to the original recordings.

In a paged script, **Save** commits the current scene’s cue and storyboard changes together. If the connection drops, Plotema checks that particular save. If the check also fails, use **Check save** when the connection returns. **Copy changes** keeps a copy of the pending edits. If the save never arrived, the draft stays open for another attempt.

On returning to the script, **Undo** and **Redo** apply to the last saved timing revision while it remains current. Changes that another writer made before your save stay in place. A later revision invalidates this shortcut.

Use **Export subtitles** for the selected scene, or **Read → Export → Export subtitles** for the current group, range or playback path. The reader skips omitted scenes and their running time. Opening an individual scene in **Timing** explicitly selects it, including an omitted scene. The export writes one subtitle per nonempty spoken paragraph, optionally prefixed by the speaker. It excludes directions, action text, choices and notes. Incomplete translations block a localized export. Draft and review translations are included when filled in.

The player supports up to 16 simultaneous audio cues and displays up to 32 simultaneous paragraphs. Waveforms are available for decodable clips up to five minutes long. Playback timing depends on the device and media loading. Check exported subtitles against the final recording. A portable project includes both the timing and its linked media.

## Cutting a storyboard

Open **Storyboard** from **Go to**, **Timing** or the menu beside a script paragraph. In a new copy of **The Last Signal**, choose **The Night Watch**. On the picture track, jump to `00:07.400`. Eli is speaking while the shot **Recognition** stays on Mara. The sample uses written panels. Add your own images to preview an animatic.

A shot groups the camera settings, people in frame, setup, estimated crew minutes and production notes. A panel describes one timed part of that shot. A shot can span several lines, and several panels can refer to the same line. Crew time is counted once per shot.

1. Choose **New shot** to start with a blank setup or reuse camera settings. Set the framing, movement and lens, add the people on screen and describe the action. Select an existing image or upload one. A script link and an image are both optional.
2. **Draft from cues** appends one shot per selected line. It distributes gaps and overlapping lines across consecutive panels. Review the resulting cuts, especially when people speak at once. Existing shots stay in place.
3. Scrub the picture track or use **Go to time**. Drag a panel's right edge to change its duration and move later panels with it. With the track focused, Left and Right select panels. Hold Shift to change the current duration by 100 ms. Home and End jump to the beginning and end. Zoom in to separate narrow panels.
4. **Split at playhead** divides a panel within its shot. In **Shot actions**, use **Start a new shot here** to turn a panel boundary into a cut. Joining shots keeps all panels and the first shot's metadata. Use Undo to restore the previous arrangement.
5. The animatic plays until both picture and script finish. If sound runs longer, the player holds the last panel. To move a cut onto a linked line, choose **Align cut to cue start** when both adjacent panels can keep a valid duration. Cutting picture leaves dialogue, audio offsets and subtitle timing unchanged.

Use **Shot list → Group by setup** to review coverage together. The original shot numbers and in and out times stay visible. The CSV has one row per panel and uses scene-local shot and panel IDs. Print the HTML boards from a browser. Reports include names, cast, action and camera details. Dialogue is excluded. Enable private notes and embedded images separately. Embedded images are limited to 48 MiB of source data, counting repeated placements.

The current scene export includes an explicitly opened omitted scene. The project export skips omitted scenes unless you opt in. A scene supports 1,000 shots and 3,000 panels. A panel lasts between one millisecond and one hour.

When a script line disappears or moves to another scene, the panel remains in the original cut. Use **Check links** to locate it and **Edit shot and panel** to choose a new line. Deleting a library image detaches it from panels. A portable project carries the edit and linked media. If two editors change the same scene's picture track, review both versions and choose the cut to keep when merging.

## Preparing actor sides

In either editor, open **Characters**, select a role and choose **Actor sides**. You can also start from the selected row in **Character presence**. Sides give an actor the dialogue, action and other voices needed for a reading. Save any pending changes to the character before opening sides. Arranging and saving sides leaves the script and its approvals unchanged.

The same drafts stay available as your project grows into a paged script or returns to the Full editor. Search covers the entire script. Open a scene to read and trim its text. If a revision changes the selected passages, you can compare them across both storage formats and update the existing draft.

1. Find a scene by number, title, heading or words from the script. Start with appearances, narrow to speaking scenes or search all scenes for context. Omitted scenes and scenes with no text stay out of the list.
2. Select a scene title to read it. Use **Start here** and **End here** to include both boundary paragraphs, or select a paragraph number to isolate one line. Choose **Add excerpt**. To add entire scenes in script order, check the scene boxes and choose **Add whole scenes**. Trimming a pending scene removes it from this bulk selection.
3. Select an excerpt to adjust its boundaries in place or add a short **Note for the performer**. Use **Add another passage** for a separate part of the same scene. Excerpts may not overlap. The arrows in **Excerpts** set the order for the reading. A silent appearance gets a warning and can still be included.
4. Open **Preview sides**. Check the public title, role and optional recipient. The role initially uses the selected character's name. Changing characters clears the role and recipient. Each PDF excerpt starts on a new page. Check the page list, then choose **Save PDF** for Letter or A4. Use **Plain text** to preview and save an editable UTF-8 copy without fixed line lengths. A complete simultaneous exchange prints in two columns. Incomplete pairs and the text copy follow script order.

**Check the contents before sending.** The filename uses the public title and role. Both files include scene numbers, script revision, performer notes and any recipient you entered. The generated labels are in English. Other speaker cues use numbered readers by default. You can reveal the other names or include scene headings. Changing a cue leaves names and spoilers in dialogue, action and directions untouched. Review the words, including any public headings. Plotema saves the files locally and does not send them.

**Save draft** keeps the selection, notes and output settings in the workspace database. Project owners and editors can see the internal draft name and recipient. Reviewers cannot open sides. Project JSON and portable project files exclude these drafts. The internal draft name stays out of both actor files. Back up the workspace to keep drafts. A project can hold 256 drafts with up to 200 excerpts and 20,000 paragraphs per selection.

Open **Drafts** to resume a reading. When the script has changed, compare the saved passages with the latest revision. This includes new paragraphs between the original endpoints. Visit every changed excerpt before choosing **Use current script**. Replace missing passages or remove them before printing. If the script changes while you work, use **More actions → Review changes** to keep your notes while comparing versions. Save again to update the draft. If someone else changed the same draft, use **Save a copy** to keep both versions. Export uses the selection on screen and verifies the script revision again at download time.

## Preparing a recording session

Open **Recording** and choose a speaker, or select lines in **Dialogue** and use **Prepare recording**. A session covers one speaker and one language. For translated sessions only approved translations are eligible. Use a public title and role name that the recipient may see. The internal draft name stays in the workspace.

1. Filter the source, add lines and arrange them in studio order. Add a variant when you need another performance of the same line. Choose any cue deliberately, especially where different routes enter a scene. Add the listener, direction and timing required for this reading.
2. **Save draft** keeps the setup for later. **Preview sides** shows the performer’s material. Check the content and issue the session to fix the wording, order, script revision and file names. Issuing does not contact the performer.
3. Use **Export** for printable HTML or the recording CSV. Open the HTML in a browser to print or save a PDF. Each reading has a stable, distinct WAV file name for the studio. Capture audio separately.
4. Log takes, enter the words actually spoken, select a take or request a pickup. **Prepare pickups** makes a new draft for requested retakes and readings affected by script changes. The original delivery stays available. **More actions → Take log CSV** includes private notes and belongs with the production team.
5. Choose **More actions → Update dialogue status** and check the language in the dialog. Review the proposed changes and uncheck any lines to skip. A pickup request takes priority. Otherwise, each variant needs a selected take. Changed lines are excluded. The update creates one undoable script revision and leaves the words intact.

In **Recording order**, choose **Go to read** (#) and enter a number to preview the text and variant. Press Enter to select it or Escape to cancel. With a read focused, use the up and down arrows, Page Up, Page Down, Home or End to move through the session. **Move read** changes the selected read’s position in the draft. Check both numbers before confirming. Save the draft to keep the new order.

In the issued session, **Go to read** uses the number on the performer’s sides even when the queue is filtered. If a read is hidden, **Reveal read** clears only the criteria that hide it. Unfinished take notes stay with their original reads.

Drafts, issued sessions and take logs are workspace data accessible to project editors and owners. They are excluded from project JSON, portable projects and the review reader. Back up the workspace database to retain them.

### Reviewing studio audio

Open an issued session in **Recording**. Use **Import WAVs** to choose or drop one cut file per take. Keep the issued filename or add a suffix such as `_T02` before `.wav`. The suffix identifies the read without overwriting an existing take. Assign other names manually. Create a take or attach audio to an empty take to preserve its notes and spoken text.

- In a hosted workspace, checking files sends them to your server. **Import takes** saves the included files one at a time. Stopping leaves completed imports in place. The same file is skipped if it is already attached to this read.
- Choose up to 2,000 files at once, with up to 128 takes per read. Each WAV can be up to 6 MiB. Use mono or stereo at 8–192 kHz with 16-, 24- or 32-bit PCM or 32-bit float samples.
- In **Audio takes**, choose a performance and a comparison. Switch between A and B at the same playback position. With the waveform focused, press Space to play or pause and the arrow keys to seek by 100 ms. Hold Shift to step by one second. Review warnings for silence, full-scale samples, clips shorter than 100 ms and reads that overrun the time slot.
- **Download original WAV** preserves embedded data that may identify the studio or performer. Use **Download WAV without metadata** for a clean copy. Removing audio keeps the log, clears the selection for that take and leaves any copies already linked to the script intact.

Choose a take in **Take log**, then open **Audio delivery**. A changed read or an outstanding pickup excludes the recording from delivery. Review the selection before confirming. Each ZIP or linking operation accepts up to 32 MiB of selected originals.

- **Export selected WAVs** packages clean copies under their issued filenames. **Audio report CSV** covers the full session, including missing audio, measurements, selection status and original file checksums. It excludes script text and private notes.
- **Link to script** adds clean copies to project media and sets the dialogue clips for the session language in one undoable revision. Select one variant per line. Review replacements for lines with existing audio. Each new clip starts at the beginning. For source recordings, **Match line durations to audio** keeps gaps intact and applies a minimum duration of 100 ms. Translated takes leave the original clip, offset, gap and duration unchanged. Apply recording status separately.

### Keeping language tracks separate

Before linking a translated take or applying its status, back up your workspace and update all installations that open it. Existing projects open with their original recordings. Earlier clients cannot read a revision containing the new language tracks.

1. Issue a separate session for each language. Open **Take log** for a read and use **Preview audio** to hear the current project clip for that language. A translation with no clip of its own starts without audio.
2. To replace a performance, request a pickup in that language, then apply the status. Select the new take, open **Audio delivery → Link to script**, check the replacement and confirm. Update the dialogue status after linking the new audio. The other language tracks stay in place.
3. Export the selected WAVs from each session for delivery. To transfer an editable project with all linked files, choose **Include media files** in the JSONL export. Studio notes and original takes stay in the workspace.

Rewriting a translation or withdrawing its approval marks its recorded performance for a pickup. In the full editor, **Undo** before autosave keeps the original approval. Once the changed translation has been saved, **Undo** restores the original wording and keeps the clip linked for review. Undoing a separate edit leaves the pickup in place. Confirm the take again before using it in a table read.

Replacing the contents of a shared audio file reopens every recorded performance that uses it. Changing the source or its delivery direction can affect every language. Listen to the relevant takes again before confirming. To hear the recorded translations in context, select their language in **Table read**. Use the recording room to audition individual takes and deliver translated performances. The runtime package continues to use source audio.

Original takes remain in the workspace database. Linked copies travel with the portable project and must fit the 6 MiB media limit after their WAV headers are rebuilt.

## Delivering a playable story

Open **File → Delivery** in the Full editor or **Delivery** on the Paged script toolbar to build a standalone story for a game, an interactive reading or a playback test. The editor keeps the build settings while this project is open. **Export build settings** writes a reusable JSON file. **Load build settings** rejects a missing entry scene.

In a Paged script the report, test and download use the saved revision. If another editor saves a change, choose **Load latest** and check the new report before downloading. You can compare an earlier export and return playtest notes even when the project has changed storage formats. A note opens as an unsent discussion on its original passage after the matching package and route have been checked.

A playable package can include up to 10,000 scenes, 100,000 lines and choices combined, and 16 MiB of JSON. These limits apply to the exported selection. For a larger manuscript, choose an entry scene and **Connected scenes** to deliver one branch, or reduce the number of exported languages if size is the limit.

1. Choose an entry scene in **Build**. **Connected scenes** follows every outgoing choice, including branches locked at the start. **All scenes** also includes detached material. Omitted scenes remain playable when included and appear in the report.
2. Select **Localize** and add a language tag such as `fr`. In a Paged script this opens the current scene. You can also follow a finding straight to its scene and recheck the report after saving. In the Full editor, search by wording, speaker, scene or stable ID. A choice shows its destination and the surrounding text. Use **Ctrl+Enter** to move forward or **Ctrl+Shift+Enter** to go back. On macOS use Command. The first translation saves that language in the project.
3. Review each translation. In either mode, search by wording, scene, speaker or ID and filter by type and status. Review the counts before confirming. The batch skips missing translations, placeholder errors, omitted scenes and existing final entries.
   - **Full** — Select **Approve results** in **Localize**. A partial quality report disables approval until you narrow the results enough to complete the checks.
   - **Paged** — Choose **Approve results** (double check mark) in the Delivery toolbar and select a language. Check entries across pages and choose **Mark final**, or leave the selection empty to approve eligible results across every filtered page. Changing the language or filter clears the selection. Long entries show the first 4,096 characters. Open **Localize** in the scene to check their full wording.
   - For a **Missing translation** or **Placeholder mismatch** in the Paged approval preview, choose the pencil beside the row. **Translate scene** opens at that paragraph or choice in the selected language. **Cancel** returns to the same page, filters and checked rows. Saving a correction closes the preview and refreshes Delivery. Reopen **Approve results** to review the new revision. Previously checked rows are cleared and their status stays unchanged unless you edited them.
   - Plotema rechecks editing access when you open a translation from a Delivery warning or the approval preview. If your role has changed to reviewer, reopen the project from the library to continue reading.

   Editing the source returns its approved translations to review. A translated choice keeps its destination and rules. **Line history** can recover its earlier wording in one language.
4. Back in **Build**, select up to 16 languages. The default policy requires a final translation for each included nonblank line, choice caption, published objective title and journal entry. Click **Localize** beside a finding to jump to that entry. **Fall back to source text** permits missing translations and substitutes the source when an approval is required but missing. Clearing **Only use approved translations** explicitly permits draft and review text.
5. Choose **Run test** to check the package. Switch language, inspect enabled choices and compare variables and flags after each step. Click an earlier scene in the route to rewind. **Copy choice IDs** gives a JSON array that the command-line player can replay with `--path`.
6. **Download JSON** writes the exact bytes identified by the report's SHA-256 digest. The package includes source text even in a localized build. Check titles, names, variable definitions, rule labels and chosen content before distribution. Private profiles, notes, discussions and production fields stay in the workspace.

By default the package includes dialogue, choices and published objectives. Private objectives, stage names, author notes and editorial links are excluded. When a build covers only part of the story, stages outside that selection are removed along with any stages that would lose a required prerequisite. **Include action and directions** adds the other script paragraphs. Removing them preserves pauses. **Include audio references** adds hashes, types and offsets for linked clips. Deliver the matching audio files separately. The host handles scheduling, sound and presentation.

### Checking dialogue audio before delivery

In **Build**, turn on **Include audio references** and choose a **Dialogue audio** policy. The report counts nonblank dialogue lines in the selected scenes. Two lines can share a recording, so the number of ready lines can exceed the number of distinct clips.

When you choose delivery languages, the report shows the original recordings and **Dubbing for final translations** separately. Each language uses the same count of spoken lines in scope. A dub counts when the final translation for that exact language has a linked take marked **Recorded**. Pickups, drafts and missing translations stay out of the count. Check the performances in **Table read** and deliver the translated WAVs separately from the recording room.

Every game language shares the original audio references. The dialogue audio policy checks the original recordings only. An incomplete dub does not block a build.

- **Recorded lines only** is selected when you enable audio. Lines without a linked clip marked **Recorded** keep their text and timing, with the audio reference omitted.
- **Require every line** blocks playback tests and export until every spoken line has a linked clip and is marked **Recorded**. Follow a finding to the line in the script. For a rewritten line, review the pickup in **Recording**, link the replacement take and check the report again.
- **All linked clips** includes clips awaiting confirmation or a pickup. Older settings with `"audio": true` and no `audioPolicy` keep this behavior. The settings values for the three modes are `recorded`, `complete` and `linked`, respectively.

For a pickup, use **Link to script** before **Update dialogue status**. If the line already has a clip and the session has selected WAVs, the studio checks that the linked clip matches one of those takes. It accepts both the original WAV and the copy with metadata removed. Other eligible lines can still be confirmed while a replacement is pending.

The build checks the source dialogue's recording status and clip link. Manual status edits outside the studio do not compare audio. Listen to the takes to verify the performance and wording. Translations share these audio references. Allowing a translation to fall back to the source text leaves the recording requirement in effect.

### Sending an offline playtest

To ask a reader to try a branch, open **File → Delivery → Build**. Pick the entry scene, language and scope. Turn on **Include action and directions** if the reader needs visual context. Prose imported from Twee can be entirely in action paragraphs. If the build warns that it contains no script paragraphs, review the directions for private material before including them. Resolve blocking issues, then choose **Download HTML**. Open the downloaded file and try each branch before sharing it. Keep the file alongside your build settings and the matching project revision.

- Send the HTML file to the reader. It runs locally in a modern browser with JavaScript and WebAssembly enabled. No account, installation or network access is needed. Download the file before opening it if a mail or chat preview disables scripts.
- Click a choice or use **1** through **9**. **Back** restores the previous decision and its effects. The journal shows updates from published objectives. Choose **Language** to read a translation. Any missing translation that the build allowed falls back to the source and carries a label.
- **Save route** downloads a JSON file containing the package fingerprint, selected language, ordered choice IDs and any feedback you added. Closing the page discards unsaved progress. Use **Settings → Load route** in the same HTML file to resume.
- To reproduce a reader's decisions, open **Delivery → Test build → Load route** in the editor and select the returned JSON file. Inspect the visited scenes, flags, variables and journal. Jump back to any visit to explore another outcome. This does not edit the script.

The player checks the SHA-256 fingerprint of the compiled package and replays each choice from the entry scene. A different revision, project copy or build scope can produce a different fingerprint. If the editor has moved on, open the original HTML file to review a returned route. An invalid or mismatched route leaves the current test untouched.

**Review the full contents before sharing.** Readers can inspect all branches included in the file, even choices they cannot take during play. The HTML contains source text, selected translations, rules and the same runtime data as **Download JSON**. Audio files stay outside the export. **Settings → Source code** downloads the [reader's program sources and notices](../crates/reader/README.md).

### Reviewing feedback from several branches

A reader can take a call, comment on the next choice, rewind and check the logbook instead. When both routes lead back to the same room, the author can see which question was available after the call and what the reader saw in the other version.

1. In the HTML file, open **Feedback**. Choose **Add comment · Scene** for a general observation about this visit. Use a speech bubble beside a line or a choice to point to that exact text.
2. Pick **Question**, **Problem**, **Highlight** or **Comment**. Write the note and choose **Save** or press **Ctrl+Enter** (**Command+Enter** on macOS). Saving a comment keeps it in the open page. You can edit or delete it in **Feedback**.
3. Choose **Save route** to download the file before closing the page. It contains **all feedback and the paths to those notes**, even after going back or restarting. Review the list before sharing. To keep two tests separate, open a fresh copy of the HTML for the second test.
4. Open the returned JSON in **Delivery → Test build → Load route**. Search by wording, scene title or language code and filter by reaction. **Replay visit** restores the note's route and language, highlights the passage and shows the available choices, variables and journal. **Return to saved route** restores the reader's last saved position.
5. Choose **Draft comment** to bring one note to the corresponding scene, line or choice. Check the quote and revise the draft before sending it under your workspace identity. The script stays unchanged. Return to **Delivery → Test build** to continue reviewing the same build. Keep the JSON for the next session.

Each route holds up to 128 comments of 2,000 characters each. Their paths may contain up to 100,000 choices in total, and the notes including their paths must fit in 2 MiB. If you reach a limit, save your route before removing older comments. Earlier files without feedback still open. Use the current reader or editor to load a file containing feedback.

### Automated builds

Build the two command-line programs from the repository root. Add `target/release` to your PATH or use the full executable paths. On Windows the executables end in `.exe`. Use project JSON, a portable project or a paged JSON Lines export and the settings saved in **Build**.

```sh
cargo build --locked --release -p plotema-core -p plotema-runtime --bins
plotema-build story.plotema --options story.options.json --check
plotema-build story.plotema --options story.options.json --output story.runtime.json
plotema-runtime validate story.runtime.json
plotema-runtime play story.runtime.json --interactive
```

With `--check`, the compiler prints the JSON report on standard output. Otherwise it sends the report to standard error and writes the package to standard output or a new file. It refuses to overwrite an existing destination. Exit code 0 means success, 1 means a delivery check blocked the build and 2 means invalid input or an I/O failure. A dash in place of the project path reads standard input. Without an options file the default is connected scenes, dialogue and choice text in the source language, and no audio references.

For a paged script, record the workspace revision, settings and SHA-256 from the same **Delivery** report when exporting the source. A JSON Lines transfer resets its revision to zero. Pass the original revision to reproduce that package, then compare the reported SHA-256 before reusing a saved position. The number alone cannot establish that the source and settings match. For example, for revision 42 use the following commands.

```sh
plotema-build story.jsonl --revision 42 --options story.options.json --check
plotema-build story.jsonl --revision 42 --options story.options.json --output story.runtime.json
plotema-build story.jsonl --revision 42 --responses --options story.responses.options.json --check
```

Files ending in `.jsonl` are detected automatically. Use `--paged` with other extensions or with `-` for standard input. The compiler checks every scene before writing output, including disconnected branches. Larger inputs use temporary storage for the scene records. Allow space for the transfer on the temporary volume. The runtime package limits still apply to the selected output.

For a response bank, use the settings from **Reactive dialogue → Export responses**. The `--responses` option requires `--options`. Replay an [event trace](../crates/runtime/README.md#reactive-dialogue) with keys from that bank and absolute times in milliseconds.

```sh
plotema-build story.plotema --responses --options story.responses.options.json --check
plotema-build story.plotema --responses --options story.responses.options.json --output story.responses.json
plotema-runtime responses story.responses.json --trace events.json
```

See the [runtime guide](../crates/runtime/README.md) for a sample, Rust integration, variable overrides and saved sessions. Resume requires identical package bytes. To upgrade an existing checkpoint, use [explicit save migration](../crates/runtime/README.md#migrating-a-saved-position). Keep the editable project separately for future revisions.

### Connecting a game engine

In **Delivery → Build → Game engine**, select a target to download the validated story with a stable filename. Keep the source path unchanged to reimport later revisions. The regular JSON download still includes the revision in its filename.

| Target | Build the integration | In the engine |
| --- | --- | --- |
| [Unreal Engine](../integrations/unreal/README.md) | `npm run package:unreal` | Import the `.plotemastory` file and assign the asset to a Plotema Component. Use Blueprint events to render lines and choices. |
| [Unity](../integrations/unity/README.md) | `npm run package:unity` | Assign the `.json` TextAsset to a Story Player. Optionally follow reimports during Play Mode. |

To update a game with a previously exported story, choose **Game engine → Story update**. Select the saved revision you shipped. Plotema uses the current build settings for both versions, so check the earlier SHA-256 against the file installed in the game. If it differs, [generate the update from the actual exports](../crates/runtime/README.md#delivering-a-story-update). The editor offers a `.plotemaupdate` only when it is smaller than the full export. It includes story changes and references to external media. Distribute the media separately.

The engine checks the original bytes, rebuilds the new story and attempts to carry over the player's position. If a state change is incompatible, the player can continue on the old version. After success, save the updated story and its checkpoint together. Keep the originals for recovery.

Both packages include a ferry sample and use the same compiled story bytes, Rust player and save format. For other hosts, see the [native runtime interface](../crates/native/README.md) and [C header](../crates/native/plotema.h). The [Godot bridge](../integrations/godot) consumes reactive response banks.

## Workspace backups

On desktop, open **File → Workspace backups** or use **Workspace backups** in Projects. A `.plotema-backup` contains all saved projects, including archived projects, their history, uploaded media, comments, recording takes, saved project templates, scene assignments, their history and private drafts stored in this workspace. Changes still in an open form or an unfinished recording are outside the snapshot. Device preferences and backup schedules stay on the original device.

**Keep backups private.** They are unencrypted. Choose protected storage on a separate drive and keep an offline copy. Allow space for both the snapshot and the archive during creation, and another database image in temporary storage during verification. Only open backups from trusted sources.

**Before upgrading**, make and check a backup with your current version. Opening an older workspace adds any missing tables for project templates, script collections, character views and assignment history. Use the updated backup tools for the migrated workspace and any backups made from it. Keep the earlier backup if you need to return to the previous version.

If the workspace contains missing or damaged media, a new backup or a first switch to managed project access can fail. Keep the original workspace intact. Verify an earlier backup and restore it to a separate location before comparing projects and retrieving missing material.

### Make and check a backup

1. Choose **Back up now**. Give the backup a new filename. The default name uses UTC. Existing files are never replaced.
2. Review the date, size and counts in the confirmation. Save the SHA-256 value separately if you need to identify the original snapshot later. It covers the archive header fields and database image, so a checksum over the entire file will differ.
3. Use **Check a backup** to verify a file again. Compare the digest against your own record. Plotema checks the archive, database integrity, current project heads and file references in earlier revisions. It checks each stored media file against its format signature and SHA-256 digest. These checks cannot establish who made the backup or confirm that a recording plays correctly. Rehearse a restore and check important older revisions and recordings too.

### Schedule automatic copies

Choose **Set up automatic backups**, select an interval of 15 minutes, 1 hour, 6 hours or 24 hours, choose 3, 7, 14 or 30 copies, then **Choose backup folder**. Plotema creates its own subfolder and makes the first backup. While the app is open, it checks for saved changes on that schedule. The first due check after a restart may make a new copy even without edits. Use **Run now** to force another copy.

After a successful backup, Plotema retires older tracked copies beyond your limit. Manual backups stay separate. If the drive disconnects, reconnect it and use **Run now**. Choosing another folder starts a new history and leaves the previous files in place. You can still check those files individually. **Edit schedule → Turn off automatic backups** leaves existing copies on disk.

### Recover into a separate window

1. Choose a history entry or **Check a backup**. This option is also available on the desktop startup error screen if the original database cannot open.
2. Verify the details and choose **Restore a copy**. Pick a private parent directory. Plotema creates a new `Plotema Recovery …` folder, leaving your open workspace untouched.
3. Choose **Open this copy**. The **Recovered workspace** indicator identifies the new window. Edits there belong to the copy and its schedule starts off. To return to it later, choose **Open a recovered folder** and select that folder. Keep its hidden marker with the database.
4. To bring just one recovered project into the original workspace, export it as a `.plotema` file from the recovered window and import it in the original window. Keep the recovered workspace for the full revision history.

Use a matching Plotema release when recovering. For a hosted workspace, the administrator runs [plotema-backup on the database host](hosting.md#backup-and-recovery). Web accounts cannot download or restore an entire workspace. The desktop app refuses to restore workspaces with managed access.

## Working copies and handoffs

| Format | What travels |
| --- | --- |
| `.plotema` | Current project including the media it references. Use this to transfer work between machines. |
| JSON | Project data, stable internal IDs, editorial notes and media references. The media bytes stay in the workspace. |
| PDF | Selected pages with embedded fonts, scene bookmarks and the chosen title details. |
| Fountain and FDX | Linear screenplay exchange with title details, scene numbers, inline emphasis, dual dialogue and manual breaks. Optionally include outline headings, summaries and branch notes. FDX support is experimental. Check layout in the receiving editor. |
| CSV | Production data, cast reports or a translation batch. Review returned translations against source IDs and context before applying. |
| Actor brief | A text file with the character name, selected profile fields and optional dialogue. Only final lines are selected by default. Check the preview for story spoilers. |

A project export includes only the current revision. Preserve a [workspace backup](#workspace-backups) for complete history. The database is unencrypted. Uploaded media remains available to older revisions after removal from the current project. There is no automatic garbage collection. Keep workspace and project files private unless you intend to share their full contents.

For the full editor, the current limits are 10,000 scenes, 10,000 groups, 12 levels of nesting, 100,000 script blocks and choices combined, 8 MiB of project JSON, 6 MiB per media file and 128 MiB of media per portable bundle. Supported files include PNG, JPEG, WebP, MP3, WAV, Ogg, PDF and UTF-8 plain text. Decoding depends on the platform. For model constraints, boolean flag syntax, diagnostic bounds, CSV columns and importer behavior, see the [Rust core contract](../crates/core/README.md).

## Editor controls

| Shortcut | Action |
| --- | --- |
| Enter / Shift+Enter | Start a new block / insert a line break |
| Tab | Cycle the paragraph type by default. See [Writing keys](#choosing-what-enter-and-tab-do). |
| Ctrl+Space or ⇧⌘Space on macOS | Show writing suggestions at the caret |
| Ctrl+1 through Ctrl+4 | Action, dialogue, parenthetical, transition |
| F2 or Ctrl+2 in dialogue | Choose a speaker or change voice placement |
| Ctrl+Alt+V | Preview and insert script paragraphs or scenes |
| Ctrl+Alt+X | Toggle saved passages in the script editor |
| Ctrl+Shift+X | Preview cutting the selected paragraphs into the library |
| Ctrl+G / Ctrl+Shift+P | Go to a view or record / browse commands |
| Ctrl+[ / Ctrl+] | Go back / go forward |
| Ctrl+Alt+B | Bookmark the current location or edit its bookmark |
| Ctrl+D in Go to | Bookmark the highlighted result or edit its bookmark |
| Ctrl+K or Ctrl+F / Ctrl+H (⇧⌘F on macOS) | Search the project / preview replacements |
| Ctrl+B / Ctrl+I / Ctrl+U in a script paragraph | Toggle bold / italic / underline |
| Ctrl+B outside a script paragraph / Ctrl+J | Toggle the outline / bottom panel |
| Arrow keys / Home / End | Navigate outline rows while a row has focus |
| Alt+Up / Alt+Down | Move the focused scene or group among its siblings |
| Ctrl+Alt+T | Tag a selected passage or open the scene breakdown |
| Ctrl+Alt+M or ⇧⌘M on macOS | Comment on selected text or the active paragraph |
| Ctrl+Enter | Play from the current scene or send a reply in Comments |
| Ctrl+P | Preview screenplay pages |
| Ctrl+S | Save immediately |
| Ctrl+, | Open settings in the desktop editor |
| Ctrl+Q | Save and quit the desktop editor |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |

In the desktop editor, **File → Quit Plotema** and closing the window both wait for pending project edits to save. If another window has saved a newer revision, the editor stays open so you can resolve the conflict or save a copy. Apply changes in open forms before quitting. Forced termination can still lose edits.

Open **Tools → Keyboard shortcuts** to search by command, category or key combination. For example, enter `Ctrl+H` on Windows or Linux, or `Cmd+Shift+F` on macOS, to find **Replace**.

On macOS, use Command (⌘) for Ctrl and Option (⌥) for Alt unless a separate shortcut is listed. ⇧ means Shift. Some browsers reserve shortcuts. The menus provide equivalent actions. Settings include dark and light appearance, writing font and size, and interface language. The default is English. Interface language and dialogue translation are independent.

## Architecture and checks

The [Rust core](../crates/core) owns persistence, validation, story analysis, playback and interchange. The [Tauri desktop shell](../src-tauri) and [Axum server](../crates/server) call that core. The shared [React and TypeScript interface](../src) uses the free HeroUI v3 components, Tailwind CSS and the project theme. Domain-specific surfaces include the graph, manuscript and storyline board.

```sh
rustup target add wasm32-unknown-unknown
cargo fmt --all -- --check
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
npm run test:unit
npm run build
cargo build --locked --release -p plotema-server -p plotema-core --bin plotema-server --bin plotema-script
npx playwright install chromium
npm test
```

The browser tests need Node.js 24.7 or later for the test accounts. They use a fresh database and a loopback server on port 18787. Named account tests launch a separate server on an ephemeral loopback port. Windows uses installed Chrome when it is available at its standard path. After packaging on Windows, run `node tests/desktop.windows.mjs` to check a native launch, persistence and restart in an isolated workspace.

To exercise the embedded interface, run `npm run build` and then `cargo run --locked --release -p plotema --example desktop_check --features tauri/custom-protocol`. On headless Linux, prefix the Cargo command with `xvfb-run -a dbus-run-session --`. This check launches the desktop shell in a temporary workspace. It edits a paragraph, closes the window, checks the text after a restart and verifies that a competing edit keeps the draft open. The example is separate from the packaged application.

## License

[GNU Affero General Public License, version 3 only](../LICENSE). Font notices are included for [Public Sans](../public/licenses/public-sans.txt), [Courier Prime](../public/licenses/courier-prime.txt) and [Droid Sans Fallback](../public/licenses/droid-sans-fallback.txt).

The web build writes its JavaScript dependency notices to `dist/licenses/dependencies.txt`. The offline reader's source archive and both engine packages include the [Rust story runtime notices](../public/licenses/story-runtime.txt). Unity calls this file `Third Party Notices.txt`. Unreal stages `ThirdParty/NOTICES.txt` and `LICENSE` alongside the plugin in a packaged game.

The desktop and server builds include the [native Rust notices](../public/licenses/native.txt) for the editor, server and command-line tools. The inventory includes Cargo dependencies for Windows x64, Linux x64 and macOS on Intel and Apple Silicon. The Windows x64 build links the static WebView2 loader. The inventory includes the [Microsoft.Web.WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) license and notices alongside the Rust binding. Check separately installed components, including the WebView2 Runtime, when distributing an installer.

After updating Rust dependencies, run `cargo fetch --locked` to populate the local cache, then `node scripts/runtime-notices.mjs --check` and `node scripts/native-notices.mjs --check`. Run the same scripts without `--check` to refresh the notices. If a crate omits its notice, verify the upstream document at the exact release commit and review [the pinned sources](../scripts/native-notices/sources.json). If the loader changes, match its bytes to `build/native/x64/WebView2LoaderStatic.lib` in the corresponding NuGet package. Refresh the two `webview2-loader-*.txt` files from the package root, normalize line endings and trailing whitespace, and update the package link and checksums in [the generator](../scripts/native-notices.mjs). Review the generated changes and repeat both checks before rebuilding packages.

The editor uses Plotema Script Sans Italic for inline text and parentheticals in the sans serif setting. The two WOFF2 subsets derive from [Public Sans](../public/licenses/public-sans.txt) under the SIL Open Font License 1.1. They use the Latin and Latin Extended italics from `@fontsource-variable/public-sans` 5.3.1 at weight 400. Each mapped glyph keeps its italic outline and takes the corresponding upright advance width so that the text and caret agree.
