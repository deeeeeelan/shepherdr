// #pwa reports what the browser sees about installability. It exists because
// "This app cannot be installed" gives no reason on a phone.

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const manifestPaths = ["/manifest.webmanifest", "/service-worker.js", "/icon-192.png", "/icon-512.png", "/icon-maskable-192.png", "/screenshot-home.png"];

async function fetchCheck(path: string): Promise<Check> {
  try {
    const response = await fetch(path, { cache: "no-store", credentials: "same-origin" });
    const type = response.headers.get("content-type") ?? "";
    const redirected = response.redirected ? " (redirected)" : "";
    return { name: path, ok: response.ok && !response.redirected, detail: `${response.status} ${type}${redirected}` };
  } catch (error) {
    return { name: path, ok: false, detail: `fetch failed: ${String(error)}` };
  }
}

export async function runPwaChecks(): Promise<Check[]> {
  const checks: Check[] = [];
  const standalone = window.matchMedia("(display-mode: standalone)").matches;

  checks.push({ name: "display mode", ok: true, detail: standalone ? "standalone" : "browser tab" });
  checks.push({ name: "secure context", ok: window.isSecureContext, detail: window.isSecureContext ? "yes" : "no" });

  // Service worker: registration, activation, and who controls this page.
  if (!("serviceWorker" in navigator)) {
    checks.push({ name: "service worker", ok: false, detail: "unsupported in this browser" });
  } else {
    try {
      const registration = await navigator.serviceWorker.getRegistration("/");
      checks.push({
        name: "service worker registration",
        ok: registration !== undefined,
        detail: registration ? `scope ${registration.scope}` : "none for /",
      });
      checks.push({
        name: "service worker active",
        ok: registration?.active !== null && registration?.active !== undefined,
        detail: registration?.active?.state ?? "none",
      });
      checks.push({
        name: "page controlled",
        ok: navigator.serviceWorker.controller !== null,
        detail: navigator.serviceWorker.controller ? "yes" : "no (reload after first registration)",
      });
    } catch (error) {
      checks.push({ name: "service worker registration", ok: false, detail: String(error) });
    }
  }

  // Manifest: fetched as the page, then its icon URLs probed.
  try {
    const response = await fetch("/manifest.webmanifest", { cache: "no-store", credentials: "same-origin" });
    checks.push({
      name: "manifest fetch",
      ok: response.ok && !response.redirected,
      detail: `${response.status} ${response.headers.get("content-type") ?? ""}${response.redirected ? " (redirected)" : ""}`,
    });
    const manifest: unknown = await response.json();
    if (typeof manifest === "object" && manifest !== null) {
      const record = manifest as Record<string, unknown>;
      checks.push({ name: "manifest name", ok: typeof record.name === "string", detail: String(record.name ?? "") });
      checks.push({ name: "manifest display", ok: String(record.display ?? "").includes("standalone"), detail: String(record.display ?? "") });
      checks.push({ name: "manifest start_url", ok: typeof record.start_url === "string", detail: String(record.start_url ?? "") });
      const icons = Array.isArray(record.icons) ? record.icons.length : 0;
      checks.push({ name: "manifest icons", ok: icons >= 2, detail: `${icons} entries` });
    }
  } catch (error) {
    checks.push({ name: "manifest fetch", ok: false, detail: String(error) });
  }

  for (const path of manifestPaths.slice(1)) {
    checks.push(await fetchCheck(path));
  }
  return checks;
}

export class PwaPage {
  #host: HTMLElement;

  constructor(host: HTMLElement, onHome: () => void) {
    this.#host = host;
    const header = element("header", "terminal-header");
    const title = element("div", "terminal-title");
    title.append(element("h1", undefined, "Install check"));
    const home = element("button", "terminal-home", "Home");
    home.type = "button";
    home.addEventListener("click", onHome);
    const retry = element("button", "terminal-home", "Recheck");
    retry.type = "button";
    retry.addEventListener("click", () => void this.render());
    header.append(home, title, retry);
    const list = element("div", "pwa-checks");
    list.dataset.role = "list";
    host.className = "pwa-screen";
    host.replaceChildren(header, list);
    void this.render();
  }

  async render(): Promise<void> {
    const list = this.#host.querySelector<HTMLElement>(".pwa-checks");
    if (!list) return;
    list.replaceChildren(element("p", "pwa-note", "Checking…"));
    const checks = await runPwaChecks();
    const nodes = checks.map((check) => {
      const row = element("div", `pwa-row ${check.ok ? "pwa-ok" : "pwa-fail"}`);
      row.append(element("span", "pwa-mark", check.ok ? "✓" : "✗"));
      row.append(element("span", "pwa-name", check.name));
      row.append(element("span", "pwa-detail", check.detail));
      return row;
    });
    const failed = checks.filter((check) => !check.ok).length;
    const summary = element("p", failed === 0 ? "pwa-note pwa-ok" : "pwa-note pwa-fail", failed === 0 ? "All checks pass." : `${failed} check${failed === 1 ? "" : "s"} failed.`);
    list.replaceChildren(summary, ...nodes);
  }

  destroy(): void {
    this.#host.replaceChildren();
  }
}
