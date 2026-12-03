import { categories } from "./catalog.js";
const slug = (value) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const sharedCatalogItemId = (category, label) => `${slug(category)}--${slug(label)}`;

const tabs = document.getElementById("tabs");
const items = document.getElementById("items");
const title = document.getElementById("categoryTitle");
const count = document.getElementById("count");
const foot = document.querySelector(".foot");
const memberControls = document.getElementById("member-controls");
const memberSelect = document.getElementById("member-select");
const historyList = document.getElementById("history-list");
const historyStatus = document.getElementById("history-status");
const adminStatus = document.getElementById("admin-status");
const collectiveGrid = document.getElementById("collective-grid");
const collectiveStatus = document.getElementById("collective-status");

let active = Object.keys(categories)[0];
let user = null;
let store = null;
let canWrite = false;
let role = null;
let members = [];
let ownerUid = null;
let ownerLoaded = false;
let choices = Object.create(null);
let history = [];
let historyState = "idle";
let message = "Entre para ler suas escolhas.";
let sessionGeneration = 0;
let ownerGeneration = 0;
let historyGeneration = 0;
let stopChoiceListener = null;
let choiceEventIds = Object.create(null);
let writePending = false;
let pendingSave = null;
let ownerListenerFailed = false;
let sharedMembers = [];
let sharedViewState = "idle";
let sharedViewError = "";
let sharedViewGeneration = 0;
let stopSharedView = null;
function panelTrace(stage, detail = {}) {
  try {
    const hook = globalThis.__natalPanelTrace;
    if (typeof hook !== "function") return;
    const safe = { component: "panel-ui", stage: String(stage).slice(0, 80) };
    for (const [key, value] of Object.entries(detail)) if (["string", "boolean", "number"].includes(typeof value)) safe[key] = typeof value === "string" ? value.slice(0, 80) : value;
    hook(safe);
  } catch { /* test diagnostics must not change UI behavior */ }
}

function setStatus(node, text, isError = false) {
  if (!node) return;
  node.textContent = text;
  node.dataset.kind = isError ? "error" : "info";
}

function isCurrentOwner(session, generation, uid) {
  return session === sessionGeneration && generation === ownerGeneration && uid === ownerUid;
}

function renderHistory() {
  if (!historyList) return;
  historyList.replaceChildren();
  if (!history.length) {
    const empty = document.createElement("li");
    empty.textContent = historyState === "loaded"
      ? "Ainda não há alterações registradas para esta pessoa."
      : "Histórico não confirmado nesta leitura.";
    historyList.append(empty);
    return;
  }
  for (const entry of history) {
    const row = document.createElement("li");
    const itemName = Object.entries(categories).flatMap(([category, labels]) => labels.map((label) => ({ category, label })))
      .find(({ category, label }) => sharedCatalogItemId(category, label) === entry.itemId);
    const when = entry.at?.toDate?.();
    const dateText = when instanceof Date && !Number.isNaN(when.getTime()) ? ` · ${when.toLocaleString()}` : "";
    const actor = members.find((member) => member.uid === entry.actorUid);
    const actorText = entry.actorUid === user?.uid ? "por você" : actor ? `por ${memberLabel(actor)} (nome autodeclarado, não verificado)` : "por cadastro não listado";
    row.textContent = `${itemName ? `${itemName.label} (${itemName.category})` : "Item"}: ${entry.selected ? "marcado" : "desmarcado"} ${actorText}${dateText}`;
    historyList.append(row);
  }
}

