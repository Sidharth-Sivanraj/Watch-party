window.__streamWatchBoot = { loaded: true };

const STORAGE_KEY = "stream-watch-party-state-v1";
const DEFAULT_PORT = 4173;
const CROP_ZOOM_MIN = 1;
const CROP_ZOOM_MAX = 6;
const CROP_PAN_INPUT_LIMIT = 100;

const dom = {
  body: document.body,
  form: document.querySelector("#stream-form"),
  urlInput: document.querySelector("#stream-url"),
  titleInput: document.querySelector("#stream-title"),
  roleInput: document.querySelector("#stream-role"),
  clearAll: document.querySelector("#clear-all"),
  statusText: document.querySelector("#status-text"),
  debugLog: document.querySelector("#debug-log"),
  mainStage: document.querySelector("#main-stage"),
  reactionRail: document.querySelector("#reaction-rail"),
  mainEmpty: document.querySelector("#main-empty"),
  reactionEmpty: document.querySelector("#reaction-empty"),
  mainCount: document.querySelector("#main-count"),
  reactionCount: document.querySelector("#reaction-count"),
  themeButtons: [...document.querySelectorAll("[data-theme-choice]")],
  template: document.querySelector("#stream-card-template"),
};

const cardRefs = new Map();
const playerControllers = new Map();
const pendingPlayers = new Set();
const debugEntries = [];
let lastAddedStreamId = null;

const state = loadState();
normalizeRoles();
dom.form.addEventListener("submit", handleSubmit);
dom.clearAll.addEventListener("click", clearAllStreams);
render();
hydrateFromQuery();

for (const button of dom.themeButtons) {
  button.addEventListener("click", () => {
    state.theme = button.dataset.themeChoice === "light" ? "light" : "dark";
    persistState();
    render();
  });
}

function handleSubmit(event) {
  event.preventDefault();
  debug(`submit:start value="${dom.urlInput.value.trim()}"`);

  const rawUrl = dom.urlInput.value.trim();
  const customTitle = dom.titleInput.value.trim();
  const requestedRole = dom.roleInput.value;
  const parsed = parseStreamUrl(rawUrl);

  if (!parsed.ok) {
    debug(`submit:parse-failed message="${parsed.message}"`);
    setStatus(parsed.message, "warning");
    dom.urlInput.focus();
    return;
  }

  debug(`submit:parsed provider=${parsed.meta.provider} role=${requestedRole}`);

  const resolvedRole = resolveRole(requestedRole);
  const stream = createStream({
    url: parsed.normalizedUrl,
    meta: parsed.meta,
    title: customTitle || parsed.meta.defaultTitle,
    role: resolvedRole,
  });

  if (resolvedRole === "main") {
    for (const existing of state.streams) {
      if (existing.role === "main") {
        existing.role = "reaction";
      }
    }
  }

  state.streams.push(stream);
  debug(`submit:stream-added id=${stream.id} role=${stream.role} count=${state.streams.length}`);
  lastAddedStreamId = stream.id;
  normalizeRoles();
  persistState();
  render();

  dom.form.reset();
  dom.roleInput.value = "auto";

  const infoSuffix =
    stream.meta.capabilities.audio === false
      ? " Audio controls are limited for this source."
      : "";
  setStatus(`Added ${stream.title}.${infoSuffix}`);
}

