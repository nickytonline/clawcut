export const appearanceLabels = { light: "Light", dark: "Dark", system: "Use system" };
const key = "clawcut.appearance";

function appearance(value: string | null) {
  return value === "dark" || value === "system" ? value : "light";
}

export function currentAppearance() {
  return appearance(document.documentElement.dataset.theme ?? null);
}

export function initializeAppearance() {
  let saved = null;
  try {
    saved = localStorage.getItem(key);
  } catch {
    // A window without storage starts in light mode.
  }
  document.documentElement.dataset.theme = appearance(saved);
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) {
      document.documentElement.dataset.theme = appearance(event.newValue);
    }
  });
}

export function setAppearance(value: string) {
  const theme = appearance(value);
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(key, theme);
  } catch {
    // Keep the selection for this window when storage is unavailable.
  }
}
