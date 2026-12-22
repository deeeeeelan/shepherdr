import "./style.css";
import { AccessController, hasInvitationFragment, invitationPathToken, invitationToken, type AccessProbe } from "./access";
import { HomeView } from "./home-view";
import {
  HomeConnectionOwner,
  HomeResumeTracker,
  homeConnectionAllowed,
  homeReachability as deriveHomeReachability,
  maintainHomeConnection,
  nextHomeCheckDelay,
  refreshHomeConnectionView,
  HOME_RETRY_DELAY_MS,
  homeCheckDueAfter,
  resumeHomeConnection,
  type HomeAccessMode,
  type HomeConnectionReplacement,
  type HomeReachability,
} from "./home-connection";
import {
  allTerminals,
  automaticAllTerminalsPlace,
  chooseHerdr,
  emptyHomeState,
  findTerminal,
  herdrPresent,
  herdrSwitchShown,
  homeRowFor,
  inView,
  readRememberedHerdr,
  rememberHerdr,
  suggestedFolders,
  viewCount,
  type Herdr,
  type HomeMode,
  type TemporaryView,
  type HomePlace,
  type HomeSides,
  type HomeState,
  type TerminalEntry,
} from "./home-model";
import { parseCompleteHomeState } from "./home-parser";
import { closeTerminalWhileCached, TerminalPage } from "./terminal-page";
import { BuildWatch, fetchBuildId } from "./build-stamp";
import { fetchFleet, needsAttention, type Fleet, type FleetCard } from "./fleet-model";
import { FleetPage } from "./fleet-view";
import { PwaPage } from "./pwa-view";
import { applyTheme, nextTheme, readTheme, themeLabel, watchSystemTheme } from "./theme";
import { ChatPage } from "./chat-view";
import { chatHash, parseChatRoute, type ChatRoute } from "./chat-route";
import type { ReaderDraft } from "./terminal/reader-view";
import { parseTerminalRoute, returningToHome, terminalHash, terminalRouteOutcome, type TerminalRoute } from "./terminal-route";
import { WorkspaceActionsClient } from "./workspace-actions";
import { TerminalActionsClient, type TerminalActionTarget } from "./terminal-actions";
import { NotificationsController } from "./notifications";
import { settingsAction } from "./settings-action";
import {
  filterSource,
  parseSharedMessage,
  parseSharedRoute,
  readSharedSort,
  rememberSharedSort,
  sharedHash,
  terminalFrom,
  unseenCount,
  withLiveNames,
  type SharedFile,
  type SharedFrom,
  type SharedRoute,
  type SharedTerminal,
} from "./shared-model";
import { SharedPage } from "./shared-view";
import { askForFileMessage } from "./agent-note";

interface HomeHeartbeat {
  epoch: string;
  type: "home.heartbeat";
}

const serverEpochPattern = /^[0-9a-f]{32}$/;

function isHomeHeartbeat(message: unknown): message is HomeHeartbeat {
  return typeof message === "object" && message !== null &&
    "type" in message && message.type === "home.heartbeat" &&
    "epoch" in message && typeof message.epoch === "string" && serverEpochPattern.test(message.epoch);
}

const appNode = document.querySelector<HTMLElement>("#app");
if (!appNode) throw new Error("Application root is missing");
const app: HTMLElement = appNode;
const notificationsNode = document.querySelector<HTMLElement>("#notifications");
if (!notificationsNode) throw new Error("Notifications root is missing");
const notifications = new NotificationsController(notificationsNode);
const accessNode = document.querySelector<HTMLElement>("#access");
if (!accessNode) throw new Error("Access root is missing");
const workspaceActions = new WorkspaceActionsClient();
const terminalActions = new TerminalActionsClient();

// Each Home message carries both Herdrs. Home shows one of them; the other is
// kept for the switch, notification settings and terminal links.
let sides: HomeSides = { core: emptyHomeState(), tui: emptyHomeState() };
// The files agents shared, as the Home connection last listed them;
// undefined until the first list arrives.
let sharedFiles: SharedFile[] | undefined;
let sharedSort = readSharedSort(() => window.localStorage);
let sharedPage: SharedPage | undefined;
// The list in view that this browser last told the server about, so it can
// mark those files seen; "" when none is.
let sentSharedView = "";
// askingTerminal gets Ask for a file's message in its composer when it opens.
let askingTerminal: SharedTerminal | undefined;
// drafts keeps Reader's unsent message and pending files for each terminal
// whose page gave way to Shared files, until that terminal opens again or
// Home shows.
const drafts = new Map<string, ReaderDraft>();

function draftKey(terminal: SharedTerminal): string {
  return `${terminal.herdr} ${terminal.paneID} ${terminal.terminalID}`;
}
// shownHerdr stays undefined until both Herdrs are settled (Loading terminals).
let shownHerdr: Herdr | undefined;
let rememberedHerdr = readRememberedHerdr(() => window.localStorage);
const loadingState = emptyHomeState();
const homeConnections = new HomeConnectionOwner<WebSocket>();
const homeResumeTracker = new HomeResumeTracker();
let homeTimer: number | undefined;
let lastValidHomeFrameAt = performance.now();
let selectedTerminal: TerminalEntry | undefined;
let selectedTerminalHerdr: Herdr | undefined;
let homeScroll = 0;
let homeFocusPane: string | undefined;
let homeFocusWorkspace: string | undefined;
let homeAnchorTop: number | undefined;
let homeHadListFocus = false;
let lastFocusedHomePane: string | undefined;
let lastFocusedHomeWorkspace: string | undefined;
let allTerminalsScroll = 0;
let allTerminalsFocusPane: string | undefined;
let allTerminalsFocusWorkspace: string | undefined;
let homeMode: HomeMode = "all";
let restoreHomePlace = false;
let publishedStateSignature = "";
let renderedTerminalPane: string | undefined;
let renderedTerminalHerdr: TerminalRoute["herdr"] | undefined;
let terminalPage: TerminalPage | undefined;
let chatPage: ChatPage | undefined;
let fleetPage: FleetPage | undefined;
let pwaPage: PwaPage | undefined;

