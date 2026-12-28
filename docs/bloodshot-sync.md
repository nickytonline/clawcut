# Bloodshot timeline sync

Clawcut's project timeline stays canonical. This library maps a Bloodshot
v0.1 `edit.json` cut onto that timeline and writes Clawcut trims back
without requiring the Blood toolchain or a GPU.

Bloodshot is early (`0.1.0`, project `version: 1`) and does not promise
backward compatibility before 1.0. [`src/bloodshot-adapter.ts`](../src/bloodshot-adapter.ts)
parses only version 1 and normalizes media, `motion.take/1` live takes,
clips, and the project rate. Later Bloodshot schema versions belong in a
new adapter.

## Timebase

Bloodshot stores integer frames at the project `rate` (`"24"` or
`"30000/1001"`). Clawcut's timeline is 30 fps. Frame counts convert by
nearest frame from the shared clock:

`clawcutFrames = round(bloodshotFrames × 30 × rateDenominator / rateNumerator)`

In and out points use the same conversion so a 24 fps trim stays aligned
after import.

## Matching and tracks

Clips match by stable ID first, then by media file path. One Bloodshot
picture track becomes Clawcut's sequential video track. Additional audio
tracks map to Voice, Music, then Clip audio. Overlapping picture takes
cannot share Clawcut's single video track: Clawcut keeps its cut and the
sync layer returns a structured decision for the agent.

## Import, reverse sync, and re-render

- `importBloodshotProject` maps tracks, takes, and audio in one shot.
- `syncFromBloodshot` applies Bloodshot trims and reorders when Clawcut
  has not changed the same clip. If both sides changed, Clawcut wins.
- `syncToBloodshot` writes Clawcut offsets, durations, and video order
  back into Bloodshot frames.
- `renderAndUpdate` reparses the project JSON after a re-render and slots
  the new media with the cut's in and out points.

Ambiguous path matches and unsupported speed ramps are returned as
prompts rather than guessed.

## Sample fixture

[`tests/fixtures/bloodshot/sample`](../tests/fixtures/bloodshot/sample)
holds a synthetic 24 fps project, `motion.take/1` pose, and short FFmpeg
clips. Unit tests in `src/bloodshot-sync.test.ts` cover multi-track audio,
overlapping takes, and in-place re-render updates.
