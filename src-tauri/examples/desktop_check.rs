//! Exercise the embedded editor in a real system WebView. This example runs
//! separately from the product and never needs an automation command in IPC.
use plotema_core::Store;
use serde_json::{Value, json};
use std::{
    env, fs,
    path::Path,
    process::{self, Command},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, RunEvent, WebviewWindow};

const SAVED: &str = "The last ferry leaves at nine.";
const LOCAL: &str = "Wait for the lighthouse keeper.";
const RECOVERED: &str = "The floodlights have gone out.";
const REMOTE: &str = "An edit from another window.";
const LINE: &str = "document.querySelector('.manuscript .paragraph textarea')";

fn project(dir: &Path) -> (Store, Value) {
    let mut store = Store::open(dir.join("workspace.sqlite3")).unwrap();
    let list = store.call("list", json!({})).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    let project = store.call("get", json!({"id": list[0]["id"]})).unwrap();
    (store, project)
}

fn evaluate(window: &WebviewWindow, js: &str) -> bool {
    let (send, receive) = mpsc::channel();
    window
        .eval_with_callback(js, move |result| {
            let _ = send.send(result);
        })
        .unwrap();
    // WebKitGTK queues scripts without retaining callbacks during initial
    // navigation. Only read-only predicates in wait() are retried.
    match receive.recv_timeout(Duration::from_secs(8)) {
        Ok(value) => value == "true",
        Err(mpsc::RecvTimeoutError::Disconnected) => false,
        Err(mpsc::RecvTimeoutError::Timeout) => panic!("WebView did not respond"),
    }
}

fn wait(window: &WebviewWindow, condition: &str) {
    let start = Instant::now();
    while !evaluate(window, condition) {
        assert!(
            start.elapsed() < Duration::from_secs(25),
            "Timed out waiting for {condition}"
        );
        thread::sleep(Duration::from_millis(80));
    }
}

fn edit(window: &WebviewWindow, value: &str) {
    edit_field(window, LINE, value);
}

fn edit_field(window: &WebviewWindow, field: &str, value: &str) {
    // Use the native setter so that React receives the same change as typing.
    let text = json!(value);
    let js = format!(
        r#"(() => {{
        const line = {field}
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(line, {text})
        line.dispatchEvent(new Event('input', {{bubbles:true}}))
        return line.value === {text}
    }})()"#
    );
    assert!(evaluate(window, &js), "Could not edit the manuscript");
}

fn click(window: &WebviewWindow, selector: &str) {
    let button = format!("document.querySelector({})", json!(selector));
    wait(window, &format!("Boolean({button}) && !{button}.disabled"));
    assert!(evaluate(window, &format!("({button}.click(), true)")));
}

fn click_text(window: &WebviewWindow, selector: &str, label: &str) {
    let button = format!(
        "[...document.querySelectorAll({})].find(el => el.textContent.trim() === {})",
        json!(selector),
        json!(label)
    );
    wait(window, &format!("{button}?.disabled === false"));
    assert!(evaluate(window, &format!("({button}.click(), true)")));
}

fn check_script_toolbar(window: &WebviewWindow) {
    wait(
        window,
        r#"(() => {
            const bar = document.querySelector('.script-pane [role=toolbar]')
            return !!bar?.clientWidth && bar.scrollWidth <= bar.clientWidth &&
                !!bar.querySelector('.script-overflow')
        })()"#,
    );
    assert!(
        evaluate(
            window,
            r#"(() => {
                const input = document.querySelector('.manuscript .paragraph textarea')
                input.focus()
                input.setSelectionRange(1, 4)
                return input === document.activeElement && input.selectionEnd === 4
            })()"#
        ),
        "Could not select text in the desktop manuscript"
    );
    // Let the WebView process focus and selection events between key presses.
    for (key, expected) in [
        ("F10", "document.activeElement.closest('.st-bar') !== null"),
        ("End", "document.activeElement.matches('.script-overflow')"),
        (
            "Escape",
            "document.activeElement.matches('.manuscript .paragraph textarea')",
        ),
    ] {
        let js = format!(
            "(() => {{ document.activeElement.dispatchEvent(new KeyboardEvent('keydown', \
             {{ key: '{key}', altKey: {}, bubbles: true, cancelable: true }})); return true }})()",
            key == "F10"
        );
        assert!(evaluate(window, &js));
        assert!(evaluate(window, expected), "Unexpected focus after {key}");
    }
    assert!(
        evaluate(
            window,
            "document.activeElement.selectionStart === 1 && document.activeElement.selectionEnd === 4"
        ),
        "Returning from the toolbar lost the original selection"
    );
}

fn open_reader(window: &WebviewWindow) {
    click(window, "button.project-select");
    wait(window, "Boolean(document.querySelector('[role=menuitem]'))");
    assert!(evaluate(
        window,
        r#"(() => {
            const projects = [...document.querySelectorAll('[role=menuitem]')]
              .find(item => item.textContent.trim() === 'Projects')
            if (!projects) return false
            projects.click()
            return true
        })()"#
    ));
    click(window, "button[aria-label^='Read script']");
}

fn browse(window: &WebviewWindow) {
    open_reader(window);
    wait(
        window,
        &format!(
            "document.querySelector('.script-browser .read-chapter')?.textContent.includes({}) === true",
            json!(SAVED)
        ),
    );
    if evaluate(
        window,
        "Boolean(document.querySelector('.script-browser button[aria-label=\"Next page of scenes\"]:enabled'))",
    ) {
        click(
            window,
            ".script-browser button[aria-label='Next page of scenes']",
        );
        wait(
            window,
            "document.querySelector('.script-browser .read-chapter')?.textContent.includes('Watch 40, signal 0.') === true",
        );
    } else {
        click(window, ".script-browser button[aria-label='Next scene']");
        wait(
            window,
            "document.querySelector('.script-browser [aria-selected=true] .pg-num')?.textContent === '02'",
        );
    }
    click(
        window,
        ".script-browser button[aria-label='Open scene in script']",
    );
    wait(
        window,
        &format!(
            "!document.querySelector('.script-browser') && Boolean({LINE}?.value) && {LINE}.value !== {}",
            json!(SAVED)
        ),
    );
}

fn check_engine_menu(window: &WebviewWindow) {
    // Exercise the embedded build and its Rust-backed report without opening
    // a native Save As dialog in a headless test.
    assert!(evaluate(
        window,
        r#"(() => {
            const tab = [...document.querySelectorAll('[role=tab]')]
                .find(el => (el.getAttribute('aria-label') || el.textContent.trim()) === 'Delivery')
            if (!tab) return false
            tab.click()
            return true
        })()"#
    ));
    wait(
        window,
        "document.querySelector('.dl-hash code')?.textContent.length === 64",
    );
    // The large script consists entirely of action lines in disconnected
    // scenes. Include them so this checks the full export on both fixtures.
    assert!(evaluate(
        window,
        r#"(() => {
            const all = [...document.querySelectorAll('.dl-workspace button')]
                .find(el => el.textContent.trim() === 'All scenes')
            if (!all) return false
            all.click()
            return true
        })()"#
    ));
    click(window, "[title='Include action and directions']");
    wait(
        window,
        r#"document.querySelector('.dl-hash code')?.textContent.length === 64 &&
            [...document.querySelectorAll('.dl-workspace button')].some(el =>
                el.textContent.trim() === 'All scenes' && el.getAttribute('aria-pressed') === 'true')"#,
    );
    click(window, ".dl-actions button[aria-label='Game engine']");
    wait(
        window,
        r#"(() => {
            const items = [...document.querySelectorAll('[role=menuitem]')]
                .filter(el => el.getAttribute('aria-disabled') !== 'true')
                .map(el => el.textContent.trim())
            return items.includes('Unreal Engine (.plotemastory)') && items.includes('Unity (.json)')
                && items.includes('Story update')
        })()"#,
    );
    assert!(evaluate(
        window,
        r#"(() => {
            const item = [...document.querySelectorAll('[role=menuitem]')]
                .find(el => el.textContent.trim() === 'Story update')
            if (!item) return false
            item.click()
            return true
        })()"#
    ));
    wait(
        window,
        r#"(() => {
            const digest = document.querySelector('.dl-hash code')?.textContent
            const hashes = document.querySelectorAll('.dl-update-checks code')
            return hashes.length === 2 && hashes[0].textContent.length === 64 &&
                hashes[1].textContent === digest && hashes[0].textContent !== digest
        })()"#,
    );
}