function addStreamFromInput(rawUrl, customTitle = "", requestedRole = "auto") {
  dom.urlInput.value = rawUrl;
  dom.titleInput.value = customTitle;
  dom.roleInput.value = requestedRole;
  dom.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function hydrateFromQuery() {
  const params = new URLSearchParams(location.search);
  const add = params.get("add");
  if (!add) {
    return;
  }

  const role = params.get("role") || "auto";
  const title = params.get("title") || "";
  debug(`query:add-detected role=${role}`);
  addStreamFromInput(add, title, role);
}

function maybeRevealStream(streamId, element) {
  if (lastAddedStreamId !== streamId) {
    return;
  }

  lastAddedStreamId = null;
  requestAnimationFrame(() => {
    element.scrollIntoView({
      behavior: "smooth",
      block: "start",
      inline: "nearest",
    });
  });
}

function clearAllStreams() {
  for (const id of [...playerControllers.keys()]) {
    destroyPlayer(id);
  }

  state.streams = [];
  persistState();
  render();
  setStatus("Cleared the room.");
}

function render() {
  debug(`render:start total=${state.streams.length}`);
  dom.body.dataset.theme = state.theme;

  for (const button of dom.themeButtons) {
    button.classList.toggle("is-active", button.dataset.themeChoice === state.theme);
  }

  const activeIds = new Set(state.streams.map((stream) => stream.id));
  for (const [id, refs] of cardRefs.entries()) {
    if (!activeIds.has(id)) {
      destroyPlayer(id);
      refs.root.remove();
      cardRefs.delete(id);
    }
  }

  const mainStream = state.streams.find((stream) => stream.role === "main") || null;
  const reactions = state.streams.filter((stream) => stream.role !== "main");
  debug(`render:roles main=${mainStream ? mainStream.id : "none"} reactions=${reactions.length}`);

  dom.mainCount.textContent = mainStream ? "1" : "0";
  dom.reactionCount.textContent = String(reactions.length);

  dom.mainEmpty.classList.toggle("hidden", Boolean(mainStream));
  dom.reactionEmpty.classList.toggle("hidden", reactions.length > 0);

  dom.mainStage.replaceChildren();
  if (mainStream) {
    const refs = ensureCard(mainStream);
    refs.root.classList.add("is-main");
    dom.mainStage.append(refs.root);
    debug(`render:main-appended id=${mainStream.id}`);
    ensurePlayer(mainStream, refs);
    maybeRevealStream(mainStream.id, refs.root);
  }

  dom.reactionRail.replaceChildren();
  for (const reaction of reactions) {
    const refs = ensureCard(reaction);
    refs.root.classList.remove("is-main");
    dom.reactionRail.append(refs.root);
    debug(`render:reaction-appended id=${reaction.id}`);
    ensurePlayer(reaction, refs);
    maybeRevealStream(reaction.id, refs.root);
  }
}

function ensureCard(stream) {
  let refs = cardRefs.get(stream.id);
  if (!refs) {
    debug(`card:create id=${stream.id}`);
    refs = createCard(stream);
    cardRefs.set(stream.id, refs);
  }

  updateCard(refs, stream);
  return refs;
}

function createCard(stream) {
  const root = dom.template.content.firstElementChild.cloneNode(true);
  const refs = {
    root,
    provider: root.querySelector(".stream-card__provider"),
    title: root.querySelector(".stream-card__title"),
    mount: root.querySelector(".stream-card__mount"),
    selectionLayer: root.querySelector(".stream-card__selection-layer"),
    selectionBox: root.querySelector(".stream-card__selection-box"),
    volume: root.querySelector(".stream-card__volume"),
    volumeValue: root.querySelector(".stream-card__volume-value"),
    zoom: root.querySelector(".stream-card__zoom"),
    zoomValue: root.querySelector(".stream-card__zoom-value"),
    panX: root.querySelector(".stream-card__panx"),
    panXValue: root.querySelector(".stream-card__panx-value"),
    panY: root.querySelector(".stream-card__pany"),
    panYValue: root.querySelector(".stream-card__pany-value"),
    note: root.querySelector(".stream-card__note"),
    muteButton: root.querySelector('[data-action="toggle-mute"]'),
    drawButton: root.querySelector('[data-action="draw-crop"]'),
    selection: {
      active: false,
      dragging: false,
      pointerId: null,
      startX: 0,
      startY: 0,
      endX: 0,
      endY: 0,
    },
  };

  root.querySelector('[data-action="set-main"]').addEventListener("click", () => {
    setMainStream(stream.id);
  });

  refs.muteButton.addEventListener("click", () => {
    const current = getStreamById(stream.id);
    if (!current || current.meta.capabilities.audio === false) {
      return;
    }

    const nextMuted = !current.muted;
    current.muted = nextMuted;
    if (!nextMuted && current.volume === 0) {
      current.volume = 70;
    }
    persistState();
    updateCard(refs, current);
    applyAudio(stream.id);
  });

  root.querySelector('[data-action="toggle-crop"]').addEventListener("click", () => {
    const current = getStreamById(stream.id);
    if (!current) {
      return;
    }

    current.cropOpen = !current.cropOpen;
    if (!current.cropOpen) {
      setSelectionMode(refs, false);
    }
    persistState();
    updateCard(refs, current);
  });

  refs.drawButton.addEventListener("click", () => {
    const current = getStreamById(stream.id);
    if (!current) {
      return;
    }

    current.cropOpen = true;
    persistState();
    setSelectionMode(refs, !refs.selection.active);
    updateCard(refs, current);
  });

  root.querySelector('[data-action="reset-crop"]').addEventListener("click", () => {
    const current = getStreamById(stream.id);
    if (!current) {
      return;
    }

    current.zoom = 1;
    current.panX = 0;
    current.panY = 0;
    persistState();
    updateCard(refs, current);
  });

  for (const presetButton of root.querySelectorAll("[data-action^='preset-']")) {
    presetButton.addEventListener("click", () => {
      const current = getStreamById(stream.id);
      if (!current) {
        return;
      }

      applyCropPreset(current, presetButton.dataset.action.replace("preset-", ""));
      persistState();
      updateCard(refs, current);
    });
  }

  root.querySelector('[data-action="remove"]').addEventListener("click", () => {
    removeStream(stream.id);
  });

  refs.volume.addEventListener("input", (event) => {
    const current = getStreamById(stream.id);
    if (!current || current.meta.capabilities.audio === false) {
      return;
    }

    current.volume = Number(event.target.value);
    if (current.volume > 0 && current.muted) {
      current.muted = false;
    }
    if (current.volume === 0) {
      current.muted = true;
    }

    persistState();
    updateCard(refs, current);
    applyAudio(stream.id);
  });

  refs.zoom.addEventListener("input", (event) => {
    updateCropValue(stream.id, "zoom", Number(event.target.value) / 100, refs);
  });

  refs.panX.addEventListener("input", (event) => {
    updateCropValue(stream.id, "panX", Number(event.target.value), refs);
  });

  refs.panY.addEventListener("input", (event) => {
    updateCropValue(stream.id, "panY", Number(event.target.value), refs);
  });

  refs.selectionLayer.addEventListener("pointerdown", (event) => {
    if (!refs.selection.active) {
      return;
    }

    event.preventDefault();
    const point = getSelectionPoint(event, refs.selectionLayer);
    refs.selection.dragging = true;
    refs.selection.pointerId = event.pointerId;
    refs.selection.startX = point.x;
    refs.selection.startY = point.y;
    refs.selection.endX = point.x;
    refs.selection.endY = point.y;
    refs.selectionLayer.setPointerCapture?.(event.pointerId);
    syncSelectionUi(refs);
    drawSelectionBox(refs);
  });

  refs.selectionLayer.addEventListener("pointermove", (event) => {
    if (!refs.selection.dragging || refs.selection.pointerId !== event.pointerId) {
      return;
    }

    const point = getSelectionPoint(event, refs.selectionLayer);
    refs.selection.endX = point.x;
    refs.selection.endY = point.y;
    drawSelectionBox(refs);
  });

  const finishSelection = (event) => {
    if (!refs.selection.dragging || refs.selection.pointerId !== event.pointerId) {
      return;
    }

    refs.selection.dragging = false;
    refs.selection.pointerId = null;
    refs.selectionLayer.releasePointerCapture?.(event.pointerId);
    syncSelectionUi(refs);

    const selectionRect = getNormalizedSelectionRect(refs);
    if (!selectionRect || selectionRect.width < 0.05 || selectionRect.height < 0.05) {
      clearSelectionBox(refs);
      setSelectionMode(refs, false);
      return;
    }

    applySelectionCrop(stream.id, selectionRect, refs);
    clearSelectionBox(refs);
    setSelectionMode(refs, false);
  };

  refs.selectionLayer.addEventListener("pointerup", finishSelection);
  refs.selectionLayer.addEventListener("pointercancel", finishSelection);

  return refs;
}

function updateCard(refs, stream) {
  const cropOffsets = getCropOffsets(stream);

  refs.provider.textContent = stream.meta.badge;
  refs.title.textContent = stream.title;
  refs.note.textContent = buildNote(stream);
  refs.volume.value = String(stream.volume);
  refs.zoom.value = String(Math.round(stream.zoom * 100));
  refs.panX.value = String(stream.panX);
  refs.panY.value = String(stream.panY);
  refs.volumeValue.textContent = `${stream.volume}%`;
  refs.zoomValue.textContent = `${stream.zoom.toFixed(2)}x`;
  refs.panXValue.textContent = `${stream.panX}%`;
  refs.panYValue.textContent = `${stream.panY}%`;
  refs.muteButton.textContent = stream.muted ? "Unmute" : "Mute";
  refs.drawButton.textContent = refs.selection.active ? "Cancel box" : "Draw box";

  refs.root.classList.toggle("is-main", stream.role === "main");
  refs.root.classList.toggle("is-muted", stream.muted);
  refs.root.classList.toggle("is-crop-open", Boolean(stream.cropOpen));
  refs.root.classList.toggle("is-audio-locked", stream.meta.capabilities.audio === false);
  refs.root.classList.toggle("is-selecting", refs.selection.active);
  refs.root.classList.toggle("is-dragging-selection", refs.selection.dragging);

  if (!stream.cropOpen && refs.selection.active) {
    setSelectionMode(refs, false);
  }

  refs.mount.style.setProperty("--zoom", String(stream.zoom));
  refs.mount.style.setProperty("--pan-x", `${cropOffsets.x}%`);
  refs.mount.style.setProperty("--pan-y", `${cropOffsets.y}%`);

  if (refs.mount.childElementCount === 0) {
    refs.mount.replaceChildren(createLoadingPanel(stream));
  }
}

function ensurePlayer(stream, refs) {
  if (playerControllers.has(stream.id) || pendingPlayers.has(stream.id)) {
    debug(`player:skip-existing id=${stream.id}`);
    applyAudio(stream.id);
    return;
  }

  pendingPlayers.add(stream.id);
  debug(`player:create id=${stream.id} provider=${stream.meta.provider}`);

  createPlayerController(stream, refs.mount)
    .then((controller) => {
      if (!cardRefs.has(stream.id)) {
        controller.destroy?.();
        return;
      }

      if (controller.error) {
        controller.destroy?.();
        throw controller.error;
      }

      playerControllers.set(stream.id, controller);
      debug(`player:ready id=${stream.id} kind=${controller.kind}`);
      applyAudio(stream.id);
    })
    .catch((error) => {
      debug(`player:error id=${stream.id} message="${error.message}"`);
      refs.mount.replaceChildren(createErrorPanel(error.message));
      refs.note.textContent = error.message;
      setStatus(error.message, "warning");
    })
    .finally(() => {
      pendingPlayers.delete(stream.id);
    });
}

async function createPlayerController(stream, mount) {
  mount.replaceChildren();

  if (stream.meta.provider === "youtube") {
    return createYouTubeController(stream, mount);
  }

  if (stream.meta.provider === "twitch") {
    return createTwitchController(stream, mount);
  }

  if (stream.meta.provider === "html5") {
    return createHtml5Controller(stream, mount);
  }

  return createIframeController(stream, mount);
}

async function createYouTubeController(stream, mount) {
  debug(`youtube:api-load:start id=${stream.id}`);
  const yt = await loadYouTubeApi();
  debug(`youtube:api-load:done id=${stream.id}`);
  const playerHost = document.createElement("div");
  playerHost.id = `yt-${stream.id}`;
  playerHost.style.width = "100%";
  playerHost.style.height = "100%";
  mount.append(playerHost);

  return new Promise((resolve) => {
    let ready = false;
    const timeout = setTimeout(() => {
      if (!ready) {
        debug(`youtube:timeout id=${stream.id}`);
        resolve({
          kind: "youtube-timeout",
          setMuted() {},
          setVolume() {},
          destroy() {},
          error: new Error("YouTube player did not finish loading. Try refreshing once or check whether the browser blocked the embed."),
        });
      }
    }, 8000);

    const player = new yt.Player(playerHost.id, {
      videoId: stream.meta.videoId,
      playerVars: {
        autoplay: 1,
        controls: 1,
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        origin: location.origin,
      },
      events: {
        onReady: () => {
          ready = true;
          clearTimeout(timeout);
          debug(`youtube:onReady id=${stream.id}`);
          resolve({
            kind: "youtube",
            setMuted(value) {
              if (!ready) {
                return;
              }
              if (value) {
                player.mute();
              } else {
                player.unMute();
              }
            },
            setVolume(value) {
              if (!ready) {
                return;
              }
              player.setVolume(value);
            },
            destroy() {
              clearTimeout(timeout);
              player.destroy();
            },
          });
        },
        onError: () => {
          clearTimeout(timeout);
          debug(`youtube:onError id=${stream.id}`);
          resolve({
            kind: "youtube-error",
            setMuted() {},
            setVolume() {},
            destroy() {},
            error: new Error("YouTube rejected this embed or playback request."),
          });
        },
      },
    });
  });
}

async function createTwitchController(stream, mount) {
  debug(`twitch:api-load:start id=${stream.id}`);
  const twitch = await loadTwitchApi();
  debug(`twitch:api-load:done id=${stream.id}`);
  const host = document.createElement("div");
  host.id = `twitch-${stream.id}`;
  host.style.width = "100%";
  host.style.height = "100%";
  mount.append(host);

  const options = {
    width: "100%",
    height: "100%",
    parent: [...new Set([location.hostname, "localhost", "127.0.0.1"].filter(Boolean))],
    autoplay: true,
    muted: Boolean(stream.muted),
  };

  if (stream.meta.mode === "channel") {
    options.channel = stream.meta.channel;
  } else {
    options.video = stream.meta.videoId;
  }

  const player = new twitch.Player(host.id, options);
  const queuedState = {
    muted: Boolean(stream.muted),
    volume: Number(stream.volume),
  };
  let ready = false;
  const timeout = setTimeout(() => {
    if (!ready) {
      playerControllers.delete(stream.id);
      const refs = cardRefs.get(stream.id);
      if (refs) {
        refs.mount.replaceChildren(
          createErrorPanel("Twitch player did not finish loading. Make sure the app is open on http://127.0.0.1:4173 or http://localhost:4173."),
        );
      }
    }
  }, 8000);

  player.addEventListener?.(twitch.Player.READY, () => {
    ready = true;
    clearTimeout(timeout);
    debug(`twitch:onReady id=${stream.id}`);
    syncTwitchAudioState(player, queuedState);
  });

  return {
    kind: "twitch",
    setMuted(value) {
      queuedState.muted = value;
      if (ready) {
        syncTwitchAudioState(player, queuedState);
      }
    },
    setVolume(value) {
      queuedState.volume = value;
      if (ready) {
        syncTwitchAudioState(player, queuedState);
      }
    },
    destroy() {
      clearTimeout(timeout);
      if (ready) {
        player.pause();
        player.setMuted(true);
      }
      player.destroy?.();
    },
  };
}

function syncTwitchAudioState(player, queuedState) {
  const normalizedVolume = Math.max(0, Math.min(1, queuedState.volume / 100));
  const targetVolume = queuedState.muted ? normalizedVolume : Math.max(normalizedVolume, 0.05);

  player.setVolume(targetVolume);
  player.setMuted(queuedState.muted);

  if (!queuedState.muted) {
    player.play?.();
    player.setMuted(false);
    setTimeout(() => {
      player.setVolume(targetVolume);
      player.setMuted(false);
    }, 120);
  }
}

function createHtml5Controller(stream, mount) {
  const video = document.createElement("video");
  video.src = stream.url;
  video.controls = true;
  video.autoplay = true;
  video.playsInline = true;
  video.preload = "auto";
  mount.append(video);

  return Promise.resolve({
    kind: "html5",
    setMuted(value) {
      video.muted = value;
      if (!value) {
        void video.play().catch(() => {});
      }
    },
    setVolume(value) {
      video.volume = Math.max(0, Math.min(1, value / 100));
    },
    destroy() {
      video.pause();
      video.src = "";
      video.load();
    },
  });
}

function createIframeController(stream, mount) {
  if (!stream.meta.embedUrl) {
    const fallback = document.createElement("div");
    fallback.className = "stream-card__generic";
    fallback.innerHTML = `
      <div>
        <strong>Embed unavailable</strong>
        <p>This source does not expose a direct player. Try a YouTube, Twitch, or direct media URL.</p>
      </div>
    `;
    mount.append(fallback);

    return Promise.resolve({
      kind: "generic",
      setMuted() {},
      setVolume() {},
      destroy() {},
    });
  }

  const iframe = document.createElement("iframe");
  iframe.src = stream.meta.embedUrl;
  iframe.loading = "lazy";
  iframe.allow =
    "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen";
  iframe.allowFullscreen = true;
  mount.append(iframe);

  return Promise.resolve({
    kind: "iframe",
    setMuted() {},
    setVolume() {},
    destroy() {
      iframe.remove();
    },
  });
}

function createErrorPanel(message) {
  const panel = document.createElement("div");
  panel.className = "stream-card__generic";
  panel.innerHTML = `
    <div>
      <strong>Player failed to load</strong>
      <p>${escapeHtml(message)}</p>
    </div>
  `;
  return panel;
}

function createLoadingPanel(stream) {
  const panel = document.createElement("div");
  panel.className = "stream-card__generic";
  panel.innerHTML = `
    <div>
      <strong>Loading ${escapeHtml(stream.meta.badge)} player...</strong>
      <p>${escapeHtml(stream.title)}</p>
    </div>
  `;
  return panel;
}

function applyAudio(streamId) {
  const stream = getStreamById(streamId);
  const controller = playerControllers.get(streamId);

  if (!stream || !controller || stream.meta.capabilities.audio === false) {
    return;
  }

  controller.setVolume?.(stream.volume);
  controller.setMuted?.(stream.muted);
}

function updateCropValue(streamId, key, value, refs) {
  const current = getStreamById(streamId);
  if (!current) {
    return;
  }

  if (key === "zoom") {
    current[key] = clampNumber(value, CROP_ZOOM_MIN, CROP_ZOOM_MAX, CROP_ZOOM_MIN);
  } else {
    current[key] = clampNumber(value, -CROP_PAN_INPUT_LIMIT, CROP_PAN_INPUT_LIMIT, 0);
  }
  persistState();
  updateCard(refs, current);
}

function removeStream(streamId) {
  const stream = getStreamById(streamId);
  state.streams = state.streams.filter((item) => item.id !== streamId);
  normalizeRoles();
  persistState();
  destroyPlayer(streamId);
  render();
  if (stream) {
    setStatus(`Removed ${stream.title}.`);
  }
}

function setMainStream(streamId) {
  for (const stream of state.streams) {
    stream.role = stream.id === streamId ? "main" : "reaction";
  }

  normalizeRoles();
  persistState();
  render();
}

function destroyPlayer(streamId) {
  const controller = playerControllers.get(streamId);
  if (!controller) {
    return;
  }

  controller.destroy?.();
  playerControllers.delete(streamId);
}

function createStream({ url, meta, title, role }) {
  const isMain = role === "main";
  return {
    id: createId(),
    url,
    title,
    role,
    volume: isMain ? 100 : 70,
    muted: isMain ? false : true,
    zoom: CROP_ZOOM_MIN,
    panX: 0,
    panY: 0,
    cropOpen: false,
    meta,
  };
}

function createId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `stream-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function resolveRole(requestedRole) {
  if (requestedRole === "main") {
    return "main";
  }
  if (requestedRole === "reaction") {
    return "reaction";
  }
  return state.streams.some((stream) => stream.role === "main") ? "reaction" : "main";
}

function normalizeRoles() {
  let mainFound = false;

  for (const stream of state.streams) {
    stream.role = stream.role === "main" ? "main" : "reaction";
    if (stream.role === "main") {
      if (mainFound) {
        stream.role = "reaction";
      } else {
        mainFound = true;
      }
    }
  }

  if (!mainFound && state.streams.length > 0) {
    state.streams[0].role = "main";
  }
}

function buildNote(stream) {
  if (stream.meta.provider === "youtube") {
    return "YouTube audio and mute are controllable here. Use higher zoom plus the corner presets to lock onto reaction boxes.";
  }

  if (stream.meta.provider === "twitch") {
    return "Twitch audio and mute work through the official player API. Crop now supports deeper zoom and corner snapping for reaction framing.";
  }

  if (stream.meta.provider === "html5") {
    return "Direct media URL detected. Native playback controls are available inside the frame too.";
  }

  return "This source is embedded as a regular page, so volume and mute may stay controlled by the source itself while crop stays local.";
}

function setStatus(message, tone = "info") {
  dom.statusText.textContent = message;
  dom.statusText.classList.toggle("status-text--warning", tone === "warning");
  debug(`status:${tone} "${message}"`);
}

function getStreamById(streamId) {
  return state.streams.find((stream) => stream.id === streamId) || null;
}

function loadState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!parsed || typeof parsed !== "object") {
      return getDefaultState();
    }

    const theme = parsed.theme === "light" ? "light" : "dark";
    const streams = Array.isArray(parsed.streams) ? parsed.streams.map(sanitizeStream).filter(Boolean) : [];
    return { theme, streams };
  } catch {
    return getDefaultState();
  }
}

function getDefaultState() {
  return {
    theme: "dark",
    streams: [],
  };
}

function persistState() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      theme: state.theme,
      streams: state.streams,
    }),
  );
}

function sanitizeStream(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.url !== "string") {
    return null;
  }

  const parsed = parseStreamUrl(raw.url);
  if (!parsed.ok) {
    return null;
  }

  return {
    id: typeof raw.id === "string" ? raw.id : createId(),
    url: parsed.normalizedUrl,
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : parsed.meta.defaultTitle,
    role: raw.role === "main" ? "main" : "reaction",
    volume: clampNumber(raw.volume, 0, 100, 70),
    muted: Boolean(raw.muted),
    zoom: clampNumber(raw.zoom, CROP_ZOOM_MIN, CROP_ZOOM_MAX, CROP_ZOOM_MIN),
    panX: clampNumber(raw.panX, -CROP_PAN_INPUT_LIMIT, CROP_PAN_INPUT_LIMIT, 0),
    panY: clampNumber(raw.panY, -CROP_PAN_INPUT_LIMIT, CROP_PAN_INPUT_LIMIT, 0),
    cropOpen: Boolean(raw.cropOpen),
    meta: parsed.meta,
  };
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (Number.isNaN(num)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, num));
}

function getCropOffsets(stream) {
  const maxTravel = Math.max(0, (stream.zoom - 1) * 50);
  return {
    x: roundCropOffset((clampNumber(stream.panX, -CROP_PAN_INPUT_LIMIT, CROP_PAN_INPUT_LIMIT, 0) / CROP_PAN_INPUT_LIMIT) * maxTravel),
    y: roundCropOffset((clampNumber(stream.panY, -CROP_PAN_INPUT_LIMIT, CROP_PAN_INPUT_LIMIT, 0) / CROP_PAN_INPUT_LIMIT) * maxTravel),
  };
}

function roundCropOffset(value) {
  return Math.round(value * 100) / 100;
}

function getCropViewport(stream) {
  const cropOffsets = getCropOffsets(stream);
  const visibleWidth = 1 / stream.zoom;
  const visibleHeight = 1 / stream.zoom;
  const centerX = clampNumber(0.5 - cropOffsets.x / (100 * stream.zoom), visibleWidth / 2, 1 - visibleWidth / 2, 0.5);
  const centerY = clampNumber(0.5 - cropOffsets.y / (100 * stream.zoom), visibleHeight / 2, 1 - visibleHeight / 2, 0.5);

  return {
    visibleWidth,
    visibleHeight,
    left: centerX - visibleWidth / 2,
    top: centerY - visibleHeight / 2,
  };
}

function applySelectionCrop(streamId, selectionRect, refs) {
  const current = getStreamById(streamId);
  if (!current) {
    return;
  }

  const currentViewport = getCropViewport(current);
  const relativeZoom = 1 / Math.max(selectionRect.width, selectionRect.height);
  const newZoom = clampNumber(current.zoom * relativeZoom, CROP_ZOOM_MIN, CROP_ZOOM_MAX, current.zoom);
  const selectionCenterX = selectionRect.left + selectionRect.width / 2;
  const selectionCenterY = selectionRect.top + selectionRect.height / 2;
  const newCenterX = currentViewport.left + selectionCenterX * currentViewport.visibleWidth;
  const newCenterY = currentViewport.top + selectionCenterY * currentViewport.visibleHeight;
  const maxTravel = Math.max(0, (newZoom - 1) * 50);
  const actualOffsetX = (0.5 - newCenterX) * 100 * newZoom;
  const actualOffsetY = (0.5 - newCenterY) * 100 * newZoom;

  current.zoom = newZoom;
  current.panX = maxTravel === 0 ? 0 : clampNumber((actualOffsetX / maxTravel) * 100, -CROP_PAN_INPUT_LIMIT, CROP_PAN_INPUT_LIMIT, 0);
  current.panY = maxTravel === 0 ? 0 : clampNumber((actualOffsetY / maxTravel) * 100, -CROP_PAN_INPUT_LIMIT, CROP_PAN_INPUT_LIMIT, 0);
  current.cropOpen = true;

  persistState();
  updateCard(refs, current);
}

function setSelectionMode(refs, active) {
  refs.selection.active = active;
  refs.selection.dragging = false;
  refs.selection.pointerId = null;
  clearSelectionBox(refs);
  syncSelectionUi(refs);
}

function syncSelectionUi(refs) {
  refs.root.classList.toggle("is-selecting", refs.selection.active);
  refs.root.classList.toggle("is-dragging-selection", refs.selection.dragging);
  refs.drawButton.textContent = refs.selection.active ? "Cancel box" : "Draw box";
}

function clearSelectionBox(refs) {
  refs.selectionBox.style.left = "";
  refs.selectionBox.style.top = "";
  refs.selectionBox.style.width = "";
  refs.selectionBox.style.height = "";
}

function drawSelectionBox(refs) {
  const rect = getNormalizedSelectionRect(refs);
  if (!rect) {
    clearSelectionBox(refs);
    return;
  }

  refs.selectionBox.style.left = `${rect.left * 100}%`;
  refs.selectionBox.style.top = `${rect.top * 100}%`;
  refs.selectionBox.style.width = `${rect.width * 100}%`;
  refs.selectionBox.style.height = `${rect.height * 100}%`;
}

function getNormalizedSelectionRect(refs) {
  const left = Math.min(refs.selection.startX, refs.selection.endX);
  const top = Math.min(refs.selection.startY, refs.selection.endY);
  const right = Math.max(refs.selection.startX, refs.selection.endX);
  const bottom = Math.max(refs.selection.startY, refs.selection.endY);
  const width = right - left;
  const height = bottom - top;

  if (width <= 0 || height <= 0) {
    return null;
  }

  return { left, top, width, height };
}

function getSelectionPoint(event, element) {
  const rect = element.getBoundingClientRect();
  return {
    x: clampNumber((event.clientX - rect.left) / rect.width, 0, 1, 0.5),
    y: clampNumber((event.clientY - rect.top) / rect.height, 0, 1, 0.5),
  };
}

function applyCropPreset(stream, preset) {
  switch (preset) {
    case "top-left":
      stream.panX = -100;
      stream.panY = -100;
      break;
    case "top-right":
      stream.panX = 100;
      stream.panY = -100;
      break;
    case "bottom-left":
      stream.panX = -100;
      stream.panY = 100;
      break;
    case "bottom-right":
      stream.panX = 100;
      stream.panY = 100;
      break;
    default:
      stream.panX = 0;
      stream.panY = 0;
      break;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parseStreamUrl(rawUrl) {
  if (!rawUrl) {
    return { ok: false, message: "Paste a valid stream or video URL." };
  }

  const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  let url;
  try {
    url = new URL(normalizedUrl);
  } catch {
    return { ok: false, message: "That does not look like a valid URL yet." };
  }

  const host = url.hostname.replace(/^www\./i, "").toLowerCase();
  const pathParts = url.pathname.split("/").filter(Boolean);

  if (host === "youtu.be" || host.endsWith("youtube.com")) {
    const videoId =
      host === "youtu.be"
        ? pathParts[0]
        : url.searchParams.get("v") || pathParts[1] || pathParts[pathParts.length - 1];

    if (!videoId || !/^[A-Za-z0-9_-]{6,}$/.test(videoId)) {
      return { ok: false, message: "That YouTube link is missing a video ID." };
    }

    return {
      ok: true,
      normalizedUrl: url.toString(),
      meta: {
        provider: "youtube",
        badge: "YouTube",
        defaultTitle: "YouTube stream",
        videoId,
        capabilities: { audio: true },
      },
    };
  }

  if (host === "twitch.tv" || host.endsWith("twitch.tv")) {
    if (host === "clips.twitch.tv") {
      const clip = pathParts[0];
      if (!clip) {
        return { ok: false, message: "That Twitch clip link is incomplete." };
      }

      return {
        ok: true,
        normalizedUrl: url.toString(),
        meta: {
          provider: "iframe",
          badge: "Twitch Clip",
          defaultTitle: "Twitch clip",
          embedUrl: `https://clips.twitch.tv/embed?clip=${encodeURIComponent(clip)}&parent=${encodeURIComponent(location.hostname || "localhost")}`,
          capabilities: { audio: false },
        },
      };
    }

    if (pathParts[0] === "videos" && pathParts[1]) {
      return {
        ok: true,
        normalizedUrl: url.toString(),
        meta: {
          provider: "twitch",
          badge: "Twitch",
          defaultTitle: "Twitch VOD",
          mode: "video",
          videoId: `v${pathParts[1].replace(/^v/i, "")}`,
          capabilities: { audio: true },
        },
      };
    }

    if (pathParts[0]) {
      return {
        ok: true,
        normalizedUrl: url.toString(),
        meta: {
          provider: "twitch",
          badge: "Twitch",
          defaultTitle: `@${pathParts[0]}`,
          mode: "channel",
          channel: pathParts[0],
          capabilities: { audio: true },
        },
      };
    }
  }

  if (/\.(mp4|webm|ogg|mov|m4v)(?:$|\?)/i.test(url.pathname)) {
    return {
      ok: true,
      normalizedUrl: url.toString(),
      meta: {
        provider: "html5",
        badge: "Direct Media",
        defaultTitle: pathParts[pathParts.length - 1] || "Direct video",
        capabilities: { audio: true },
      },
    };
  }

  return {
    ok: true,
    normalizedUrl: url.toString(),
    meta: {
      provider: "iframe",
      badge: "Embed",
      defaultTitle: host,
      embedUrl: url.toString(),
      capabilities: { audio: false },
    },
  };
}