function fingerprint(uid) {
  // Opaque UI reference only (not an identity claim); never render UID/email.
  let hash = 2166136261;
  for (const char of uid) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16).padStart(8, "0").toUpperCase();
}
function memberReference(member) {
  const code = fingerprint(member.uid);
  const collisions = members.filter((candidate) => fingerprint(candidate.uid) === code).sort((a, b) => a.uid.localeCompare(b.uid));
  return collisions.length > 1 ? `${code}-${collisions.findIndex((candidate) => candidate.uid === member.uid) + 1}` : code;
}
function memberLabel(member) {
  if (member.uid === user?.uid) return "Minha conta";
  const declared = member.displayName?.trim() || "Sem nome informado";
  return `${declared} — cadastro ${memberReference(member)}`;
}
function renderMemberSelector() {
  if (!memberControls || !memberSelect) return;
  const adminReady = role === "admin" && members.length > 0;
  memberControls.hidden = !adminReady;
  if (!adminReady) return;
  memberSelect.replaceChildren();
  for (const member of members) {
    const option = document.createElement("option");
    option.value = member.uid;
    option.textContent = `${memberLabel(member)}${member.uid === user?.uid ? " (você)" : " (nome autodeclarado; não verificado)"}`;
    memberSelect.append(option);
  }
  memberSelect.value = ownerUid || user?.uid;
  memberSelect.disabled = !canWrite || !ownerLoaded;
}

function renderCollectiveView() {
  if (!collectiveGrid || !collectiveStatus) return;
  collectiveGrid.replaceChildren();
  if (sharedViewState !== "loaded") {
    collectiveStatus.textContent = sharedViewState === "error"
      ? `${sharedViewError || "Visão coletiva indisponível; o servidor não confirmou os dados."} Nenhum dado parcial é exibido.`
      : sharedViewState === "loading"
        ? "Carregando a visão coletiva do servidor; escolhas permanecem ocultas até confirmação completa."
        : "Visão coletiva indisponível até login e leitura autorizada. Nenhum participante ou item está marcado.";
    return;
  }
  const catalog = Object.entries(categories).flatMap(([category, labels]) => labels.map((label) => ({ category, label, itemId: sharedCatalogItemId(category, label) })));
  const marked = catalog.reduce((total, item) => total + sharedMembers.filter((member) => member.choices[item.itemId] === true).length, 0);
  collectiveStatus.textContent = `${sharedMembers.length} participante(s) ativo(s); ${marked} marcação(ões) confirmada(s) pelo servidor. Nomes são autodeclarados.`;
  for (const item of catalog) {
    const selected = sharedMembers.filter((member) => member.choices[item.itemId] === true);
    const row = document.createElement("div");
    row.className = "collective-row";
    row.dataset.selected = String(selected.length > 0);
    const heading = document.createElement("strong");
    heading.textContent = `${item.label} · ${item.category}`;
    const names = document.createElement("span");
    names.textContent = selected.length ? selected.map((member) => member.displayName || "Sem nome informado").join(", ") : "Ninguém marcou este item.";
    row.append(heading, names);
    collectiveGrid.append(row);
  }
}