fn correct_paragraph(window: &WebviewWindow, paged: bool) {
    if paged {
        click(window, ".library-item button.project-row");
        wait(
            window,
            "Boolean(document.querySelector('.script-browser .read-chapter'))",
        );
        assert!(evaluate(
            window,
            "!document.querySelector('.script-browser button[aria-label=\"Open scene in script\"]')"
        ));
    } else {
        open_reader(window);
    }
    click(
        window,
        ".script-browser button[aria-label='Next page of scenes']",
    );
    wait(
        window,
        if paged {
            "Boolean(document.querySelector('.script-browser .read-chapter')) && Number(document.querySelector('.script-browser [aria-selected=true] .pg-num')?.textContent) === 41"
        } else {
            "document.querySelector('.script-browser .read-chapter')?.textContent.includes('Watch 40, signal 0.') === true"
        },
    );
    click(window, ".pg-edit-paragraph");
    wait(
        window,
        "Boolean(document.querySelector('.pg-rewrite textarea'))",
    );
    let input = format!(
        r#"(() => {{
        const el = document.querySelector('.pg-rewrite textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el,{})
        el.dispatchEvent(new Event('input',{{bubbles:true}}))
        return true
    }})()"#,
        json!(LOCAL)
    );
    assert!(evaluate(window, &input));
    const ACCEPT: &str = ".pg-rewrite .modal__footer button:last-of-type";
    wait(
        window,
        "Boolean(document.querySelector('.pg-rewrite .modal__footer button:last-of-type:enabled'))",
    );
    window.close().unwrap();
    wait(
        window,
        "document.querySelector('.pg-rewrite [role=alert]')?.textContent === 'Unsaved changes'",
    );
    click(window, ACCEPT);
    wait(
        window,
        "!document.querySelector('.pg-rewrite [role=alert]')",
    );
    click(window, ACCEPT);
    wait(
        window,
        &format!(
            "document.querySelector('.script-browser [data-current-line] p')?.textContent === {}",
            json!(LOCAL)
        ),
    );
    window.close().unwrap();
}

const TRANSLATION: &str = "The harbour light fades into the fog.";

fn check_translation(window: &WebviewWindow, reopen: bool) {
    click(window, ".library-item button.project-row");
    click(window, ".script-browser .pg-translate");
    let input = |selector: &str, text: &str| {
        let field = format!("document.querySelector({})", json!(selector));
        wait(window, &format!("Boolean({field}) && !{field}.disabled"));
        assert!(evaluate(
            window,
            &format!(
                r#"(() => {{
          const field = {field}
          const value = {}
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value)
          field.dispatchEvent(new Event('input',{{bubbles:true}}))
          return field.value === value
        }})()"#,
                json!(text)
            )
        ));
    };
    input(
        ".pg-loc-filters input[role=combobox]",
        if reopen { "en-gb" } else { "en-GB" },
    );
    if reopen {
        wait(
            window,
            &format!(
                "document.querySelector('.pg-loc-list textarea')?.value === {}",
                json!(TRANSLATION)
            ),
        );
        input(".pg-loc-filters input[type=search]", TRANSLATION);
        click(window, ".pg-loc-filters > button");
        wait(
            window,
            &format!(
                "document.querySelector('.pg-list mark')?.textContent === {} && document.querySelectorAll('.pg-list [role=option]').length === 1",
                json!(TRANSLATION)
            ),
        );
    } else {
        input(".pg-loc-list textarea", TRANSLATION);
        click(window, ".pg-translations footer button:last-of-type");
        wait(
            window,
            "!document.querySelector('.pg-translations') && document.querySelector('.pg-head small')?.textContent.includes('Revision 2 ')",
        );
    }
    window.close().unwrap();
}

fn recast_dialogue(window: &WebviewWindow) {
    wait(
        window,
        "Boolean(document.querySelector('.scene-writer .dialogue .speaker:enabled'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const line = document.querySelector('.scene-writer .dialogue textarea')
        line.focus()
        line.setSelectionRange(1, 6, 'backward')
        line.dispatchEvent(new KeyboardEvent("keydown", {key:"F2", bubbles:true, cancelable:true}))
        return true
    })()"#
    ));
    wait(
        window,
        "document.querySelectorAll('.speaker-dialog .speaker-match').length === 40",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const search = document.querySelector('.speaker-dialog input')
        search.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search, 'lookout')
        search.dispatchEvent(new Event("input",{bubbles:true}))
        return true
    })()"#
    ));
    wait(
        window,
        "document.querySelector('.speaker-dialog .speaker-match strong')?.textContent === 'Pilot 84'",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const search = document.querySelector('.speaker-dialog input')
        search.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}))
        return true
    })()"#
    ));
    wait(
        window,
        r#"(() => {
        const line = document.querySelector('.scene-writer .dialogue textarea')
        return document.querySelector('.scene-writer .dialogue .speaker')?.textContent.trim() === 'Pilot 84'
            && document.activeElement === line && line.selectionStart === 1 && line.selectionEnd === 6
            && line.selectionDirection === 'backward'
    })()"#,
    );
}

const BRIEF: &str = "Wait until the harbor light goes out.";

fn assign_while_writing(window: &WebviewWindow) {
    let narrow = evaluate(window, "!document.querySelector('.sw-main aside')");
    if narrow {
        click(window, ".sw-head button[aria-label='Scene details']");
    }
    click(window, ".scene-writer .sb-assign");
    wait(
        window,
        "Boolean(document.querySelector('.sa-paged textarea'))",
    );
    assert!(evaluate(
        window,
        &format!(
            r#"(() => {{
                const field = document.querySelector('.sa-paged textarea')
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, {})
                field.dispatchEvent(new Event('input', {{bubbles:true}}))
                return true
            }})()"#,
            json!(BRIEF)
        )
    ));
    click(window, ".sa-paged .ax-footer button:last-of-type");
    wait(window, "!document.querySelector('.sa-paged')");
    wait(window, "!document.hidden");
    wait(
        window,
        &format!(
            "document.querySelector('.sb-brief p')?.textContent === {}",
            json!(BRIEF)
        ),
    );
    assert!(evaluate(
        window,
        "document.querySelector('.sw-state')?.textContent === 'Unsaved changes'"
    ));
    if narrow {
        click(window, ".sw-head button[aria-label='Scene details']");
    }
}

fn check_paged_reference(window: &WebviewWindow) {
    click(window, ".sw-head button[aria-label='Toggle split view']");
    click(window, ".sw-ref-results button:nth-of-type(2)");
    wait(
        window,
        "document.querySelector('.sw-reference .ref-heading h2')?.textContent === 'Night watch 1'",
    );
    wait(
        window,
        "document.querySelector('.sw-reference .rsheet-line')?.textContent.includes('Watch 1, signal 0.')",
    );
    let swap = ".sw-reference button[aria-label='Swap views']";
    click(window, swap);
    wait(
        window,
        "document.querySelector('.sw-head strong')?.textContent === 'Night watch 1'",
    );
    click(window, swap);
    wait(
        window,
        &format!(
            "document.querySelector('.scene-writer textarea[aria-label=\"Action 2\"]')?.value === {}",
            json!(LOCAL)
        ),
    );
    click(window, ".sw-reference .ref-current");
    click(window, ".ref-versions button");
    wait(
        window,
        "document.querySelector('.sw-reference .reference-pane')?.dataset.historical === 'true' && Boolean(document.querySelector('.sw-reference .ref-byline'))",
    );
    click(window, ".sw-head button[aria-label='Toggle split view']");
    wait(window, "!document.querySelector('.sw-reference')");
    assert!(evaluate(
        window,
        &format!(
            "document.querySelector('.scene-writer textarea[aria-label=\"Action 2\"]')?.value === {}",
            json!(LOCAL)
        )
    ));
}

