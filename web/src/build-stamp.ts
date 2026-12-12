// A page compares the build it loaded with the build the server answers and
// reloads itself when they differ, so a deploy reaches an open tab without a
// person remembering to refresh.

const pollInterval = 60_000;

export function parseBuildId(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const id = (value as Record<string, unknown>).id;
  if (typeof id !== "string" || !/^[0-9a-f]{8,64}$/.test(id)) return undefined;
  return id;
}

export type BuildAction = "none" | "reload" | "wait";

// buildAction decides what a page does when it sees a different build. Unsent
// input outranks the reload: a person mid-sentence keeps their text and gets a
// notice instead.
export function buildAction(loaded: string | undefined, next: string | undefined, unsentInput: boolean): BuildAction {
  if (loaded === undefined || next === undefined) return "none";
  if (loaded === next) return "none";
  return unsentInput ? "wait" : "reload";
}

export async function fetchBuildId(): Promise<string | undefined> {
  try {
    const response = await fetch("/api/build", {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return undefined;
    return parseBuildId(await response.json());
  } catch {
    return undefined;
  }
}

export interface BuildWatchOptions {
  onReload(): void;
  onWait(): void;
  hasUnsentInput(): boolean;
  load(): Promise<string | undefined>;
}

// BuildWatch polls while the page is visible. It reloads once, at most, when it
// sees a build it did not load.
export class BuildWatch {
  #options: BuildWatchOptions;
  #loaded: string | undefined;
  #timer: number | undefined;
  #checking = false;
  #waited = false;

  constructor(options: BuildWatchOptions) {
    this.#options = options;
  }

  get loaded(): string | undefined {
    return this.#loaded;
  }

  async start(): Promise<void> {
    this.#loaded = await this.#options.load();
    if (this.#timer !== undefined) window.clearInterval(this.#timer);
    this.#timer = window.setInterval(() => void this.#check(), pollInterval);
  }

  stop(): void {
    if (this.#timer !== undefined) window.clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async #check(): Promise<void> {
    if (this.#checking || document.visibilityState !== "visible") return;
    this.#checking = true;
    try {
      const next = await this.#options.load();
      const action = buildAction(this.#loaded, next, this.#options.hasUnsentInput());
      if (action === "reload") {
        this.#options.onReload();
        this.stop();
        return;
      }
      if (action === "wait" && !this.#waited) {
        this.#waited = true;
        this.#options.onWait();
      }
    } finally {
      this.#checking = false;
    }
  }
}

