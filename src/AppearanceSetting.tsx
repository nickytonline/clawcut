import { appearanceLabels, currentAppearance, setAppearance } from "./appearance";

export function AppearanceSetting({ showScope = false }: { showScope?: boolean }) {
  return (
    <div className="appearance-setting row my-3">
      <div>
        <label htmlFor="appearance" className="font-semibold">
          Appearance
        </label>
        {showScope && (
          <div id="appearance-description" className="text-sm text-(--dim)">
            Applies to all projects on this device.
          </div>
        )}
      </div>
      <select
        id="appearance"
        aria-describedby={showScope ? "appearance-description" : undefined}
        defaultValue={currentAppearance()}
        onChange={(event) => setAppearance(event.target.value)}
      >
        {Object.entries(appearanceLabels).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}