fn write_scene(window: &WebviewWindow) {
    click(window, ".library-item button.project-row");
    click(window, ".script-browser .pg-recording");
    wait(
        window,
        "document.querySelector('.pg-rec-lines')?.textContent.includes('Pilot 0') && document.querySelectorAll('.pg-rec-line:not(.pg-rec-head)').length === 1",
    );
    click(window, ".pg-rec-summary > button");
    wait(
        window,
        "document.querySelectorAll('.rec-order .rec-read').length === 1",
    );
    window.close().unwrap();
    click(
        window,
        "[role='dialog'] .modal__footer button[type='submit']",
    );
    wait(window, "!document.querySelector('.pg-studio')");
    click(window, ".script-browser button[aria-label='Edit scene']");
    const LINE: &str = "document.querySelector('.scene-writer .paragraph textarea')";
    wait(window, &format!("Boolean({LINE}?.value)"));
    assert!(evaluate(
        window,
        &format!(
            r#"(() => {{
        const field = {LINE}
        field.focus()
        field.setSelectionRange(field.value.length,field.value.length)
        field.dispatchEvent(new KeyboardEvent("keydown",{{key:"Enter",bubbles:true,cancelable:true}}))
        return true
    }})()"#
        )
    ));
    wait(
        window,
        "document.querySelector('.scene-writer textarea[aria-label=\"Action 2\"]')?.value === ''",
    );
    assert!(evaluate(
        window,
        &format!(
            r#"(() => {{
        const input=document.querySelector('.scene-writer textarea[aria-label="Action 2"]')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,{})
        input.dispatchEvent(new Event("input",{{bubbles:true}}))
        return true
    }})()"#,
            json!(LOCAL)
        )
    ));
    wait(
        window,
        "document.querySelector('.sw-state')?.textContent === 'Unsaved changes'",
    );
    check_paged_reference(window);
    assign_while_writing(window);
    recast_dialogue(window);
    window.close().unwrap();
    click(
        window,
        "[role='dialog'][aria-label='Unsaved changes'] .modal__footer button:first-of-type",
    );
    wait(
        window,
        "!document.querySelector('[role=dialog][aria-label=\"Unsaved changes\"]')",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const field=document.querySelector('.scene-writer textarea[aria-label="Action 2"]')
        field.dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true,cancelable:true}))
        return true
    })()"#
    ));
    wait(
        window,
        "document.querySelector('.sw-head small')?.textContent === 'Revision 2'",
    );
    click(window, ".sw-head button[aria-label='Read script']");
    wait(
        window,
        &format!(
            "document.querySelector('.script-browser .read-chapter')?.textContent.includes({}) === true",
            json!(LOCAL)
        ),
    );
    window.close().unwrap();
}

fn copy_script(window: &WebviewWindow) {
    click(
        window,
        ".library-item button[aria-label='Duplicate · The coast']",
    );
    wait(window, "Boolean(document.querySelector('.sf-size'))");
    assert!(evaluate(
        window,
        r#"(() => {
        const name = document.querySelector(".sf-dialog input[type=text]")
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(name, "Second watch")
        name.dispatchEvent(new Event("input", {bubbles:true}))
        return true
    })()"#
    ));
    click(window, ".dialog-form:has(.sf-dialog) button[type=submit]");
    wait(
        window,
        "document.querySelector('.pg-head strong')?.textContent === 'Second watch'",
    );
    wait(
        window,
        "document.querySelector('.read-chapter')?.textContent.includes('Watch 0, signal 0.') === true",
    );
    click(window, ".pg-head button[aria-label=Projects]");
    wait(
        window,
        "document.querySelectorAll('.library-item').length === 2",
    );
    click(
        window,
        ".library-item:has([aria-label='Duplicate · The coast']) button[aria-label=Archive]",
    );
    click(window, ".dialog-form button[type=submit]");
    wait(
        window,
        "document.querySelectorAll('.library-item').length === 1 && Boolean(document.querySelector('.library-item [aria-label=\"Duplicate · Second watch\"]'))",
    );
    window.close().unwrap();
}

fn write_character(window: &WebviewWindow) {
    click(window, ".library-item button.project-row");
    click(window, ".pg-head .pg-cast");
    wait(
        window,
        "Boolean(document.querySelector('.sk-details input'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const name = document.querySelector(".sk-details input")
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(name, "Elias Reed")
        name.dispatchEvent(new Event("input", {bubbles:true}))
        return true
    })()"#
    ));
    click(window, ".sk-footer button:last-child");
    wait(
        window,
        "document.querySelector('.sk-identity > small')?.textContent === 'Revision 2'",
    );
    click(window, ".sk-footer button:first-of-type");
    wait(window, "!document.querySelector('.sk-catalog')");
    click(window, ".pg-head .pg-cast");
    wait(
        window,
        "document.querySelector('.sk-details input')?.value === 'Elias Reed'",
    );
    window.close().unwrap();
}

fn plan_storyline(window: &WebviewWindow) {
    click(window, ".library-item button.project-row");
    click(window, ".pg-head .pg-plan");
    click(window, ".psl-empty button");
    wait(window, "Boolean(document.querySelector('.psl-form input'))");
    assert!(evaluate(
        window,
        r#"(() => {
        const field = document.querySelector('.psl-form input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'The crossing')
        field.dispatchEvent(new Event('input', {bubbles:true}))
        return true
    })()"#
    ));
    click(window, ".dialog-form:has(.psl-form) button[type=submit]");
    click_text(window, ".psl-actions button", "Paste outline");
    wait(
        window,
        "Boolean(document.querySelector('.psl-form textarea'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const field = document.querySelector('.psl-form textarea')
        const beats = Array.from({length:46}, (_,i) => 'Passage '+(i+1)+'\tWatch the pier.').join('\n')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, beats)
        field.dispatchEvent(new Event('input', {bubbles:true}))
        return true
    })()"#
    ));
    click(window, ".dialog-form:has(.psl-form) button[type=submit]");
    wait(
        window,
        "document.querySelectorAll('.psl-beat').length === 40",
    );
    click(window, ".psl-foot button:nth-of-type(2)");
    wait(
        window,
        "document.querySelector('.psl-list')?.textContent.includes('Passage 46') === true",
    );
    window.close().unwrap();
}

fn write_relationship(window: &WebviewWindow) {
    click(window, ".library-item button.project-row");
    click(window, ".pg-head .pg-cast");
    wait(
        window,
        "Boolean(document.querySelector('.sk-details input'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const tab = [...document.querySelectorAll('.sk-tabs [role=tab]')]
            .find(el => el.textContent.trim() === 'Relationships')
        if (!tab) return false
        tab.click()
        return true
    })()"#
    ));
    click(window, ".sr-add button");
    wait(
        window,
        "Boolean(document.querySelector('.re-fields input'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const field = document.querySelector('.re-fields input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field, 'An uneasy truce')
        field.dispatchEvent(new Event('input', {bubbles:true}))
        return true
    })()"#
    ));
    click(window, ".re-foot button:last-child");
    wait(
        window,
        "document.querySelector('.sr-state')?.textContent.includes('An uneasy truce') === true",
    );
    click(window, ".sr-event .sr-scene");
    wait(window, "!document.querySelector('.sk-catalog')");
    window.close().unwrap();
}