function pwaRouteActive(): boolean {
  return window.location.hash === "#pwa";
}

function fleetRouteActive(): boolean {
  return window.location.hash === "#fleet";
}

function openFleetCardChat(card: FleetCard): void {
  const herdr = card.herdr === "core" ? "core" : "tui";
  window.location.hash = chatHash(herdr, card.pane, card.terminal);
}

function openFleetCardTerminal(card: FleetCard): void {
  const herdr = card.herdr === "core" ? "core" : "tui";
  window.location.hash = terminalHash(herdr, card.pane, card.terminal);
}
type AppAccessMode = HomeAccessMode;
const pathTrust = invitationPathToken(window.location.pathname);
let trustRoute = pathTrust !== undefined || hasInvitationFragment(window.location.hash);
let trustToken = pathTrust ?? invitationToken(window.location.hash);
let accessMode: AppAccessMode = trustRoute ? "trust" : "checking";
let sessionRotating = false;
let accessProbePending = false;
let accessProbeVersion = 0;
let accessProbeStartedAt = 0;
let accessProbeTimer: number | undefined;
let homeAuthorityReady = false;
if (trustRoute) history.replaceState(null, "", (pathTrust !== undefined ? "/" : window.location.pathname) + window.location.search);
const accessController = new AccessController(accessNode, {
  onSessionRotated: accessSessionRotated,
  onSessionRotating: (active) => { sessionRotating = active; },
  onSignedIn: accessSignedIn,
  onSignedOut: accessSignedOut,
});
notifications.setDeviceSettingsHandler(
  (host, closeSettings) => void accessController.openDevices(host, closeSettings),
  () => accessController.closeDevices(),
);
// fleet holds per-pane model, context and cost for Home rows. It refreshes on
// its own slow beat, well apart from the home socket.
let fleet: Fleet = new Map();
let fleetTimer: number | undefined;

function scheduleFleetRefresh(delay = 2_000): void {
  if (fleetTimer !== undefined) window.clearTimeout(fleetTimer);
  fleetTimer = window.setTimeout(() => {
    fleetTimer = undefined;
    void fetchFleet().then((next) => {
      if (!next) return;
      fleet = next;
      if (homeInterfaceActive()) renderHome();
    });
  }, delay);
}

let themeChoice = readTheme();
applyTheme(themeChoice);
watchSystemTheme();

function cycleTheme(): void {
  themeChoice = nextTheme(themeChoice);
  applyTheme(themeChoice);
}

