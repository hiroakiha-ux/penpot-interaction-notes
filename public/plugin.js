penpot.ui.open("Multi Interaction Test", "", { width: 360, height: 640 });

function getSelectedShape() {
  const selection = penpot.selection;
  return selection && selection.length > 0 ? selection[0] : null;
}

function getBoards() {
  return penpot.currentPage.findShapes({ type: "board" });
}

function sendSelectionState() {
  const shape = getSelectedShape();
  const boards = getBoards();

  penpot.ui.sendMessage({
    type: "selection",
    shapeName: shape ? shape.name : null,
    interactionsCount: shape && shape.interactions ? shape.interactions.length : 0,
    boardsCount: boards.length,
  });
}

// Branch-condition comments, keyed per interaction and persisted via the
// Plugin API's per-shape shared key/value store (setSharedPluginData /
// getSharedPluginData). Interactions have no stable id (see
// summarizeInteraction below), so the key is synthesized from trigger +
// action type + destination id, which survives interaction reordering in
// the native Prototype sidebar (unlike array index).
//
// IMPORTANT: plain setPluginData/getPluginData are private to the plugin
// that wrote them (namespaced internally by plugin id) - data written that
// way by this plugin is invisible to other plugin contexts, including the
// Penpot MCP integration's execute_code sandbox, which is a separate
// plugin. setSharedPluginData/getSharedPluginData take an explicit
// namespace and are readable by any plugin that knows it, which is what
// makes the notes actually reachable from MCP-driven AI codegen (the whole
// point of this feature - see project memory: penpot-mcp-annotation-goal).
const NOTES_NAMESPACE = "multiconnector";
const NOTES_KEY = "branch-notes";

function getNotesMap(shape) {
  if (!shape || typeof shape.getSharedPluginData !== "function") {
    return {};
  }
  const raw = shape.getSharedPluginData(NOTES_NAMESPACE, NOTES_KEY);
  if (!raw) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    return {};
  }
}

function setNotesMap(shape, map) {
  shape.setSharedPluginData(NOTES_NAMESPACE, NOTES_KEY, JSON.stringify(map));
}

function baseInteractionKey(interaction) {
  const action = interaction.action || {};
  const parts = [interaction.trigger || "unknown", action.type || "unknown"];
  if (action.destination && action.destination.id) {
    parts.push(action.destination.id);
  } else if (action.url) {
    parts.push(`url:${action.url}`);
  } else if (action.overlay && action.overlay.id) {
    parts.push(`overlay:${action.overlay.id}`);
  } else {
    parts.push("noref");
  }
  return parts.join("::");
}

// Same base key can repeat (e.g. two click interactions to the same board);
// disambiguate by occurrence order, computed deterministically from the
// current interactions array each time.
function buildInteractionsView(shape) {
  const interactions = shape.interactions || [];
  const notes = getNotesMap(shape);
  const seen = {};

  return interactions.map((interaction, index) => {
    const base = baseInteractionKey(interaction);
    const occurrence = seen[base] || 0;
    seen[base] = occurrence + 1;
    const key = occurrence === 0 ? base : `${base}#${occurrence}`;

    const action = interaction.action || {};
    const destination = action.destination;

    return {
      index,
      key,
      trigger: interaction.trigger,
      actionType: action.type,
      destinationName: destination ? destination.name : null,
      destinationId: destination ? destination.id : null,
      comment: notes[key] || "",
    };
  });
}

function sendInteractionsList() {
  const shape = getSelectedShape();
  if (!shape) {
    penpot.ui.sendMessage({ type: "interactions", list: [] });
    return;
  }
  penpot.ui.sendMessage({ type: "interactions", list: buildInteractionsView(shape) });
}

penpot.on("selectionchange", () => {
  sendSelectionState();
  sendInteractionsList();
});

// Best-effort summary of an interaction object's shape. We don't know in
// advance which fields the Plugin API exposes (e.g. whether there is a
// stable id), so this dumps own-enumerable keys plus a set of candidate
// field names (in case some fields are defined as non-enumerable getters
// and wouldn't show up via Object.keys alone).
function shallowDump(obj, candidateKeys) {
  const result = {};
  const keys = new Set(Object.keys(obj));
  (candidateKeys || []).forEach((k) => keys.add(k));

  keys.forEach((key) => {
    let value;
    try {
      value = obj[key];
    } catch (err) {
      result[key] = `<error reading key: ${err.message}>`;
      return;
    }
    if (value === undefined) {
      return;
    }
    if (value === null || typeof value !== "object") {
      result[key] = value;
    } else {
      result[key] = {
        __type: value.constructor ? value.constructor.name : typeof value,
        __ownKeys: Object.keys(value),
      };
    }
  });
  return result;
}