fn write_arc(window: &WebviewWindow) {
    click(window, ".library-item button.project-row");
    click(window, ".pg-head .pg-cast");
    wait(
        window,
        "Boolean(document.querySelector('.sk-details input'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const tab = [...document.querySelectorAll('.sk-tabs [role=tab]')]
            .find(el => el.textContent.trim() === 'Character arcs')
        if (!tab) return false
        tab.click()
        return true
    })()"#
    ));
    click(window, ".sk-turn button[aria-label^='Edit turning point']");
    wait(
        window,
        "Boolean(document.querySelector('.ca-edit textarea'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const field = document.querySelector('.ca-edit textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field, 'The watch has ended.')
        field.dispatchEvent(new Event('input', {bubbles:true}))
        return true
    })()"#
    ));
    click(window, ".ca-edit .ca-remove");
    click(window, ".ai-trigger[data-warn=true]");
    wait(
        window,
        "document.querySelector('.ai-check[data-effect=ixNew]')?.textContent.includes('Final watch') === true",
    );
    wait(
        window,
        "document.querySelector('.ai-levels > div:last-child strong')?.textContent === 'Missing'",
    );
    click(window, ".ai-report .button");
    click(
        window,
        ".dialog-form:has(.ai-trigger) .modal__footer .button--tertiary",
    );
    wait(
        window,
        "document.querySelector('.ca-edit textarea')?.value === 'The watch has ended.'",
    );
    click(window, ".dialog-form:has(.ca-edit) button[type=submit]");
    wait(
        window,
        "document.querySelector('.sk-turn-notes')?.textContent.includes('The watch has ended.') === true",
    );
    click(window, ".sk-turn button[aria-label^='Open scene']");
    wait(
        window,
        "document.querySelector('.read-chapter')?.textContent.includes('Watch 95, signal 0.') === true",
    );
    window.close().unwrap();
}

fn transfer_story_test(window: &WebviewWindow) {
    // Use a second workspace, as another author would, and send only its
    // exported suite through the WebView's file input.
    let mut input = Vec::new();
    Store::open("workspace.sqlite3")
        .unwrap()
        .export_paged("coast", Some(2), &mut input)
        .unwrap();
    let mut peer = Store::open(":memory:").unwrap();
    peer.import_paged(input.as_slice()).unwrap();
    let saved = peer
        .call(
            "storyTestSave",
            json!({
                "id":"coast","revision":1,"name":"Morning watch","notes":"Private reminder",
                "route":{"start":"s95","path":[],"initial":[],"initialValues":{}}
            }),
        )
        .unwrap();
    let suite = peer
        .call(
            "storyTestExport",
            json!({
                "id":"coast","revision":1,
                "tests":[{"testId":saved["testId"],"version":saved["version"]}]
            }),
        )
        .unwrap();
    click(
        window,
        ".script-tests button[aria-label='Import test suite']",
    );
    wait(
        window,
        "Boolean(document.querySelector('.qs-dialog input[type=file]'))",
    );
    assert!(evaluate(
        window,
        &format!(
            r#"(() => {{
        const field = document.querySelector('.qs-dialog input[type=file]')
        const files = new DataTransfer()
        files.items.add(new File([{suite}], 'Peer.tests.json', {{type:'application/json'}}))
        field.files = files.files
        field.dispatchEvent(new Event('change', {{bubbles:true}}))
        return true
    }})()"#
        )
    ));
    wait(
        window,
        "document.querySelector('.qs-row')?.textContent.includes('Morning watch') === true",
    );
    click(window, ".qs-dialog .modal__footer button:last-child");
    wait(
        window,
        "document.querySelector('.st-detail h2')?.textContent === 'Morning watch'",
    );
    wait(
        window,
        "document.querySelector('.st-counts strong')?.textContent === '2 / 2'",
    );
}

fn write_choice(window: &WebviewWindow) {
    click(window, ".library-item button.project-row");
    click_text(
        window,
        ".pg-choices > .row:first-child button",
        "Add choice",
    );
    wait(
        window,
        "Boolean(document.querySelector('.pc-body textarea'))",
    );
    assert!(evaluate(
        window,
        &format!(
            r#"(() => {{
        const field = document.querySelector(".pc-body textarea")
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, {})
        field.dispatchEvent(new Event("input", {{bubbles:true}}))
        return true
    }})()"#,
            json!(LOCAL)
        )
    ));
    click(window, ".pc-target button");
    wait(
        window,
        "Boolean(document.querySelector('.pc-picker input'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const query = document.querySelector(".pc-picker input")
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(query, "Night watch 95")
        query.dispatchEvent(new Event("input", {bubbles:true}))
        return true
    })()"#
    ));
    wait(
        window,
        "document.querySelector('.pc-picker [role=option]')?.textContent.includes('Night watch 95') === true",
    );
    click(window, ".pc-picker [role=option]");
    wait(
        window,
        "document.querySelector('.pc-target button')?.textContent.includes('Night watch 95') === true",
    );
    window.close().unwrap();
    click(window, ".dialog-form .modal__footer button:first-of-type");
    wait(window, "!document.querySelector('.dialog-form')");
    assert!(evaluate(
        window,
        &format!(
            "document.querySelector('.pc-body textarea')?.value === {}",
            json!(LOCAL)
        )
    ));
    click(window, ".pc-dialog [role=tab]:nth-child(2)");
    click(window, ".pc-body button[aria-label='Add condition']");
    wait(
        window,
        "Boolean(document.querySelector('.dialog-form input[type=text]'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
        const input = document.querySelector('.dialog-form input[type=text]')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Daylight")
        input.dispatchEvent(new Event("input", {bubbles:true}))
        return true
    })()"#
    ));
    click(window, ".dialog-form button[type=submit]");
    wait(
        window,
        "document.querySelector('.rule-test')?.textContent.includes('Daylight') === true",
    );
    click(window, ".pc-dialog .modal__footer button:last-child");
    wait(
        window,
        &format!(
            "document.querySelector('.pg-follow')?.textContent === {}",
            json!(LOCAL)
        ),
    );
    // Saving must return to the edited branch at the bottom of a long scene.
    wait(
        window,
        r#"(() => {
        const sheet = document.querySelector(".pg-scroll").getBoundingClientRect()
        const branch = document.querySelector(".pg-follow").getBoundingClientRect()
        return branch.top >= sheet.top - 1 && branch.bottom <= sheet.bottom + 1
    })()"#,
    );
    // Exercise the native command bridge and return to the editor without
    // changing the saved scene, including after revisiting the same branch.
    click(window, ".pg-play");
    wait(
        window,
        "document.querySelector('.pp-action')?.textContent.includes('Daylight') === true",
    );
    click(window, ".pp-action button");
    wait(
        window,
        "document.querySelector('.script-playback .pg-scroll')?.getAttribute('aria-label') === 'Playback · Night watch 95'",
    );
    click(window, ".script-playback button[aria-label='Undo']");
    wait(
        window,
        "document.querySelector('.pp-action')?.textContent.includes('Daylight') === true",
    );
    click(window, ".pp-action button");
    wait(
        window,
        "document.querySelector('.script-playback .pg-scroll')?.getAttribute('aria-label') === 'Playback · Night watch 95'",
    );
    click(window, ".script-playback button[aria-label='Story tests']");
    click(window, ".script-tests .st-tools button");
    wait(
        window,
        "Boolean(document.querySelector('.dialog-form input'))",
    );
    assert!(evaluate(
        window,
        r#"(() => {
            const field = document.querySelector('.dialog-form input')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Night crossing')
            field.dispatchEvent(new Event('input', {bubbles: true}))
            return true
        })()"#,
    ));
    click(window, ".capture-test .modal__body > button");
    click(window, ".turn-pick button[aria-label*='Signals the coast']");
    wait(
        window,
        "document.querySelector('.turn-entry')?.textContent.includes('Signals the coast') === true",
    );
    click(window, ".capture-test button[type=submit]");
    wait(
        window,
        "document.querySelector('.st-turn')?.textContent.includes('Signals the coast') === true",
    );
    wait(
        window,
        "document.querySelector('.st-detail .st-good')?.textContent === 'Passed'",
    );
    transfer_story_test(window);
    click(window, ".script-tests button[aria-label='Close']");
    wait(window, "!document.querySelector('.script-tests')");
    click(window, ".script-playback button[aria-label='Back']");
    wait(window, "!document.querySelector('.script-playback')");
    click(window, ".pg-follow");
    wait(
        window,
        "document.querySelector('.pg-scroll')?.getAttribute('aria-label') === 'Night watch 95'",
    );
    window.close().unwrap();
}

