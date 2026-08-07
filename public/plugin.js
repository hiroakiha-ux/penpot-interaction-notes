penpot.ui.open("Interaction Notes", "", { width: 360, height: 560 });

function getSelectedShape() {
  const selection = penpot.selection;
  return selection && selection.length > 0 ? selection[0] : null;
}

function sendSelectionState() {
  const shape = getSelectedShape();

  penpot.ui.sendMessage({
    type: "selection",
    shapeName: shape ? shape.name : null,
    interactionsCount: shape && shape.interactions ? shape.interactions.length : 0,
  });
}

// Branch-condition comments, keyed per interaction and persisted via the
// Plugin API's per-shape shared key/value store (setSharedPluginData /
// getSharedPluginData). Interactions have no stable id, so the key is
// synthesized from trigger + action type + destination id, which survives
// interaction reordering in the native Prototype sidebar (unlike array
// index).
//
// IMPORTANT: plain setPluginData/getPluginData are private to the plugin
// that wrote them (namespaced internally by plugin id) - data written that
// way by this plugin is invisible to other plugin contexts, including the
// Penpot MCP integration's execute_code sandbox, which is a separate
// plugin. setSharedPluginData/getSharedPluginData take an explicit
// namespace and are readable by any plugin that knows it, which is what
// makes the notes actually reachable from MCP-driven AI codegen.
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
});
