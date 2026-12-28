# Sample Bloodshot v0.1 project

Synthetic fixture for Clawcut's Bloodshot timeline sync. Media is generated
with FFmpeg (solid colour, sine tones) so tests do not need the Blood
toolchain or a GPU.

- `edit.json` — 24 fps multi-track cut: two picture clips, a `motion.take/1`
  live take, and voice / music / stem audio on tracks 10–12.
- `edit-overlap.json` — picture clips on tracks 0 and 1 that overlap in time.
- `edit-rerender.json` — same cut after an in-place re-render of `shotA` and a
  trim of the opening clip.
- `takes/hero.take.json` — portable `motion.take/1` pose copied into the cut.
- `renders/hero-take.mp4` — picture stand-in for the live take.
- `renders/shot-a-rerender.mp4` — replacement picture for `shotA`.