fn recover_pair(window: &WebviewWindow) {
    for remaining in [2, 1] {
        wait(
            window,
            &format!(
                "document.querySelectorAll('.dr-list [role=option]').length === {remaining} && Boolean(document.querySelector('.dr-scene .merge-changes'))"
            ),
        );
        let first = evaluate(
            window,
            &format!(
                "document.querySelector('.dr-scene .merge-changes').textContent.includes({})",
                json!(RECOVERED)
            ),
        );
        let expected = if first { RECOVERED } else { LOCAL };
        click(window, ".dr-editor .merge-bottom button:last-of-type");
        if remaining == 1 {
            // The first recovered scene advanced the head. The other
            // draft must merge against its own original scene.
            click(window, ".sw-compare .modal__footer button:last-of-type");
            wait(window, "!document.querySelector('.sw-compare')");
        }
        let field = "document.querySelector('.scene-writer .paragraph textarea')";
        wait(window, &format!("{field}?.value === {}", json!(expected)));
        if first {
            wait(
                window,
                "document.querySelector('.scene-writer .paragraph .emphasis-text span')?.textContent === 'red'",
            );
        }
        assert!(evaluate(
            window,
            &format!(
                "({field}.dispatchEvent(new KeyboardEvent('keydown',{{key:'s',ctrlKey:true,bubbles:true,cancelable:true}})),true)"
            )
        ));
        wait(
            window,
            "document.querySelector('.sw-state')?.textContent === 'Saved'",
        );
        click(window, ".sw-head button[aria-label='Read script']");
    }
    wait(
        window,
        "document.querySelector('.dr-editor')?.textContent.includes('No drafts need recovery.') === true",
    );
    window.close().unwrap();
}

fn recover_scene(window: &WebviewWindow, stage: &str) {
    const TEXT: &str = "document.querySelector('.scene-writer .paragraph textarea')";
    if stage == "scene-pair-resume" {
        return recover_pair(window);
    }
    if matches!(stage, "scene-interrupt" | "scene-pair-interrupt") {
        click(window, ".library-item button.project-row");
        click(window, ".script-browser button[aria-label='Edit scene']");
        wait(window, &format!("Boolean({TEXT}?.value)"));
        assert!(evaluate(
            window,
            &format!(
                r#"(() => {{
          const field={TEXT}
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,{})
          field.dispatchEvent(new Event("input",{{bubbles:true}}))
          return true
        }})()"#,
                json!(RECOVERED)
            )
        ));
        if stage == "scene-pair-interrupt" {
            // Interrupt after two edits to a styled paragraph, before saving either pane.
            let line = "document.getElementById('scene-write-b0-1')";
            wait(window, &format!("{line}?.value === 'A red light'"));
            edit_field(window, line, "🌊 A red light");
            edit_field(window, line, "🌊 A red light.");
            click(window, ".sw-head button[aria-label='Toggle split view']");
            click(window, ".sw-ref-results button:nth-of-type(2)");
            wait(
                window,
                "document.querySelector('.sw-reference .rsheet-line textarea')?.value.startsWith('Watch 1, signal 0.') === true",
            );
            assert!(evaluate(
                window,
                &format!(
                    r#"(() => {{
                const field = document.querySelector('.sw-reference .rsheet-line textarea')
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, {})
                field.dispatchEvent(new Event('input', {{bubbles:true}}))
                return true
            }})()"#,
                    json!(LOCAL)
                )
            ));
            click(window, ".sw-reference button[aria-label='Swap views']");
            wait(window, &format!("{TEXT}?.value === {}", json!(LOCAL)));
            wait(
                window,
                &format!(
                    "document.querySelector('.sw-reference .rsheet-line textarea')?.value === {}",
                    json!(RECOVERED)
                ),
            );
            fs::write(".pair-swapped", []).unwrap();
        }
        thread::park();
        return;
    }
    wait(
        window,
        &format!(
            "document.querySelector('.dr-scene .merge-changes')?.textContent.includes({}) === true",
            json!(RECOVERED)
        ),
    );
    click(window, ".dr-editor .merge-bottom button:last-of-type");
    if stage == "scene-moved" {
        click(window, ".sw-compare .modal__footer button:last-of-type");
        wait(window, "!document.querySelector('.sw-compare')");
        wait(
            window,
            "document.querySelector('.sw-number')?.textContent === '96'",
        );
    }
    if stage == "scene-merge" {
        wait(
            window,
            &format!(
                "document.querySelector('.sw-compare')?.textContent.includes({}) === true",
                json!(REMOTE)
            ),
        );
        wait(
            window,
            &format!(
                "document.querySelector('.sw-compare')?.textContent.includes({}) === true",
                json!(RECOVERED)
            ),
        );
        click(window, ".sw-compare section button");
        click(window, ".sw-compare .modal__footer button:last-of-type");
        wait(window, "!document.querySelector('.sw-compare')");
    }
    wait(window, &format!("{TEXT}?.value === {}", json!(RECOVERED)));
    if stage == "scene-keep" {
        window.close().unwrap();
        click(
            window,
            "[role=dialog][aria-label='Unsaved changes'] .modal__footer button:last-of-type",
        );
        wait(
            window,
            &format!(
                "document.querySelector('.dr-scene .merge-changes')?.textContent.includes({}) === true",
                json!(RECOVERED)
            ),
        );
    } else {
        assert!(evaluate(
            window,
            &format!(
                r#"(() => {{
          const field={TEXT}
          field.dispatchEvent(new KeyboardEvent("keydown",{{key:"s",ctrlKey:true,bubbles:true,cancelable:true}}))
          return true
        }})()"#
            )
        ));
        wait(
            window,
            "document.querySelector('.sw-state')?.textContent === 'Saved'",
        );
        click(window, ".sw-head button[aria-label='Read script']");
        wait(
            window,
            "document.querySelector('.dr-editor')?.textContent.includes('No drafts need recovery.') === true",
        );
    }
    window.close().unwrap();
}