function render() {
  renderCollectiveView();
  const savedScrollLeft = tabs.scrollLeft;
  tabs.replaceChildren();
  Object.keys(categories).forEach((name) => {
    const button = document.createElement("button");
    button.className = "tab";
    button.type = "button";
    button.role = "tab";
    button.textContent = name;
    button.setAttribute("aria-selected", String(name === active));
    button.onclick = () => {
      active = name;
      render();
    };
    tabs.append(button);
  });
  tabs.scrollLeft = savedScrollLeft;

  title.textContent = active;
  items.replaceChildren();
  const labels = categories[active] || [];
  count.textContent = `${labels.length} ${labels.length === 1 ? "item" : "itens"}`;
  if (!labels.length) {
    const box = document.createElement("div");
    box.className = "empty";
    const heading = document.createElement("strong");
    heading.textContent = "Lista vazia";
    const paragraph = document.createElement("p");
    paragraph.textContent = "Nenhum item está cadastrado nesta categoria.";
    box.append(heading, paragraph);
    items.append(box);
  } else {
    labels.forEach((label) => {
      const row = document.createElement("label");
      row.className = "item";
      const input = document.createElement("input");
      const itemId = sharedCatalogItemId(active, label);
      const renderedSession = sessionGeneration;
      const renderedOwnerGeneration = ownerGeneration;
      const renderedOwnerUid = ownerUid;
      input.type = "checkbox";
      input.checked = ownerLoaded && choices[itemId] === true;
      input.indeterminate = !ownerLoaded;
      input.disabled = !user || !store || !canWrite || !ownerUid || !ownerLoaded || writePending;
      const targetLabel = ownerUid === user?.uid ? "sua conta" : "a pessoa selecionada";
      input.setAttribute("aria-label", ownerLoaded
        ? `Marcar ${label} para ${targetLabel}`
        : `Estado de ${label} para ${targetLabel} não confirmado; leitura em andamento ou indisponível`);
      row.dataset.blocked = String(input.disabled);
      input.onchange = async () => {
        const wanted = input.checked;
        panelTrace("checkbox.change", { itemId, selected: wanted, disabled: input.disabled, ownerLoaded, canWrite, writePending });
        if (renderedOwnerUid !== user?.uid && role === "admin") {
          const target = members.find((member) => member.uid === renderedOwnerUid);
          const label = target ? memberLabel(target) : "cadastro selecionado";
          if (typeof globalThis.confirm !== "function" || !globalThis.confirm(`Confirme que esta alteração foi solicitada por mensagem particular ou ligação para ${label}. O histórico registrará você como autor.`)) {
            input.checked = choices[itemId] === true;
            return;
          }
        }
        if (!isCurrentOwner(renderedSession, renderedOwnerGeneration, renderedOwnerUid) || !ownerLoaded || !user || !store || !canWrite || writePending) {
          input.checked = choices[itemId] === true;
          input.disabled = true;
          return;
        }
        const saveStore = store;
        const saveUid = renderedOwnerUid;
        writePending = true;
        pendingSave = null;
        message = "Salvando; escolhas exibidas continuam sendo a última leitura confirmada do servidor.";
        render();
        try {
          if (typeof saveStore.save !== "function") throw new Error("Salvamento indisponível nesta configuração.");
          panelTrace("save.invoke", { itemId, selected: wanted });
          const result = await saveStore.save(saveUid, itemId, wanted);
          panelTrace("save.resolved", { itemId, selected: result?.selected, changed: result?.changed });
          if (!isCurrentOwner(renderedSession, renderedOwnerGeneration, renderedOwnerUid)) return;
          if (!result || typeof result.selected !== "boolean" || result.selected !== wanted || typeof result.changed !== "boolean" || (result.changed && (typeof result.eventId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(result.eventId)))) {
            throw new Error("Resposta de salvamento inválida; estado não confirmado.");
          }
          if (ownerListenerFailed) {
            writePending = false;
            pendingSave = null;
            message = "Transação concluída, mas a atualização ao vivo falhou; estado não confirmado e oculto.";
            render();
            return;
          }
          if (!result.changed) {
            writePending = false;
            message = "A transação confirmou que não houve gravação; o estado mostrado continua vindo da atualização ao vivo.";
            render();
            return;
          }
          pendingSave = { itemId, eventId: result.eventId, selected: wanted, verifying: false };
          if (choiceEventIds[itemId] === result.eventId) {
            writePending = false;
            pendingSave = null;
            message = "Transação confirmada pelo evento exato na atualização ao vivo do servidor.";
            render();
            await loadHistory(renderedSession, renderedOwnerGeneration, renderedOwnerUid, saveStore);
          } else {
            message = "Transação concluída; confirmação exata ausente, consultando essa escolha diretamente no servidor. Edição bloqueada.";
            render();
            await verifyPendingChoice(renderedSession, renderedOwnerGeneration, renderedOwnerUid, saveStore, pendingSave);
          }
        } catch (error) {
          if (!isCurrentOwner(renderedSession, renderedOwnerGeneration, renderedOwnerUid)) return;
          panelTrace("save.rejected", { itemId, errorName: error?.name || "Error", errorCode: error?.code || "none" });
          writePending = false;
          pendingSave = null;
          message = `Gravação não confirmada: ${error?.message || "falha no servidor"}. O painel mantém somente a última leitura ao vivo confirmada.`;
          render();
        }
      };
      const text = document.createElement("span");
      text.textContent = label;
      row.append(input, text);
      items.append(row);
    });
  }

  renderMemberSelector();
  if (foot) foot.textContent = message;
  renderHistory();
}

