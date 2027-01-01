---
name: extract-lucide-svg
description: Export original Lucide SVGs by React component name or icon slug for Clawcut source development. Use when matching Electron icons in Blood or preparing editor artwork.
---

Find the component imported from `lucide-react` in `src/`. For an aliased import, use the original name. Run this from the repository root with the requested icons.

```sh
mise exec -- python3 .agents/skills/extract-lucide-svg/scripts/extract.py Cpu Globe BookOpen folder-lock
```

The script reads the exact `lucide-react` version in `package-lock.json` and uses `npm pack` to fetch the matching `lucide-static` archive. It needs Python and npm. It works without `node_modules`, Electron or a running editor.

Use the printed paths under `out/lucide-icons/<version>/`. Git ignores this directory. The script keeps the original SVGs and license and removes its temporary download. If a name is ambiguous, rerun with the exact kebab-case slug. If the matching release is unavailable, report the mismatch before using another version.

For Blood artwork, check `blood/studio/icons.json` for an existing entry before adding one. The source SVG uses `currentColor`. Clawcut's icon sheet uses transparent 64 × 64 cells with a `#273142` stroke. The artwork build generates the white variants. Only change the sheet and its index when the task calls for integration. Keep `blood/studio/LUCIDE-LICENSE` in sync with the exported license when incorporating artwork.