fn exercise(window: WebviewWindow, stage: &str) {
    if stage.starts_with("scene-") {
        recover_scene(&window, stage);
        return;
    }
    if stage == "copy-script" {
        copy_script(&window);
        return;
    }
    if stage == "arc" {
        write_arc(&window);
        return;
    }
    if stage == "storyline" {
        plan_storyline(&window);
        return;
    }
    if stage == "relationship" {
        write_relationship(&window);
        return;
    }
    if stage == "character" {
        write_character(&window);
        return;
    }
    if stage == "choice" {
        write_choice(&window);
        return;
    }
    if stage == "writing" {
        write_scene(&window);
        return;
    }
    if matches!(stage, "translate" | "translation-reopen") {
        check_translation(&window, stage == "translation-reopen");
        return;
    }
    if stage == "paged" {
        correct_paragraph(&window, true);
        return;
    }
    if stage == "recover" {
        wait(
            &window,
            "Boolean(document.querySelector('.dr-editor .merge-changes'))",
        );
        assert!(evaluate(
            &window,
            &format!(
                "document.querySelector('.dr-editor .merge-changes').textContent.includes({})",
                json!(RECOVERED)
            )
        ));
        assert!(evaluate(
            &window,
            r#"(() => {
            const save = [...document.querySelectorAll('.dr-editor footer button')]
              .find(b => b.textContent.trim() === 'Save as new revision')
            if (!save) return false
            save.click()
            return true
        })()"#
        ));
        wait(&window, &format!("{LINE}?.value === {}", json!(RECOVERED)));
        window.close().unwrap();
        return;
    }
    wait(&window, &format!("Boolean({LINE}?.value)"));
    if stage == "paragraph" {
        check_script_toolbar(&window);
        correct_paragraph(&window, false);
        return;
    }
    if stage == "unavailable" {
        // Make only the recovery directory unavailable after a clean startup.
        fs::File::create_new("Drafts").unwrap();
        edit(&window, SAVED);
        wait(
            &window,
            "document.querySelector('.problem[role=alert]')?.textContent.includes('Local draft recovery is unavailable') === true",
        );
        window.close().unwrap();
        return;
    }
    if stage == "parallel" {
        let (mut store, mut other) = project(Path::new("."));
        assert_eq!(other["revision"], 1);
        assert!(evaluate(
            &window,
            &format!(
                "{LINE}.value === {}",
                other["scenes"][0]["blocks"][0]["text"]
            )
        ));
        other["scenes"][1]["notes"] = json!(REMOTE);
        store.call("save", json!({"project": other})).unwrap();
        edit(&window, LOCAL);
        // Closing before autosave must persist both scenes and retire the journal.
        window.close().unwrap();
        return;
    }
    if stage == "edit" {
        edit(&window, SAVED);
        window.close().unwrap();
        return;
    }
    assert!(
        evaluate(
            &window,
            &format!(
                "{LINE}.value === {}",
                json!(if stage == "conflict" {
                    RECOVERED
                } else {
                    SAVED
                })
            )
        ),
        "Saved line missing after restart"
    );
    if stage == "browse" {
        browse(&window);
        check_engine_menu(&window);
        window.close().unwrap();
        return;
    }
    if stage == "interrupt" {
        edit(&window, RECOVERED);
        // The parent terminates this process once the local draft is durable.
        thread::park();
        return;
    }
    if stage == "quit" {
        // Confirm that Ctrl+Q reaches the close guard and consumes the key.
        // On the second press WebKitGTK may destroy the view before it can
        // deliver an evaluation callback. The process must actually exit.
        let shortcut = r#"window.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'q', ctrlKey: true, cancelable: true, bubbles: true
        }))"#;
        assert!(
            evaluate(
                &window,
                &format!(
                    r#"(() => {{
                    let requested = false
                    window.addEventListener('plotema:before-close', event => {{
                        requested = true
                        event.preventDefault()
                    }}, {{once: true}})
                    return !{shortcut} && requested
                }})()"#
                )
            ),
            "Desktop shortcut not handled"
        );
        window.eval(shortcut).unwrap();
        return;
    }
    // A competing edit in this scene must prevent a native close. Only discard this
    // isolated draft once the editor has shown the conflict and kept the text.
    let (mut store, mut other) = project(Path::new("."));
    other["scenes"][0]["blocks"][0]["text"] = json!(REMOTE);
    store.call("save", json!({"project": other})).unwrap();
    edit(&window, LOCAL);
    window.close().unwrap();
    wait(
        &window,
        "Boolean(document.querySelector('.problem[role=alert]'))",
    );
    assert!(evaluate(
        &window,
        &format!("{LINE}.value === {}", json!(LOCAL))
    ));
    window.destroy().unwrap();
}

fn child(stage: String) {
    let dir = env::current_dir().unwrap();
    assert!(matches!(
        stage.as_str(),
        "edit"
            | "quit"
            | "browse"
            | "interrupt"
            | "recover"
            | "conflict"
            | "parallel"
            | "paragraph"
            | "paged"
            | "translate"
            | "translation-reopen"
            | "writing"
            | "choice"
            | "character"
            | "arc"
            | "relationship"
            | "storyline"
            | "copy-script"
            | "scene-interrupt"
            | "scene-pair-interrupt"
            | "scene-pair-resume"
            | "scene-keep"
            | "scene-resume"
            | "scene-merge"
            | "scene-moved"
            | "unavailable"
    ));
    assert_eq!(
        fs::canonicalize(&dir).unwrap(),
        fs::canonicalize(env::var_os("PLOTEMA_WORKSPACE").unwrap()).unwrap()
    );
    assert_eq!(fs::read_to_string(".desktop-check").unwrap(), stage);
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(50));
        eprintln!("Desktop did not exit");
        process::exit(1);
    });
    let mut context = tauri::generate_context!();
    let config = context.config_mut();
    config.identifier = "com.plotema.desktopcheck".into();
    config.app.windows[0].incognito = true;
    // WebKitGTK needs a mapped window for layout. On macOS, a hidden
    // WKWebView suspends the scene brief refresh used in the writing check.
    // Keep the test window from taking keyboard focus.
    config.app.windows[0].visible =
        cfg!(target_os = "linux") || (cfg!(target_os = "macos") && stage == "writing");
    config.app.windows[0].focus = false;
    config.app.windows[0].focusable = false;
    let app = plotema::build(context).unwrap();
    let (done, completion) = mpsc::channel();
    let exit = app.run_return(move |app, event| {
        if let RunEvent::Ready = event {
            let window = app.get_webview_window("main").unwrap();
            let done = done.clone();
            let stage = stage.clone();
            thread::spawn(move || {
                exercise(window, &stage);
                done.send(()).unwrap();
            });
        }
        plotema::handle_event(app, event);
    });
    assert_eq!(exit, 0);
    completion
        .recv_timeout(Duration::from_secs(3))
        .expect("Desktop closed before the check completed");
}

fn main() {
    assert!(
        !tauri::is_dev(),
        "Build the frontend and enable tauri/custom-protocol"
    );
    if let Some(stage) = env::args().nth(1) {
        return child(stage);
    }
    check_workspace(true, &["paragraph"]);
    let stages = ["edit", "quit", "browse", "interrupt", "recover", "conflict"];
    for large in [false, true] {
        check_workspace(large, &stages);
        check_workspace(large, &["parallel"]);
    }
    check_workspace(true, &["paged"]);
    check_workspace(true, &["translate", "translation-reopen"]);
    check_workspace(true, &["writing"]);
    check_workspace(true, &["choice"]);
    check_workspace(true, &["character"]);
    check_workspace(true, &["arc"]);
    check_workspace(true, &["relationship"]);
    check_workspace(true, &["storyline"]);
    check_workspace(true, &["copy-script"]);
    check_workspace(true, &["scene-pair-interrupt", "scene-pair-resume"]);
    check_workspace(true, &["scene-interrupt", "scene-keep", "scene-resume"]);
    check_workspace(true, &["scene-interrupt", "scene-merge"]);
    check_workspace(true, &["scene-interrupt", "scene-moved"]);
    check_workspace(false, &["unavailable"]);
}

