---
name: blood-ui
description: Build, change, review and debug Clawcut's native Blood UI. Use for controls, layouts, dialogs, menus, text input, keyboard navigation, pointer gestures and viewer feedback in the editor source.
---

# Blood UI

## Start with the interaction

Find the closest working control in `blood/studio/src/`. Follow it from the view through `window.blood` (`update`, focus and invalidation) to `main.blood` (`act` and editor state). Check the pinned API with `blood guide ui` from `blood/` when needed.

For a new control, decide what a click, keyboard activation, cancellation and completion should do. Identify state that should survive, such as the current project, selection, draft or playhead. Infer ordinary platform behavior from neighboring controls. Ask only when the product choice changes the outcome. For a regression, replay the reported sequence on the current build first.

## Build with the existing UI

- Reuse `button`, `hit`, `paint`, `ink` and the existing icon atlas in `view.blood`. Give icon-only controls an action name. Check the enabled, disabled, selected and keyboard-focused appearances in both themes.
- Use stable element IDs. Keep a moving item's identity through reordering. Use the same layout bounds for drawing and hit testing. Inspect the narrowest supported panel and long labels before tuning the default width.
- Keep the view declarative. Route input through typed actions on the owning state. Guard invalid transitions there too. A disabled button cannot prevent a shortcut or a late worker result.
- Keep file access, process calls and decoding out of draw functions. On async completion, verify the request still belongs to the active project and revision before applying it. Invalidate the window when the visible state changes.

## Exercise the parts that can interfere

Pick the checks that match the change.

| Interaction | Check | Local example in `blood/studio/src/` |
| --- | --- | --- |
| Menus and dialogs | Anchor to the trigger in every affected dock. Consume outside clicks, return focus on dismissal and keep background shortcuts inactive. Test empty, loading, long and failed lists. Preserve unsent text. | `model_picker_test.blood`, `setup_test.blood` |
| Text fields | Test word selection, copy, replacement, deletion, cancel and reopening on another item. A focused field owns editing keys before timeline shortcuts. | `field_selection_test.blood` |
| Pointer gestures | Distinguish click, drag threshold, body and handles. Test a narrow item, zoom, release outside, cancellation and a single undo. Check linked audio and unrelated clips. | `clip_move_test.blood`, `clip_trim_test.blood` |
| Media feedback | Separate steady playback, drag in both directions and release. Check cuts, cold and warm caches, invalidation after an edit, mute and playback resume. Count stale frames and placeholders separately. | `scrub_frames_test.blood`, `scrub_audio_test.blood` |

## Verify through the rendered control

State tests can pass even when a neighboring button takes the click. Use a Blood scene for routing and geometry. Start from a disposable fixture, render it, find the control by ID and send real scene input. For example, with a chat fixture and a ready model list, this checks that the model control opens its own menu.

```blood
let scene = ui.Scene.open<Action>(4096, 1120.0, 720.0)
scene.prefer(.Instant)
let sh = ui.FakeShell {}
setup_click(mut scene, mut s, model_trigger(.Right))
let _ = scene.step_with(s, mut sh, ui.OutlineText {}, screen)
assert s.popup is .ModelPicker
scene.input_with(mut s, .Key { key: .Escape }, screen, handle)
let _ = scene.step_with(s, mut sh, ui.OutlineText {}, screen)
assert s.popup is .Closed && scene.focused() == model_trigger(.Right)
```

`setup_click` in `setup_test.blood` resolves the rendered rectangle. For overlapping targets or drags, use `scene.rect_of` and exercise the actual edge or path. Step the scene after changes to focus or layout. Assert the intended result and at least one thing that must remain unchanged.

Run the focused test from `blood/`, for example `blood --frozen test -k "model picker"`. Follow the [repository checks](../../../AGENTS.md#verify-the-change). For platform behavior, repeat the gesture in a rebuilt window on disposable data. Check that the running process actually loaded the change. A development watcher may rebuild the host or keep the last working build after a compiler error.

Report which behavior you observed, on which platform and with which fixture. Distinguish scene tests, offscreen renders and hands-on checks. A submitted frame does not measure physical display latency. A dummy audio sink cannot confirm what a person hears.
