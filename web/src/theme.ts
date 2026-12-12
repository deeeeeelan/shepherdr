// Theme choice: auto follows the system, light and dark are explicit and stick.
// The palette itself lives in CSS tokens; this module only picks one.

export type ThemeChoice = "auto" | "light" | "dark";

const themeKey = "shepherdr.theme";
const themeColors: Record<"light" | "dark", string> = { light: "#fafafa", dark: "#121212" };

export function parseTheme(value: unknown): ThemeChoice | undefined {
  return value === "auto" || value === "light" || value === "dark" ? value : undefined;
}

export function readTheme(): ThemeChoice {
  try {
    return parseTheme(window.localStorage.getItem(themeKey)) ?? "auto";
  } catch {
    return "auto";
  }
}

export function nextTheme(current: ThemeChoice): ThemeChoice {
  if (current === "auto") return "light";
  if (current === "light") return "dark";
  return "auto";
}

export function themeLabel(choice: ThemeChoice): string {
  return `◐ ${choice}`;
}

function systemDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

// applyTheme writes the choice onto the document and keeps the browser chrome
// colour in step, including after a system change while on auto.
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "auto") delete root.dataset.theme;
  else root.dataset.theme = choice;
  const effective = choice === "auto" ? (systemDark() ? "dark" : "light") : choice;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = themeColors[effective];
  try {
    window.localStorage.setItem(themeKey, choice);
  } catch {
    // A browser that refuses storage keeps the choice until reload.
  }
}

export function watchSystemTheme(): void {
  if (typeof window.matchMedia !== "function") return;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  query.addEventListener("change", () => {
    if (readTheme() === "auto") applyTheme("auto");
  });
}