fn check_workspace(large: bool, stages: &[&str]) {
    // A fresh process per launch also works on platforms whose UI event
    // loop may only be created once.
    let dir = tempfile::Builder::new()
        .prefix("plotema-desktop-")
        .tempdir()
        .unwrap();
    let original = large.then(|| {
        seed_script(
            dir.path(),
            matches!(
                stages,
                ["paged"]
                    | ["translate", "translation-reopen"]
                    | ["writing"]
                    | ["choice"]
                    | ["character"]
                    | ["arc"]
                    | ["relationship"]
                    | ["storyline"]
                    | ["copy-script"]
                    | ["scene-interrupt", ..]
                    | ["scene-pair-interrupt", ..]
            ),
            matches!(stages, ["choice"] | ["arc"]),
            matches!(stages, ["relationship"]),
            matches!(stages, ["writing"]),
            matches!(stages, ["scene-pair-interrupt", ..]),
        )
    });
    for &stage in stages {
        if stage == "arc" {
            let mut db = Store::open(dir.path().join("workspace.sqlite3")).unwrap();
            db.call(
                "storyTestSave",
                json!({
                    "id":"coast","revision":1,"name":"Final watch","notes":"",
                    "route":{"start":"s95","path":[],"initial":[],"initialValues":{}},
                    "turns":[{"arcId":"trust","pointId":"signal","step":0,"useExpected":false}]
                }),
            )
            .unwrap();
        }
        if stage == "scene-moved" {
            let mut db = Store::open(dir.path().join("workspace.sqlite3")).unwrap();
            let saved = db
                .call(
                    "placeScriptScene",
                    json!({"id":"coast","revision":1,
                "anchorId":"s95","before":false,"change":{"move":"s0"}}),
                )
                .unwrap();
            assert_eq!(saved["position"], 95);
        }
        if stage == "scene-merge" {
            let mut db = Store::open(dir.path().join("workspace.sqlite3")).unwrap();
            db.call("saveParagraph",json!({"id":"coast","revision":1,"position":0,"sceneId":"s0","lineId":"b0-0","text":REMOTE})).unwrap();
        }
        fs::write(dir.path().join(".desktop-check"), stage).unwrap();
        let mut child = Command::new(env::current_exe().unwrap())
            .arg(stage)
            .current_dir(dir.path())
            .env("PLOTEMA_WORKSPACE", dir.path())
            .env("WEBVIEW2_USER_DATA_FOLDER", dir.path().join("profile"))
            .spawn()
            .unwrap();
        let drafts = dir.path().join("Drafts");
        let pending = || {
            drafts.read_dir().into_iter().flatten().find_map(|f| {
                let path = f.unwrap().path();
                (path.extension()? == "draft").then_some(path)
            })
        };
        if matches!(
            stage,
            "interrupt" | "scene-interrupt" | "scene-pair-interrupt"
        ) {
            let start = Instant::now();
            let needed = if stage == "scene-pair-interrupt" {
                2
            } else {
                1
            };
            while drafts
                .read_dir()
                .into_iter()
                .flatten()
                .filter(|e| {
                    e.as_ref()
                        .is_ok_and(|f| f.path().extension().is_some_and(|s| s == "draft"))
                })
                .count()
                < needed
                || (stage == "scene-pair-interrupt" && !dir.path().join(".pair-swapped").exists())
            {
                assert!(
                    child.try_wait().unwrap().is_none(),
                    "Editor exited before local draft"
                );
                if start.elapsed() > Duration::from_secs(30) {
                    child.kill().unwrap();
                    child.wait().unwrap();
                    panic!("No durable local draft");
                }
                thread::sleep(Duration::from_millis(8));
            }
            child.kill().unwrap();
            assert!(!child.wait().unwrap().success());
            if large {
                let bytes = pending().unwrap().metadata().unwrap().len();
                assert!(
                    bytes < 32 * 1024,
                    "Expected only the edited scene, got {bytes} bytes"
                );
                println!("Journal for one of 96 scenes: {bytes} bytes");
            }
        } else {
            let status = child.wait().unwrap();
            assert!(status.success(), "Desktop check failed during {stage}");
            if stage == "unavailable" {
                assert!(drafts.is_file());
            } else if stage == "scene-keep" {
                assert!(pending().is_some(), "Kept draft missing");
            } else if stage != "conflict" {
                assert!(pending().is_none(), "Stale local draft after {stage}");
            }
        }
        if stage.starts_with("scene-") {
            let mut db = Store::open(dir.path().join("workspace.sqlite3")).unwrap();
            let mut expected = original.as_ref().unwrap()["scenes"][0].clone();
            let revision = match stage {
                "scene-merge" => {
                    let peer = db.paged_scene_at("coast", Some(2), 0, "s0").unwrap();
                    assert_eq!(peer["scene"]["blocks"][0]["text"], REMOTE);
                    3
                }
                "scene-moved" => {
                    let peer = db.paged_scene_at("coast", Some(2), 95, "s0").unwrap();
                    assert_eq!(peer["scene"], expected);
                    let first = db.paged_scene_at("coast", None, 0, "s1").unwrap();
                    assert_eq!(first["position"], 0);
                    assert_eq!(first["scene"], original.as_ref().unwrap()["scenes"][1]);
                    3
                }
                "scene-pair-resume" => {
                    expected["blocks"][1]["text"] = json!("🌊 A red light.");
                    expected["blocks"][1]["emphasis"] = json!([{"start":5,"end":8,"bold":true}]);
                    let mut expected = original.as_ref().unwrap()["scenes"][1].clone();
                    expected["blocks"][0]["text"] = json!(LOCAL);
                    let other = db.paged_scene_at("coast", None, 1, "s1").unwrap();
                    assert_eq!(other["scene"], expected);
                    3
                }
                "scene-resume" => 2,
                _ => 1,
            };
            if revision > 1 {
                expected["blocks"][0]["text"] = json!(RECOVERED);
            }
            let head = db.paged_scene_at("coast", None, 0, "s0").unwrap();
            assert_eq!(
                head["position"],
                if stage == "scene-moved" { 95 } else { 0 }
            );
            assert_eq!(head["revision"], revision);
            assert_eq!(head["scene"], expected);
            println!("Passed {stage}, verified paged revision {revision}");
            continue;
        }
        if stage == "copy-script" {
            let mut db = Store::open(dir.path().join("workspace.sqlite3")).unwrap();
            let archived = db.call("list", json!({"archived":true})).unwrap();
            let list = db.call("list", json!({})).unwrap();
            assert_eq!(archived.as_array().unwrap().len(), 1);
            assert_eq!(archived[0]["id"], "coast");
            assert_eq!(archived[0]["revision"], 2);
            assert_eq!(list.as_array().unwrap().len(), 1);
            assert_eq!(list[0]["title"], "Second watch");
            let id = list[0]["id"].as_str().unwrap();
            assert_ne!(id, "coast");
            let mut bytes = Vec::new();
            assert_eq!(db.export_paged(id, Some(1), &mut bytes).unwrap(), 96);
            let rows: Vec<Value> = std::str::from_utf8(&bytes)
                .unwrap()
                .lines()
                .skip(1)
                .map(|s| serde_json::from_str(s).unwrap())
                .collect();
            assert_eq!(Value::Array(rows), original.as_ref().unwrap()["scenes"]);
            println!("Passed copy-script, verified all 96 scenes and the archived original");
            continue;
        }
        if matches!(
            stage,
            "paged"
                | "translate"
                | "translation-reopen"
                | "writing"
                | "choice"
                | "character"
                | "arc"
                | "relationship"
                | "storyline"
        ) {
            let mut db = Store::open(dir.path().join("workspace.sqlite3")).unwrap();
            let mut output = Vec::new();
            let revision = if stage == "storyline" { 3 } else { 2 };
            assert_eq!(
                db.export_paged("coast", Some(revision), &mut output)
                    .unwrap(),
                96
            );
            let mut expected = original.as_ref().unwrap()["scenes"].clone();
            if stage == "character" {
                let roster = db
                    .call("scriptCharacters", json!({"id":"coast","revision":2}))
                    .unwrap();
                let people = roster["characters"].as_array().unwrap();
                assert_eq!(people.len(), 1);
                assert_eq!(people[0]["name"], "Elias Reed");
                assert!(!people[0]["id"].as_str().unwrap().is_empty());
            } else if stage == "storyline" {
                let page=db.call("scriptStorylines",json!({"id":"coast","revision":3,"sceneId":"s95","view":"unplaced","offset":40})).unwrap();
                assert_eq!(page["catalog"][0]["title"], "The crossing");
                assert_eq!(page["matches"], 46);
                assert_eq!(page["beats"][5]["beat"]["title"], "Passage 46");
                assert_eq!(page["beats"][5]["beat"]["description"], "Watch the pier.");
            } else if stage == "relationship" {
                let sheet = db
                    .call(
                        "scriptRelationships",
                        json!({"id":"coast","revision":2,"characterId":"kit","peerId":"lee"}),
                    )
                    .unwrap();
                let link = &sheet["relationships"][0];
                assert_eq!(link["from"], "lee");
                assert_eq!(link["turns"][0]["label"], "An uneasy truce");
                assert_eq!(link["turns"][0]["sceneId"], "s0");
                assert_eq!(sheet["scenes"][0]["position"], 0);
            } else if stage == "arc" {
                let sheet = db
                    .call(
                        "scriptCharacterArcs",
                        json!({"id":"coast","revision":2,"characterId":"lee"}),
                    )
                    .unwrap();
                let mut arcs = original.as_ref().unwrap()["characterArcs"].clone();
                arcs[0]["points"][0]["motivation"] = json!("The watch has ended.");
                assert_eq!(sheet["arcs"], arcs);
                assert_eq!(sheet["scenes"][0]["position"], 95);
            } else if stage == "choice" {
                let head = db.paged_scene_at("coast", Some(2), 0, "s0").unwrap();
                let key = head["scene"]["choices"][0]["id"].as_str().unwrap();
                assert!(!key.is_empty());
                let context = db
                    .call(
                        "scriptChoiceContext",
                        json!({
                            "id":"coast","revision":2,"position":0,"sceneId":"s0","choiceId":key
                        }),
                    )
                    .unwrap();
                let variable = context["variables"][0]["id"].as_str().unwrap();
                assert!(!variable.is_empty());
                assert_eq!(
                    context["variables"],
                    json!([{
                        "name":"Daylight", "id":variable, "description":"", "kind":"number",
                        "initial":0,"min":0,"max":100
                    }])
                );
                let tests = db
                    .call("storyTestList", json!({"id":"coast","revision":2}))
                    .unwrap();
                let tests = tests.as_array().unwrap();
                assert_eq!(tests.len(), 2);
                let imported = tests.iter().find(|t| t["name"] == "Morning watch").unwrap();
                assert_eq!(imported["sourceRevision"], 1);
                assert_eq!(imported["revision"], 2);
                assert_eq!(imported["notes"], "");
                let saved = tests
                    .iter()
                    .find(|t| t["name"] == "Night crossing")
                    .unwrap();
                assert_eq!(saved["route"]["path"], json!([key]));
                assert_eq!(
                    saved["turn"],
                    json!({
                        "characterId":"lee","arcId":"trust","pointId":"signal","step":1,
                        "arrival":-1,"after":3
                    })
                );
                let report = db
                    .call(
                        "storyTestRun",
                        json!({
                            "id":"coast","revision":2,
                            "tests":[{"testId":saved["testId"],"version":saved["version"]},
                                {"testId":imported["testId"],"version":imported["version"]}]
                        }),
                    )
                    .unwrap();
                assert_eq!(report["results"][0]["passed"], true);
                assert_eq!(report["results"][0]["sceneId"], "s95");
                assert_eq!(report["results"][1]["passed"], true);
                assert_eq!(report["results"][1]["sceneId"], "s95");
                assert_eq!(report["script"]["scenes"], 96);
                expected[0]["choices"] = json!([{
                    "id":key, "target":"s95", "label":LOCAL, "condition":"", "effect":"",
                    "logic":{"mode":"all","tests":[{"variable":variable,"op":"eq","value":0}],"effects":[]}
                }]);
            } else if matches!(stage, "translate" | "translation-reopen") {
                expected[0]["blocks"][0]["meta"]["translations"]["en-GB"] =
                    json!({"text":TRANSLATION,"status":"draft"});
            } else if stage == "writing" {
                let brief = db
                    .call(
                        "sceneBrief",
                        json!({"id":"coast","revision":2,"sceneId":"s0"}),
                    )
                    .unwrap();
                assert_eq!(brief["assignment"]["version"], 1);
                assert_eq!(brief["assignment"]["brief"], BRIEF);
                expected[0]["blocks"][1]["speaker"] = json!("pilot84");
                expected[0]["blocks"][1]["meta"]["voice"] = json!("pickup");
                let inserted = db
                    .call(
                        "scriptScene",
                        json!({"id":"coast","revision":2,"position":0,"sceneId":"s0"}),
                    )
                    .unwrap();
                let id = inserted["scene"]["blocks"][1]["id"].as_str().unwrap();
                assert!(!id.is_empty());
                expected[0]["blocks"].as_array_mut().unwrap().insert(
                    1,
                    json!({"id":id,"text":LOCAL,"kind":"action","speaker":""}),
                );
            } else {
                expected[40]["blocks"][0]["text"] = json!(LOCAL);
            }
            let actual: Vec<Value> = std::str::from_utf8(&output)
                .unwrap()
                .lines()
                .skip(1)
                .map(|s| serde_json::from_str(s).unwrap())
                .collect();
            assert_eq!(Value::Array(actual), expected);
            assert!(db.call("get", json!({"id":"coast"})).is_err());
            println!("Passed {stage} close and save across 96 scenes");
            continue;
        }
        let (mut store, saved) = project(dir.path());
        let (revision, text) = match stage {
            "conflict" => (4, REMOTE),
            "recover" => (3, RECOVERED),
            "paragraph" => {
                let first = original.as_ref().unwrap();
                let mut expected = first["scenes"].clone();
                expected[40]["blocks"][0]["text"] = json!(LOCAL);
                assert_eq!(saved["scenes"], expected);
                (2, first["scenes"][0]["blocks"][0]["text"].as_str().unwrap())
            }
            "parallel" => {
                assert_eq!(saved["scenes"][1]["notes"], REMOTE);
                let peer = store
                    .call("get", json!({"id":saved["id"],"revision":2}))
                    .unwrap();
                assert_eq!(saved["scenes"][1], peer["scenes"][1]);
                assert_ne!(peer["scenes"][0]["blocks"][0]["text"], LOCAL);
                (3, LOCAL)
            }
            _ => (2, SAVED),
        };
        assert_eq!(saved["revision"], revision);
        assert_eq!(saved["scenes"][0]["blocks"][0]["text"], text);
        if let Some(first) = &original {
            let history = store
                .call("get", json!({"id":"coast","revision":1}))
                .unwrap();
            assert_eq!(&history, first);
            assert_eq!(saved["scenes"][95], first["scenes"][95]);
        }
        println!("Passed {stage}, verified revision {revision}, seeded script: {large}");
    }
}