async function loadHistory(session, generation, targetUid, targetStore = store) {
  if (!isCurrentOwner(session, generation, targetUid)) return;
  const request = ++historyGeneration;
  if (!targetStore || typeof targetStore.listHistory !== "function") {
    history = [];
    historyState = "error";
    setStatus(historyStatus, "Histórico indisponível nesta configuração.", true);
    renderHistory();
    return;
  }
  if (historyState !== "loaded") {
    historyState = "loading";
    renderHistory();
    setStatus(historyStatus, "Carregando histórico…");
  }
  try {
    const rows = await targetStore.listHistory(targetUid);
    if (!isCurrentOwner(session, generation, targetUid) || request !== historyGeneration) return;
    history = rows;
    historyState = "loaded";
    setStatus(historyStatus, rows.length ? `${rows.length} alteração(ões) no histórico.` : "Nenhuma alteração registrada.");
    renderHistory();
  } catch (error) {
    if (!isCurrentOwner(session, generation, targetUid) || request !== historyGeneration) return;
    history = [];
    historyState = "error";
    setStatus(historyStatus, error?.message || "Falha ao carregar o histórico; escolhas mantidas.", true);
    renderHistory();
  }
}

async function verifyPendingChoice(session, generation, targetUid, targetStore, pending) {
  if (!isCurrentOwner(session, generation, targetUid) || pendingSave !== pending || pending.verifying) return;
  pending.verifying = true;
  try {
    if (typeof targetStore.verifyChoice !== "function") throw new Error("Releitura segura da escolha indisponível.");
    const latest = await targetStore.verifyChoice(targetUid, pending.itemId);
    if (!isCurrentOwner(session, generation, targetUid) || pendingSave !== pending) return;
    if (!latest || typeof latest.selected !== "boolean" || !(latest.eventId === null || (typeof latest.eventId === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(latest.eventId)))) throw new Error("Resposta inválida na releitura segura.");
    choices = { ...choices, [pending.itemId]: latest.selected };
    choiceEventIds = { ...choiceEventIds, [pending.itemId]: latest.eventId };
    pendingSave = null;
    writePending = false;
    message = "Escolha confirmada por releitura segura do servidor; estado atual exibido.";
    render();
    await loadHistory(session, generation, targetUid, targetStore);
  } catch (error) {
    if (!isCurrentOwner(session, generation, targetUid) || pendingSave !== pending) return;
    message = `Confirmação pendente; releitura segura indisponível (${error?.message || "falha do servidor"}). Edição bloqueada.`;
    render();
  } finally {
    pending.verifying = false;
  }
}