function summarizeInteraction(interaction, index) {
  const summary = shallowDump(interaction, ["id", "uuid", "trigger", "eventType", "delay", "action"]);
  summary.index = index;

  if (interaction.action && typeof interaction.action === "object") {
    summary.action = shallowDump(interaction.action, [
      "id",
      "type",
      "destination",
      "url",
      "overlay",
      "overlayPosition",
      "preserveScrollPosition",
      "animation",
      "closeAnimation",
    ]);

    const destination = interaction.action.destination;
    if (destination && typeof destination === "object") {
      summary.action.destination = shallowDump(destination, ["id", "uuid", "name"]);
    }
  }

  return summary;
}

penpot.ui.onMessage((message) => {
  if (message && message.type === "ready") {
    // The UI iframe just attached its message listener; only now is it
    // safe to push initial state (sending earlier races the iframe load
    // and the message gets silently dropped).
    sendSelectionState();
    sendInteractionsList();
    return;
  }

  if (message && message.type === "save-note") {
    const shape = getSelectedShape();
    if (!shape) {
      return;
    }
    const notes = getNotesMap(shape);
    if (message.text && message.text.trim() !== "") {
      notes[message.key] = message.text;
    } else {
      delete notes[message.key];
    }
    setNotesMap(shape, notes);
    sendInteractionsList();
    return;
  }

  if (message && message.type === "export") {
    const shape = getSelectedShape();
    if (!shape) {
      penpot.ui.sendMessage({ type: "export", data: "No shape selected." });
      return;
    }
    const payload = {
      shapeId: shape.id,
      shapeName: shape.name,
      interactions: buildInteractionsView(shape),
    };
    penpot.ui.sendMessage({ type: "export", data: JSON.stringify(payload, null, 2) });
    return;
  }

  if (message && message.type === "test-plugin-data") {
    const shape = getSelectedShape();
    if (!shape) {
      penpot.ui.sendMessage({ type: "test-plugin-data", ok: false, message: "No shape selected." });
      return;
    }
    if (typeof shape.setSharedPluginData !== "function" || typeof shape.getSharedPluginData !== "function") {
      penpot.ui.sendMessage({
        type: "test-plugin-data",
        ok: false,
        message: "shape.setSharedPluginData/getSharedPluginData are not functions on this shape object.",
      });
      return;
    }

    const key = "multiconnector-test";
    const written = `hello-${Date.now()}`;

    try {
      shape.setSharedPluginData(NOTES_NAMESPACE, key, written);
    } catch (err) {
      penpot.ui.sendMessage({
        type: "test-plugin-data",
        ok: false,
        message: `setSharedPluginData threw: ${err && err.message ? err.message : String(err)}`,
      });
      return;
    }

    let readBack;
    try {
      readBack = shape.getSharedPluginData(NOTES_NAMESPACE, key);
    } catch (err) {
      penpot.ui.sendMessage({
        type: "test-plugin-data",
        ok: false,
        message: `getSharedPluginData threw: ${err && err.message ? err.message : String(err)}`,
      });
      return;
    }

    penpot.ui.sendMessage({
      type: "test-plugin-data",
      ok: true,
      written,
      readBack,
      roundTripped: readBack === written,
      message:
        readBack === written
          ? "Round-trip OK: setSharedPluginData -> getSharedPluginData returned the same value."
          : `Mismatch: wrote "${written}" but read back "${readBack}".`,
    });
    return;
  }

  if (message && message.type === "inspect") {
    const shape = getSelectedShape();
    if (!shape) {
      penpot.ui.sendMessage({ type: "inspect", data: "No shape selected." });
      return;
    }
    const list = shape.interactions || [];
    const summary = list.map((it, idx) => summarizeInteraction(it, idx));
    penpot.ui.sendMessage({ type: "inspect", data: JSON.stringify(summary, null, 2) });
    return;
  }

  if (!message || message.type !== "add-two") {
    return;
  }

  const shape = getSelectedShape();
  if (!shape) {
    penpot.ui.sendMessage({
      type: "result",
      ok: false,
      message: "No shape selected. Select a shape first.",
    });
    return;
  }

  const boards = getBoards();
  if (boards.length < 2) {
    penpot.ui.sendMessage({
      type: "result",
      ok: false,
      message: `Need at least 2 boards on this page as navigate-to targets (found ${boards.length}).`,
    });
    return;
  }

  const before = shape.interactions ? shape.interactions.length : 0;

  try {
    shape.addInteraction("click", { type: "navigate-to", destination: boards[0] });
    shape.addInteraction("click", { type: "navigate-to", destination: boards[1] });
  } catch (err) {
    penpot.ui.sendMessage({
      type: "result",
      ok: false,
      message: `addInteraction threw: ${err && err.message ? err.message : String(err)}`,
    });
    return;
  }

  const after = shape.interactions ? shape.interactions.length : 0;
  const supported = after >= before + 2;

  penpot.ui.sendMessage({
    type: "result",
    ok: true,
    before,
    after,
    supported,
    message: supported
      ? "SUPPORTED: both interactions were stacked on the shape."
      : "NOT stacked: the second addInteraction call appears to have overwritten the first.",
  });

  sendSelectionState();
  sendInteractionsList();
});