// Exercise the shared scene format in the actual WebView. The default
// welcome project above also covers first launch and inline storage.
fn seed_script(
    dir: &Path,
    paged: bool,
    with_turn: bool,
    with_relationship: bool,
    with_cues: bool,
    with_paired_draft: bool,
) -> Value {
    let scenes: Vec<_> = (0..96)
        .map(|i| {
            let blocks: Vec<_> = (0..24)
                .map(|j| {
                    let text = format!(
                        "Watch {i}, signal {j}. A light moves across the water. \
                         Someone is standing on the pier, holding the end of a mooring line."
                    );
                    json!({"id": format!("b{i}-{j}"), "kind": "action", "speaker": "", "text": text})
                })
                .collect();
            json!({
                "id": format!("s{i}"), "title": format!("Night watch {i}"),
                "heading": "EXT. PIER - NIGHT", "status": "draft", "notes": "",
                "synopsis": "", "blocks": blocks, "choices": []
            })
        })
        .collect();
    let mut script = json!({
        "id": "coast", "revision": 0, "updatedAt": 0,
        "title": "The coast", "characters": [], "scenes": scenes
    });
    if with_paired_draft {
        let line = &mut script["scenes"][0]["blocks"][1];
        line["text"] = json!("A red light");
        line["emphasis"] = json!([{"start":2,"end":5,"bold":true}]);
    }
    if with_cues {
        script["characters"] = Value::Array((0..85).map(|i| json!({
            "id":format!("pilot{i}"),"name":format!("Pilot {i}"),"description":"","color":"#225588"
        })).collect());
        script["characters"][84]["profile"] = json!({"aliases":"Lookout"});
        let line = &mut script["scenes"][0]["blocks"][1];
        line["kind"] = json!("dialogue");
        line["speaker"] = json!("pilot0");
        line["meta"] = json!({"voice":"recorded"});
    }
    if with_relationship {
        script["characters"] = json!([
            {"id":"lee","name":"Lee","color":"#225588","description":""},
            {"id":"kit","name":"Kit","color":"#aa5599","description":""}
        ]);
        script["relationships"] =
            json!([{"id":"link","from":"lee","to":"kit","label":"Rivals","description":""}]);
    }
    if with_turn {
        script["characters"] =
            json!([{"id":"lee","name":"Lee","description":"","color":"#225588"}]);
        script["characterArcs"] = json!([{
            "id":"trust","characterId":"lee","title":"Trust","initial":-1,"description":"",
            "low":"","high":"","points":[{"id":"signal","sceneId":"s95","title":"Signals the coast",
                "motivation":"","action":"","outcome":"","value":3}]
        }]);
    }
    assert!(serde_json::to_vec(&script).unwrap().len() > 256 * 1024);
    let mut store = Store::open(dir.join("workspace.sqlite3")).unwrap();
    if paged {
        let mut source = Store::open(":memory:").unwrap();
        let first = source.call("save", json!({"project":script})).unwrap();
        let mut file = Vec::new();
        source.export_paged("coast", Some(1), &mut file).unwrap();
        store.import_paged(file.as_slice()).unwrap();
        return first;
    }
    store.call("save", json!({"project":script})).unwrap()
}