async function loadOwner(targetUid, session = sessionGeneration) {
  if (session !== sessionGeneration || !user || !store || !targetUid) return;
  stopChoiceListener?.();
  stopChoiceListener = null;
  const generation = ++ownerGeneration;
  ++historyGeneration;
  const targetStore = store;
  ownerUid = targetUid;
  ownerLoaded = false;
  choices = Object.create(null);
  choiceEventIds = Object.create(null);
  writePending = false;
  pendingSave = null;
  ownerListenerFailed = false;
  history = [];
  historyState = "loading";
  message = "Aguardando leitura ao vivo autorizada do servidor; dados anteriores removidos.";
  setStatus(historyStatus, "Aguardando leitura autorizada do histórico.");
  setStatus(adminStatus, "");
  render();
  const fail = (error) => {
    if (!isCurrentOwner(session, generation, targetUid)) return;
    stopChoiceListener?.();
    stopChoiceListener = null;
    ownerListenerFailed = true;
    ownerLoaded = false;
    choices = Object.create(null);
    choiceEventIds = Object.create(null);
    writePending = false;
    pendingSave = null;
    history = [];
    historyState = "error";
    const reason = error?.code === "permission-denied"
      ? "Acesso ao vivo negado pelo servidor; escolhas e histórico ocultos."
      : error?.message || "Atualização ao vivo indisponível; escolhas e histórico ocultos.";
    message = reason;
    setStatus(historyStatus, "Histórico oculto porque a leitura ao vivo não foi autorizada.", true);
    render();
  };
  if (typeof targetStore.subscribe !== "function") {
    fail(new Error("Esta configuração não oferece leitura ao vivo; estado oculto."));
    return;
  }
  try {
    stopChoiceListener = targetStore.subscribe(targetUid, (snapshot) => {
      if (!isCurrentOwner(session, generation, targetUid)) return;
      if (!snapshot || !snapshot.choices || typeof snapshot.choices !== "object" || Array.isArray(snapshot.choices) || !snapshot.eventIds || typeof snapshot.eventIds !== "object") {
        fail(new Error("Resposta da atualização ao vivo inválida; dados ocultos."));
        return;
      }
      choices = snapshot.choices;
      choiceEventIds = snapshot.eventIds;
      ownerLoaded = true;
      if (pendingSave) {
        const pending = pendingSave;
        if (choiceEventIds[pending.itemId] === pending.eventId && choices[pending.itemId] === pending.selected) {
          pendingSave = null;
          writePending = false;
          message = "Transação confirmada pelo evento exato na atualização ao vivo do servidor.";
        } else {
          void verifyPendingChoice(session, generation, targetUid, targetStore, pending);
        }
      } else if (!writePending) {
        message = targetUid === user?.uid ? "Suas escolhas estão atualizadas ao vivo pelo servidor." : "Escolhas atualizadas ao vivo pelo servidor.";
      }
      render();
      // Choice writes and history events are atomic; refresh history on every authoritative
      // owner snapshot, with generation guards preventing stale/out-of-order reads from winning.
      void loadHistory(session, generation, targetUid, targetStore);
    }, fail);
  } catch (error) { fail(error); }
}