const homeView = new HomeView(app, {
  isHomeActive: homeInterfaceActive,
  onFocusPane: (paneID) => {
    lastFocusedHomePane = paneID;
    lastFocusedHomeWorkspace = undefined;
  },
  onFocusWorkspace: (workspaceID) => {
    lastFocusedHomePane = undefined;
    lastFocusedHomeWorkspace = workspaceID;
  },
  onOpen: openPane,
  onChat: openChat,
  onOpenCreated: openCreatedTerminal,
  onNotifications: () => notifications.openSettings(),
  onShared: () => openSharedFiles(),
  onTheme: cycleTheme,
  onFleet: () => { window.location.hash = "fleet"; },
  onShowAll: showAllTerminals,
  onShowBlocked: () => showStatusTerminals("blocked"),
  onShowError: () => showStatusTerminals("error"),
  onShowPinned: () => showStatusTerminals("pinned"),
  onShowHerdr: switchHerdr,
  prepareWorkspaceAction: (request) => workspaceActions.prepare(request),
  runWorkspaceAction: (request) => workspaceActions.run(request),
  prepareTerminalAction: (request) => terminalActions.prepare(request),
  runTerminalAction: (request) => terminalActions.run(request),
});

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, action: () => void): HTMLButtonElement {
  const node = element("button", undefined, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function webSocketURL(endpoint: string): URL {
  const url = new URL(endpoint, window.location.href);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return url;
}

function createHomeSocket(): WebSocket {
  return new WebSocket(webSocketURL("/api/home"));
}

function activateHomeSocket(socket: WebSocket): void {
  socket.addEventListener("open", () => {
    if (!homeConnections.owns(socket)) return;
    // A new connection has no list in view until this browser says so.
    sentSharedView = "";
    syncSharedView();
    scheduleHomeCheck();
  });
  socket.addEventListener("message", (event) => {
    if (!homeConnections.owns(socket)) return;
    try {
      const raw = String(event.data);
      const parsed: unknown = JSON.parse(raw);
      const now = performance.now();
      const wasCurrent = homeEvidenceCurrent();
      if (isHomeHeartbeat(parsed)) {
        homeConnections.recordValidFrame(socket);
        homeReconnectDelay = HOME_RETRY_DELAY_MS;
        lastValidHomeFrameAt = now;
        if (!wasCurrent) render();
        scheduleHomeCheck();
        return;
      }
      const shared = parseSharedMessage(parsed);
      if (shared) {
        homeConnections.recordValidFrame(socket);
        lastValidHomeFrameAt = now;
        sharedFiles = shared;
        renderShared();
        scheduleHomeCheck();
        return;
      }
      const completeState = parseCompleteHomeState(parsed);
      if (!completeState) throw new Error("invalid Home frame");
      homeConnections.recordValidFrame(socket);
      homeReconnectDelay = HOME_RETRY_DELAY_MS;
      lastValidHomeFrameAt = now;
      const changed = raw !== publishedStateSignature;
      sides = { core: completeState.core, tui: completeState.tui };
      scheduleFleetRefresh(1_500);
      publishedStateSignature = raw;
      notifications.setPresent({ core: herdrPresent(sides.core), tui: herdrPresent(sides.tui) });
      const shownChanged = settleShownHerdr();
      if (changed || shownChanged || !wasCurrent) render();
      scheduleHomeCheck();
    } catch {
      socket.close();
    }
  });
  socket.addEventListener("close", (event) => {
    if (!homeConnections.release(socket)) return;
    if (sessionRotating) return;
    if (accessMode === "active") {
      homeAuthorityReady = false;
      scheduleHomeReconnect(event.code);
      return;
    }
    scheduleHomeCheck();
  });
  scheduleHomeCheck();
}

// homeReconnect holds the growing delay between attempts while the page is
// visible. Cloudflare Access and a phone changing networks both drop the socket
// without telling the page why, so the page asks again rather than waiting.
let homeReconnectDelay = HOME_RETRY_DELAY_MS;
let homeReconnectTimer: number | undefined;

function scheduleHomeReconnect(closeCode: number): void {
  if (homeReconnectTimer !== undefined) return;
  if (document.visibilityState !== "visible") return;
  const delay = homeReconnectDelay;
  homeReconnectDelay = Math.min(homeReconnectDelay * 2, 15_000);
  homeReconnectTimer = window.setTimeout(() => {
    homeReconnectTimer = undefined;
    if (document.visibilityState !== "visible") return;
    // Refresh authority first: an expired Access session must show sign-in, not
    // a silent retry loop.
    probeAccessThenReconnect(closeCode === 1006 || closeCode === 1001);
  }, delay);
}

async function probeAccessThenReconnect(retryAnyway: boolean): Promise<void> {
  const mode = await Promise.race<AccessProbe>([
    accessController.probe(),
    new Promise<AccessProbe>((resolve) => window.setTimeout(() => resolve("unavailable"), 5_000)),
  ]);
  if (mode === "signed-out") {
    accessSignedOut();
    return;
  }
  if (mode === "protected") {
    accessMode = "active";
    homeAuthorityReady = true;
    connectHome("now");
    return;
  }
  if (mode === "sign-in-off") {
    accessMode = "sign-in-off";
    connectHome("now");
    return;
  }
  // Still unknown: a network that is not up yet, or Access unreachable.
  if (retryAnyway) scheduleHomeReconnect(1006);
}

function connectHome(replacement: HomeConnectionReplacement = "when-needed"): void {
  if (accessMode === "checking" || (accessMode === "active" && !homeAuthorityReady)) probeAccess();
  const maintenance = maintainHomeConnection(
    homeReachability(),
    homeConnections,
    homeSocketIsActive,
    createHomeSocket,
    activateHomeSocket,
    performance.now(),
    replacement,
    homeConnectionAllowed(accessMode, homeAuthorityReady),
  );
  // A refused attempt ("stopped") must still wake up. Without a timer here the
  // page stays Offline until a reload, which is what a resumed tab showed.
  if (maintenance === "waiting" || homeCheckDueAfter(maintenance, accessMode)) scheduleHomeCheck();
}

function probeAccess(): void {
  if (accessMode !== "checking" && accessMode !== "active") return;
  if (accessProbePending) {
    // A probe that began just before the tab froze can stay pending forever,
    // because a frozen fetch resolves neither way. Treat it as stale.
    if (performance.now() - accessProbeStartedAt < 5_000) return;
    cancelAccessProbe();
  }
  const version = accessProbeVersion;
  accessProbePending = true;
  accessProbeStartedAt = performance.now();
  accessProbeTimer = window.setTimeout(() => {
    if (version !== accessProbeVersion) return;
    cancelAccessProbe();
    if (accessMode === "active" || accessMode === "checking") scheduleHomeCheck();
  }, 5_000);
  void accessController.probe().then((mode) => {
    if (version !== accessProbeVersion) return;
    if (accessProbeTimer !== undefined) window.clearTimeout(accessProbeTimer);
    accessProbeTimer = undefined;
    accessProbePending = false;
    accessProbeStartedAt = 0;
    applyAccessProbe(mode);
  });
}

function cancelAccessProbe(): void {
  accessProbeVersion++;
  accessProbePending = false;
  accessProbeStartedAt = 0;
  if (accessProbeTimer !== undefined) window.clearTimeout(accessProbeTimer);
  accessProbeTimer = undefined;
}

function shownState(): HomeState {
  return shownHerdr === undefined ? loadingState : sides[shownHerdr];
}

function liveActionsAvailable(herdr: Herdr | undefined = shownHerdr): boolean {
  if (herdr === undefined) return false;
  const state = sides[herdr];
  return (accessMode === "active" || accessMode === "sign-in-off") && state.has_home && homeEvidenceCurrent() && state.connection === "live" && !state.last_known;
}

// settleShownHerdr picks the Herdr Home shows once both are settled, and again
// only if the shown one is no longer present. It reports a change.
function settleShownHerdr(): boolean {
  if (shownHerdr !== undefined && herdrPresent(sides[shownHerdr])) return false;
  const next = chooseHerdr(sides, rememberedHerdr);
  if (next === shownHerdr) return false;
  showHerdr(next);
  return true;
}

// showHerdr changes the shown Herdr. The two are different lists, so Home
// returns to all terminals and forgets places kept for the other one.
function showHerdr(herdr: Herdr | undefined): void {
  shownHerdr = herdr;
  homeMode = "all";
  allTerminalsScroll = 0;
  allTerminalsFocusPane = undefined;
  allTerminalsFocusWorkspace = undefined;
  lastFocusedHomePane = undefined;
  lastFocusedHomeWorkspace = undefined;
}

function switchHerdr(herdr: Herdr): void {
  if (herdr === shownHerdr) return;
  rememberedHerdr = herdr;
  rememberHerdr(() => window.localStorage, herdr);
  showHerdr(herdr);
  homeScroll = 0;
  homeFocusPane = undefined;
  homeFocusWorkspace = undefined;
  homeAnchorTop = undefined;
  homeHadListFocus = false;
  restoreHomePlace = true;
  renderHome();
}

function homeReachability(): HomeReachability {
  return deriveHomeReachability(lastValidHomeFrameAt, performance.now());
}

function homeEvidenceCurrent(): boolean {
  return homeReachability() === "current";
}

function homeSocketActive(): boolean {
  return homeConnections.active(homeSocketIsActive);
}

function homeSocketIsActive(socket: WebSocket): boolean {
  return socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING;
}

function scheduleHomeCheck(): void {
  window.clearTimeout(homeTimer);
  homeTimer = undefined;
  const now = performance.now();
  const delay = nextHomeCheckDelay(
    lastValidHomeFrameAt,
    now,
    homeSocketActive(),
    homeConnections.awaitingFirstValidFrame ? homeConnections.attemptStartedAt : undefined,
  );
  homeTimer = window.setTimeout(checkHomeConnection, delay);
}

function checkHomeConnection(): void {
  homeTimer = undefined;
  const now = performance.now();
  const reachability = deriveHomeReachability(lastValidHomeFrameAt, now);
  if (reachability !== "current") {
    refreshHomeConnectionView(homeInterfaceActive(), renderHome);
  }
  connectHome();
}

function terminalPaneFromHash(): string | undefined {
  return parseTerminalRoute(window.location.hash)?.paneID;
}

// routePageActive reports a page that is not Home. Resuming must not replace it
// with Home; the route keeps its own page.
function routePageActive(): boolean {
  const hash = window.location.hash;
  return pwaRouteActive() || fleetRouteActive() || parseChatRoute(hash) !== undefined || terminalPaneFromHash() !== undefined || parseSharedRoute(hash) !== undefined;
}

function homeInterfaceActive(): boolean {
  return (accessMode === "active" || accessMode === "sign-in-off") && !routePageActive();
}

// sharedViewMessage is what this browser tells the server about the Shared
// files list: which one is in view, so the server marks its files seen.
function sharedViewMessage(): string {
  const route = parseSharedRoute(window.location.hash);
  const shown = (accessMode === "active" || accessMode === "sign-in-off") && route !== undefined &&
    document.visibilityState === "visible";
  if (!shown) return JSON.stringify({ type: "shared.leave" });
  const filter = route.filter;
  if (!filter) return JSON.stringify({ type: "shared.view", all: true });
  const source = filterSource(sharedFiles ?? [], filter) ?? "";
  return JSON.stringify({
    type: "shared.view",
    herdr: filter.herdr,
    source,
    pane_id: filter.terminal?.paneID ?? "",
    terminal_id: filter.terminal?.terminalID ?? "",
  });
}

function syncSharedView(): void {
  const message = sharedViewMessage();
  if (message === sentSharedView || (sentSharedView === "" && message.includes("shared.leave"))) return;
  const socket = homeConnections.current;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(message);
  sentSharedView = message;
}

function sharedMarkHerdr(herdr: Herdr): boolean {
  return herdrSwitchShown(sides) && shownHerdr !== undefined && herdr !== shownHerdr;
}

// terminalLabel names a Terminal page's terminal from Home.
function terminalLabel(terminal: SharedTerminal): SharedFrom | undefined {
  const entry = findTerminal(sides[terminal.herdr].home, terminal.paneID);
  if (!entry || entry.terminal.terminal_id !== terminal.terminalID) return undefined;
  return terminalFrom(terminal.herdr, entry);
}

// renderShared shows the shared files list wherever it appears: the Home
// and Terminal counts, the Terminal notice and the Shared files page.
function renderShared(): void {
  homeView.setSharedCount(unseenCount(sharedFiles ?? []));
  if (sharedFiles) terminalPage?.setShared(sharedFiles);
  const route = parseSharedRoute(window.location.hash);
  if (sharedPage && route) {
    const terminal = route.filter?.terminal;
    const label = terminal ? terminalLabel(terminal) : undefined;
    sharedPage.update({
      canAsk: terminal !== undefined && label !== undefined && liveActionsAvailable(terminal.herdr),
      files: sharedFiles && withLiveNames(sharedFiles, (herdr, target) =>
        terminalLabel({ herdr, paneID: target.pane_id, terminalID: target.terminal_id })),
      markHerdr: sharedMarkHerdr,
      route,
      sort: sharedSort,
      ...(label ? { terminalLabel: label } : {}),
    });
  }
  syncSharedView();
}

function renderSharedPage(): void {
  const draft = terminalPage?.draft();
  if (terminalPage && draft) drafts.set(draftKey(terminalPage), draft);
  terminalPage?.destroy();
  terminalPage = undefined;
  document.body.classList.remove("terminal-active");
  if (!sharedPage) {
    window.scrollTo(0, 0);
    sharedPage = new SharedPage(app, {
      askForFile: () => {
        const terminal = parseSharedRoute(window.location.hash)?.filter?.terminal;
        if (!terminal) return;
        askingTerminal = terminal;
        window.location.hash = terminalHash(terminal.herdr, terminal.paneID, terminal.terminalID);
      },
      back: () => {
        const back = parseSharedRoute(window.location.hash)?.back;
        window.location.hash = back ? terminalHash(back.herdr, back.paneID, back.terminalID) : "";
      },
      navigate: (route: SharedRoute) => { window.location.hash = sharedHash(route); },
      openTerminal: (herdr, target) => { window.location.hash = terminalHash(herdr, target.pane_id, target.terminal_id); },
      remove: removeSharedFiles,
      sort: (sort) => {
        sharedSort = sort;
        rememberSharedSort(() => window.localStorage, sort);
        renderShared();
      },
    });
  }
  renderShared();
}

function closeSharedPage(): void {
  sharedPage?.destroy();
  sharedPage = undefined;
}

async function removeSharedFiles(ids: string[]): Promise<boolean> {
  try {
    const response = await fetch("/api/shared/delete", {
      method: "POST",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function openSharedFiles(terminal?: SharedTerminal): void {
  window.location.hash = sharedHash(terminal ? { back: terminal, filter: { herdr: terminal.herdr, terminal } } : {});
}

function render(): void {
  if (accessMode === "trust") {
    terminalPage?.destroy();
    terminalPage = undefined;
    closeSharedPage();
    accessController.renderTrust(app, trustToken ?? "");
    return;
  }
  if (accessMode === "signed-out") {
    terminalPage?.destroy();
    terminalPage = undefined;
    closeSharedPage();
    accessController.renderSignIn(app);
    return;
  }
  if (accessMode === "checking") {
    terminalPage?.destroy();
    terminalPage = undefined;
    closeSharedPage();
    accessController.renderChecking(app);
    return;
  }
  if (pwaRouteActive()) {
    renderPwaPage();
    return;
  }
  closePwaPage();
  if (fleetRouteActive()) {
    renderFleetPage();
    return;
  }
  closeFleetPage();
  const chatRoute = parseChatRoute(window.location.hash);
  if (chatRoute) {
    renderChatPage(chatRoute);
    return;
  }
  closeChatPage();
  if (parseSharedRoute(window.location.hash)) {
    renderSharedPage();
    return;
  }
  closeSharedPage();
  const route = parseTerminalRoute(window.location.hash);
  const paneID = route?.paneID;
  if (returningToHome(renderedTerminalPane, paneID)) {
    restoreHomePlace = true;
    // Home from a terminal shows that terminal's Herdr for this visit.
    const from = renderedTerminalHerdr;
    if (from !== undefined && from !== "unknown" && from !== shownHerdr && shownHerdr !== undefined && herdrPresent(sides[from])) {
      showHerdr(from);
      homeScroll = 0;
      homeFocusPane = renderedTerminalPane;
      homeFocusWorkspace = undefined;
      homeAnchorTop = undefined;
      homeHadListFocus = true;
    }
  }
  renderedTerminalPane = paneID;
  renderedTerminalHerdr = route?.herdr;
  if (route) {
    renderTerminal(route);
  } else {
    renderHome();
  }
}

function closePwaPage(): void {
  pwaPage?.destroy();
  pwaPage = undefined;
}

function renderPwaPage(): void {
  if (pwaPage) return;
  closeFleetPage();
  chatPage?.destroy();
  chatPage = undefined;
  terminalPage?.destroy();
  terminalPage = undefined;
  pwaPage = new PwaPage(app, () => { window.location.hash = ""; });
}

function closeFleetPage(): void {
  fleetPage?.destroy();
  fleetPage = undefined;
}

function renderFleetPage(): void {
  if (fleetPage) return;
  chatPage?.destroy();
  chatPage = undefined;
  terminalPage?.destroy();
  terminalPage = undefined;
  closeSharedPage();
  fleetPage = new FleetPage(app, {
    onHome: () => { window.location.hash = ""; },
    onChat: openFleetCardChat,
    onTerminal: openFleetCardTerminal,
    load: fetchFleet,
  });
}

function closeChatPage(): void {
  chatPage?.destroy();
  chatPage = undefined;
}

let chatSessionKey = "";

function renderChatPage(route: ChatRoute): void {
  const herdr = route.herdr === "core" ? "core" : "tui";
  const entry = findTerminal(sides[herdr].home, route.paneID);
  const title = entry?.terminal.title ?? "Chat";
  const terminalID = route.terminalID ?? entry?.terminal.terminal_id;
  if (!terminalID) {
    window.location.hash = "";
    return;
  }
  const routeKey = `${route.session ?? ""}`;
  if (chatPage?.herdr === herdr && chatPage.paneID === route.paneID && chatPage.terminalID === terminalID && chatSessionKey === routeKey) {
    chatPage.updateTarget(title, entry?.terminal.agent?.status);
    return;
  }
  chatSessionKey = routeKey;
  terminalPage?.destroy();
  terminalPage = undefined;
  closeChatPage();
  chatPage = new ChatPage(app, {
    herdr,
    paneID: route.paneID,
    terminalID,
    ...(route.session !== undefined ? { session: route.session } : {}),
  }, {
    title,
    ...(entry?.terminal.agent?.status ? { subtitle: entry.terminal.agent.status } : {}),
    onHome: () => { window.location.hash = ""; },
    onTerminal: () => { window.location.hash = terminalHash(herdr, route.paneID, terminalID); },
    onTheme: cycleTheme,
    themeLabel: () => themeLabel(themeChoice),
    onPickSession: (file) => {
      window.location.hash = chatHash(herdr, route.paneID, terminalID, file);
    },
  });
}

function renderHome(): void {
  terminalPage?.destroy();
  terminalPage = undefined;
  drafts.clear();
  const state = shownState();
  const automaticPlace = automaticAllTerminalsPlace(homeMode, viewCount(homeMode, state.home), {
    focusPane: allTerminalsFocusPane,
    focusWorkspace: allTerminalsFocusWorkspace,
    scroll: allTerminalsScroll,
  });
  if (automaticPlace) restoreAllTerminalsPlace(automaticPlace);
  document.body.classList.remove("terminal-active");
  homeView.render({
    actionsAvailable: liveActionsAvailable(),
    herdr: shownHerdr ?? "tui",
    herdrSwitch: shownHerdr !== undefined && herdrSwitchShown(sides),
    mode: homeMode,
    reachability: homeReachability(),
    signInOff: accessMode === "sign-in-off",
    restore: restoreHomePlace
      ? {
          anchorTop: homeAnchorTop,
          focusPane: homeHadListFocus ? homeFocusPane : undefined,
          focusWorkspace: homeHadListFocus ? homeFocusWorkspace : undefined,
          pane: homeFocusPane,
          scroll: homeScroll,
          workspace: homeFocusWorkspace,
        }
      : undefined,
    state,
    suggestedFolders: suggestedFolders(sides),
    fleet,
    attention: needsAttention([...fleet.values()]),
    blocked: [...fleet.values()].some((card) => card.status === "blocked"),
  });
  homeView.setSharedCount(unseenCount(sharedFiles ?? []));
  syncSharedView();
  homeFocusPane = undefined;
  homeFocusWorkspace = undefined;
  homeAnchorTop = undefined;
  homeHadListFocus = false;
  restoreHomePlace = false;
}

function applyAccessProbe(mode: AccessProbe): void {
  if (mode === "protected") {
    const changed = accessMode !== "active";
    accessMode = "active";
    homeAuthorityReady = true;
    trustRoute = false;
    trustToken = undefined;
    notifications.setDeviceSettingsAvailable(true);
    if (changed) void notifications.init();
    render();
    connectHome();
    return;
  }
  if (mode === "sign-in-off") {
    const changed = accessMode !== "sign-in-off";
    accessMode = "sign-in-off";
    homeAuthorityReady = false;
    notifications.setDeviceSettingsAvailable(false);
    if (changed) void notifications.init();
    render();
    connectHome();
    return;
  }
  if (mode === "signed-out") {
    accessSignedOut();
    return;
  }
  scheduleHomeCheck();
}

function accessSignedIn(): void {
  accessController.close();
  cancelAccessProbe();
  accessMode = "checking";
  homeAuthorityReady = false;
  trustRoute = false;
  trustToken = undefined;
  homeConnections.clear();
  window.clearTimeout(homeTimer);
  homeTimer = undefined;
  lastValidHomeFrameAt = performance.now();
  render();
  probeAccess();
}

function accessSessionRotated(): void {
  cancelAccessProbe();
  homeConnections.clear();
  window.clearTimeout(homeTimer);
  homeTimer = undefined;
  homeAuthorityReady = false;
  lastValidHomeFrameAt = performance.now();
  probeAccess();
}

function accessSignedOut(): void {
  if (homeReconnectTimer !== undefined) window.clearTimeout(homeReconnectTimer);
  homeReconnectTimer = undefined;
  accessController.close();
  cancelAccessProbe();
  terminalPage?.destroy();
  terminalPage = undefined;
  homeConnections.clear();
  window.clearTimeout(homeTimer);
  homeTimer = undefined;
  homeAuthorityReady = false;
  sides = { core: emptyHomeState(), tui: emptyHomeState() };
  showHerdr(undefined);
  publishedStateSignature = "";
  selectedTerminal = undefined;
  selectedTerminalHerdr = undefined;
  notifications.setDeviceSettingsAvailable(false);
  notificationsNode!.replaceChildren();
  accessMode = "signed-out";
  window.location.hash = "";
  render();
}

function enterInvitationFromHash(): boolean {
  const pathToken = invitationPathToken(window.location.pathname);
  if (pathToken !== undefined) {
    trustRoute = true;
    trustToken = pathToken;
    history.replaceState(null, "", "/" + window.location.search);
    return true;
  }
  if (!hasInvitationFragment(window.location.hash)) return false;
  cancelAccessProbe();
  trustRoute = true;
  trustToken = invitationToken(window.location.hash);
  accessMode = "trust";
  history.replaceState(null, "", window.location.pathname + window.location.search);
  homeConnections.clear();
  window.clearTimeout(homeTimer);
  homeTimer = undefined;
  homeAuthorityReady = false;
  render();
  return true;
}

function currentFocusedPane(): string | undefined {
  return document.activeElement instanceof HTMLElement ? document.activeElement.dataset.paneId : undefined;
}

function currentFocusedWorkspace(): string | undefined {
  return document.activeElement instanceof HTMLElement ? document.activeElement.dataset.workspaceKey : undefined;
}

function showStatusTerminals(view: TemporaryView): void {
  allTerminalsScroll = window.scrollY;
  allTerminalsFocusPane = currentFocusedPane() ?? lastFocusedHomePane;
  allTerminalsFocusWorkspace = currentFocusedWorkspace() ?? lastFocusedHomeWorkspace;
  const first = allTerminals(shownState().home).find(({ terminal }) => inView(terminal, view));
  homeMode = view;
  homeScroll = 0;
  // Pinned lists each agent as its own row.
  const firstRow = first && view === "pinned" ? { pane: first.terminal.pane_id } : first ? homeRowFor(first, shownHerdr ?? "tui") : undefined;
  homeFocusPane = firstRow && "pane" in firstRow ? firstRow.pane : undefined;
  homeFocusWorkspace = firstRow && "workspace" in firstRow ? firstRow.workspace : undefined;
  restoreHomePlace = true;
  renderHome();
}

function showAllTerminals(): void {
  restoreAllTerminalsPlace({
    focusPane: allTerminalsFocusPane,
    focusWorkspace: allTerminalsFocusWorkspace,
    scroll: allTerminalsScroll,
  });
  renderHome();
}

function restoreAllTerminalsPlace(place: HomePlace): void {
  homeMode = "all";
  homeScroll = place.scroll;
  homeFocusPane = place.focusPane;
  homeFocusWorkspace = place.focusWorkspace;
  restoreHomePlace = true;
}

// openPane is a Home row tap. A pane running an agent opens its chat; a plain
// terminal still opens the terminal page.
function openPane(entry: TerminalEntry): void {
  if (entry.terminal.agent !== undefined) openChat(entry);
  else openTerminal(entry);
}

function openChat(entry: TerminalEntry): void {
  window.location.hash = chatHash(shownHerdr ?? "tui", entry.terminal.pane_id, entry.terminal.terminal_id);
}

function openTerminal(entry: TerminalEntry): void {
  if (shownHerdr === undefined || !liveActionsAvailable()) return;
  homeScroll = window.scrollY;
  homeFocusPane = entry.terminal.pane_id;
  homeFocusWorkspace = undefined;
  homeAnchorTop = homeView.row(entry.terminal.pane_id)?.getBoundingClientRect().top;
  homeHadListFocus = currentFocusedPane() === entry.terminal.pane_id;
  selectedTerminal = entry;
  selectedTerminalHerdr = shownHerdr;
  window.location.hash = terminalHash(shownHerdr, entry.terminal.pane_id);
}

function openCreatedTerminal(target: TerminalActionTarget, herdr: Herdr): void {
  homeScroll = window.scrollY;
  homeFocusPane = target.pane_id;
  homeFocusWorkspace = undefined;
  homeAnchorTop = homeView.row(target.pane_id)?.getBoundingClientRect().top;
  homeHadListFocus = false;
  selectedTerminal = undefined;
  window.location.hash = terminalHash(herdr, target.pane_id, target.terminal_id);
}

function renderTerminal(route: TerminalRoute): void {
  document.body.classList.add("terminal-active");
  window.scrollTo(0, 0);
  if (route.herdr === "unknown") {
    renderTerminalUnavailable();
    return;
  }
  const herdr = route.herdr;
  // Shepherdr says in every Home message whether it can open this Herdr's
  // terminals; until the first one arrives, the page waits as usual.
  if (publishedStateSignature !== "" && !sides[herdr].can_open_terminals) {
    renderTerminalUnavailable(false);
    return;
  }
  const { paneID, terminalID: expectedTerminalID } = route;
  const current = findTerminal(sides[herdr].home, paneID);
  const selected = selectedTerminal?.terminal.pane_id === paneID && selectedTerminalHerdr === herdr ? selectedTerminal : undefined;
  const outcome = terminalRouteOutcome({
    currentStateAvailable: liveActionsAvailable(herdr),
    currentTerminalID: current?.terminal.terminal_id,
    expectedTerminalID,
    selectedTerminalID: selected?.terminal.terminal_id,
  });
  if (outcome === "unavailable") {
    renderTerminalUnavailable();
    return;
  }
  if (outcome === "waiting") {
    renderTerminalWaiting();
    return;
  }
  const entry = outcome === "current" ? current : selected;
  if (!entry) {
    renderTerminalWaiting();
    return;
  }
  selectedTerminal = entry;
  selectedTerminalHerdr = herdr;
  if (terminalPage?.herdr === herdr && terminalPage.paneID === paneID && terminalPage.terminalID === entry.terminal.terminal_id) {
    terminalPage.updateTarget(entry.terminal.title, entry.terminal.agent?.status);
    return;
  }
  terminalPage?.destroy();
  const exact: SharedTerminal = { herdr, paneID, terminalID: entry.terminal.terminal_id };
  const asking = askingTerminal !== undefined && askingTerminal.herdr === herdr && askingTerminal.paneID === paneID &&
    askingTerminal.terminalID === exact.terminalID;
  askingTerminal = undefined;
  const draft = drafts.get(draftKey(exact));
  drafts.delete(draftKey(exact));
  chatPage?.destroy();
  chatPage = undefined;
  terminalPage = new TerminalPage(app, {
    agentStatus: entry.terminal.agent?.status,
    herdr,
    paneID,
    terminalID: entry.terminal.terminal_id,
    title: entry.terminal.title,
    workspaceID: entry.workspace.id,
  }, {
    onHome: leaveTerminal,
    onChat: () => { window.location.hash = chatHash(herdr, paneID, entry.terminal.terminal_id); },
    onNotifications: () => notifications.openSettings(),
    onShared: () => openSharedFiles(exact),
    ...(sharedFiles ? { shared: sharedFiles } : {}),
    ...(draft ? { draft } : {}),
    ...(asking ? { message: askForFileMessage } : {}),
  });
  syncSharedView();
}

function renderTerminalWaiting(): void {
  terminalPage?.destroy();
  terminalPage = undefined;
  app.className = "terminal-state-screen";
  const panel = element("section", "state-panel terminal-unavailable");
  panel.append(
    element("strong", undefined, "Connecting"),
    element("p", undefined, "Waiting for this terminal."),
    settingsAction(document, () => notifications.openSettings(), "terminal-notifications"),
    button("Home", leaveTerminal),
  );
  app.replaceChildren(panel);
}

function renderTerminalUnavailable(gone = true): void {
  terminalPage?.destroy();
  terminalPage = undefined;
  app.className = "terminal-state-screen";
  const panel = element("section", "state-panel terminal-unavailable");
  panel.append(
    element("strong", undefined, "Terminal unavailable"),
    ...(gone ? [element("p", undefined, "This terminal is no longer here.")] : []),
    settingsAction(document, () => notifications.openSettings(), "terminal-notifications"),
    button("Home", leaveTerminal),
  );
  app.replaceChildren(panel);
}

function leaveTerminal(): void {
  terminalPage?.destroy();
  terminalPage = undefined;
  selectedTerminal = undefined;
  selectedTerminalHerdr = undefined;
  restoreHomePlace = true;
  window.location.hash = "";
}

window.addEventListener("hashchange", () => {
  if (!enterInvitationFromHash()) render();
});
const resumeHome = () => {
  const replacement = homeResumeTracker.resumeReplacement();
  const onRoute = routePageActive();
  resumeHomeConnection(
    true,
    homeInterfaceActive(),
    () => { if (onRoute) render(); else renderHome(); },
    () => connectHome(replacement),
  );
  // A resumed tab keeps its own timer: the one it had may have fired while the
  // page was frozen, and a stalled probe would leave nothing scheduled.
  if (homeReachability() !== "current") scheduleHomeCheck();
};
window.addEventListener("offline", () => homeResumeTracker.markNonForeground());
window.addEventListener("online", () => {
  homeReconnectDelay = HOME_RETRY_DELAY_MS;
  if (homeReconnectTimer !== undefined) window.clearTimeout(homeReconnectTimer);
  homeReconnectTimer = undefined;
  resumeHome();
});
window.addEventListener("pagehide", () => homeResumeTracker.markNonForeground());
window.addEventListener("pageshow", resumeHome);
closeTerminalWhileCached(window, () => {
  terminalPage?.destroy();
  terminalPage = undefined;
}, () => {
  if (terminalPaneFromHash()) render();
});
document.addEventListener("visibilitychange", () => {
  syncSharedView();
  if (document.visibilityState === "visible") {
    if (accessProbePending) cancelAccessProbe();
    scheduleFleetRefresh(500);
  }
  if (document.visibilityState !== "visible") {
    homeResumeTracker.markNonForeground();
    return;
  }
  resumeHome();
});

// Installable PWA: the worker makes the app installable, and the browser's
// install prompt is offered as a button instead of being left in the menu.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/service-worker.js", { scope: "/" }).catch(() => undefined);
}

let installPrompt: { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> } | undefined;
const installButton = element("button", "install-app", "Install app");
installButton.type = "button";
installButton.hidden = true;
installButton.addEventListener("click", () => {
  const prompt = installPrompt;
  installPrompt = undefined;
  installButton.hidden = true;
  void prompt?.prompt();
});
document.body.append(installButton);
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event as unknown as { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
  installButton.hidden = false;
});
window.addEventListener("appinstalled", () => {
  installPrompt = undefined;
  installButton.hidden = true;
});

render();
if (!trustRoute) probeAccess();

// A deploy replaces files, not the JavaScript an open tab already runs. Watch
// the build stamp and reload when the server moves on, unless a person is
// mid-sentence in a field.
function unsentFieldInput(): boolean {
  const field = document.activeElement;
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
    return field.value.trim() !== "";
  }
  return false;
}

function showBuildNotice(): void {
  const existing = document.querySelector<HTMLElement>(".build-notice");
  if (existing) return;
  const notice = element("div", "build-notice");
  notice.append(element("span", undefined, "New version ready."));
  const reload = button("Reload", () => window.location.reload());
  notice.append(reload);
  document.body.append(notice);
}

const buildWatch = new BuildWatch({
  load: fetchBuildId,
  hasUnsentInput: unsentFieldInput,
  onReload: () => window.location.reload(),
  onWait: showBuildNotice,
});
void buildWatch.start();

// A build label a person can compare with /api/build. Without it, "am I on the
// new deploy" has no answer on a phone.
const buildLabel = element("span", "app-build");
buildLabel.hidden = true;
document.body.append(buildLabel);
void fetchBuildId().then((id) => {
  if (!id) return;
  buildLabel.textContent = `build ${id}`;
  buildLabel.hidden = false;
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void buildWatch.start();
});