let youtubeApiPromise;
function loadYouTubeApi() {
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }

  if (youtubeApiPromise) {
    return youtubeApiPromise;
  }

  youtubeApiPromise = new Promise((resolve, reject) => {
    const existing = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      existing?.();
      resolve(window.YT);
    };

    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = () => reject(new Error("Could not load the YouTube player API."));
    document.head.append(script);
  });

  return youtubeApiPromise;
}

let twitchApiPromise;
function loadTwitchApi() {
  if (window.Twitch?.Player) {
    return Promise.resolve(window.Twitch);
  }

  if (twitchApiPromise) {
    return twitchApiPromise;
  }

  twitchApiPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://player.twitch.tv/js/embed/v1.js";
    script.onload = () => resolve(window.Twitch);
    script.onerror = () => reject(new Error("Could not load the Twitch player API."));
    document.head.append(script);
  });

  return twitchApiPromise;
}

if (location.protocol === "file:") {
  setStatus(
    `Open the app through http://localhost:${DEFAULT_PORT} so Twitch embeds receive a valid parent domain.`,
    "warning",
  );
}

function debug(message) {
  if (!dom.debugLog) {
    return;
  }
  const time = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  debugEntries.push(`[${time}] ${message}`);
  while (debugEntries.length > 18) {
    debugEntries.shift();
  }
  dom.debugLog.textContent = debugEntries.join("\n");
  dom.debugLog.classList.remove("hidden");
}