export function setPanelSession({ user: nextUser, store: nextStore = null, canWrite: enabled = false, error = null, displayName = "" }) {
  stopChoiceListener?.();
  stopChoiceListener = null;
  stopSharedView?.();
  stopSharedView = null;
  const session = ++sessionGeneration;
  const sharedToken = ++sharedViewGeneration;
  ++ownerGeneration;
  ++historyGeneration;
  user = nextUser || null;
  store = nextStore;
  canWrite = Boolean(user && store && enabled);
  role = null;
  members = [];
  ownerUid = null;
  ownerLoaded = false;
  choices = Object.create(null);
  choiceEventIds = Object.create(null);
  writePending = false;
  pendingSave = null;
  ownerListenerFailed = false;
  sharedMembers = [];
  sharedViewState = user ? (store ? "loading" : "error") : "idle";
  sharedViewError = user && !store ? (error || "Visão coletiva bloqueada até confirmar a participação no servidor.") : "";
  history = [];
  historyState = user ? "loading" : "idle";
  message = error || (user ? "Verificando participação e carregando escolhas…" : "Entre para ler suas escolhas.");
  setStatus(adminStatus, "");
  setStatus(historyStatus, user ? "Aguardando leitura autorizada do histórico." : "Entre para ver o histórico.");
  render();
  if (!user || !store) return;
  const requestedName = typeof displayName === "string"
    ? displayName.normalize("NFC").trim().replace(/\s+/g, " ").slice(0, 60)
    : "";
  if (!requestedName) {
    role = null;
    members = [];
    ownerUid = null;
    ownerLoaded = false;
    choices = Object.create(null);
    history = [];
    historyState = "error";
    sharedViewState = "error";
    sharedViewError = "Visão coletiva bloqueada até informar um nome digitado.";
    message = "Cadastro bloqueado: digite seu nome para exibição. O nome da conta Google não é utilizado.";
    setStatus(adminStatus, message, true);
    setStatus(historyStatus, "Histórico bloqueado até informar um nome digitado.", true);
    render();
    return;
  }
  const sessionStore = store;
  const sessionUid = user.uid;

  (async () => {
    try {
      const nextRole = await sessionStore.getRole(requestedName);
      if (session !== sessionGeneration) return;
      role = nextRole;
      members = [{ uid: sessionUid, displayName: "", role: nextRole }];
      if (nextRole === "admin") {
        members = await sessionStore.listMembers();
        if (session !== sessionGeneration) return;
        if (!members.some((member) => member.uid === sessionUid)) members.push({ uid: sessionUid, displayName: "", role: nextRole });
        members.sort((a, b) => a.uid.localeCompare(b.uid));
      }
      render();
      if (typeof sessionStore.subscribeSharedView === "function") {
        sharedViewState = "loading";
        renderCollectiveView();
        stopSharedView = sessionStore.subscribeSharedView((rows) => {
          if (session !== sessionGeneration || sharedToken !== sharedViewGeneration) return;
          if (!Array.isArray(rows) || rows.some((row) => !row || typeof row.shareId !== "string" || typeof row.displayName !== "string" || !row.choices || typeof row.choices !== "object" || Array.isArray(row.choices) || Object.entries(row.choices).some(([itemId, value]) => !Object.values(categories).flat().some((label) => Object.keys(categories).some((category) => sharedCatalogItemId(category, label) === itemId)) || typeof value !== "boolean"))) {
            sharedMembers = [];
            sharedViewState = "error";
            sharedViewError = "Registro coletivo incompatível; leitura bloqueada.";
            renderCollectiveView();
            return;
          }
          sharedMembers = rows;
          sharedViewState = "loaded";
          sharedViewError = "";
          renderCollectiveView();
        }, (viewError) => {
          if (session !== sessionGeneration || sharedToken !== sharedViewGeneration) return;
          sharedMembers = [];
          sharedViewState = "error";
          sharedViewError = viewError?.message || "Visão coletiva indisponível.";
          setStatus(collectiveStatus, sharedViewError, true);
          renderCollectiveView();
        });
      } else {
        sharedMembers = [];
        sharedViewState = "error";
      }
      await loadOwner(sessionUid, session);
      if (session === sessionGeneration && !canWrite) message = "Leitura autorizada; gravações bloqueadas até a verificação das regras.";
      if (session === sessionGeneration) render();
    } catch (loadError) {
      if (session !== sessionGeneration) return;
      role = null;
      members = [];
      ownerUid = null;
      ownerLoaded = false;
      choices = Object.create(null);
      history = [];
      sharedMembers = [];
      sharedViewState = "error";
      sharedViewError = loadError?.message || "Acesso ao evento não confirmado.";
      message = loadError?.message || "Não foi possível verificar o acesso ao evento; dados bloqueados.";
      setStatus(adminStatus, message, true);
      render();
    }
  })();
}

render();

if (memberSelect) memberSelect.addEventListener("change", () => {
  const target = memberSelect.value;
  if (role !== "admin" || !canWrite || !members.some((member) => member.uid === target)) {
    memberSelect.value = ownerUid || user?.uid || "";
    return;
  }
  setStatus(adminStatus, "Carregando o cadastro selecionado; a escolha só será editável após leitura autorizada.");
  loadOwner(target);
});
