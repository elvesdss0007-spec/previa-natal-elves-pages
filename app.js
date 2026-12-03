import { categories } from "./catalog.js";
import { deploymentMode, hostedConnectionEnabled, hostedExpectedProjectId, firebaseConfig } from "./firebase-config.js";

const tabs = document.getElementById("tabs");
const items = document.getElementById("items");
const title = document.getElementById("categoryTitle");
const count = document.getElementById("count");
const gateStatus = document.getElementById("gate-status");
let active = Object.keys(categories)[0];

// Fail closed: this visual-only deployment intentionally has no Firebase SDK,
// authentication listener, reads, writes, or participant data.
const previewOnly = deploymentMode === "hosted"
  && hostedConnectionEnabled === false
  && firebaseConfig.projectId === hostedExpectedProjectId;
if (!previewOnly) {
  gateStatus.textContent = "Gate indisponível; interação bloqueada.";
  throw new Error("Prévia não está em modo visual bloqueado.");
}
gateStatus.textContent = `Gate fechado — ${hostedExpectedProjectId}; sem conexão com Auth ou Firestore.`;

function render() {
  tabs.replaceChildren();
  for (const category of Object.keys(categories)) {
    const button = document.createElement("button");
    button.className = "tab";
    button.type = "button";
    button.role = "tab";
    button.textContent = category;
    button.setAttribute("aria-selected", String(category === active));
    button.onclick = () => { active = category; render(); };
    tabs.append(button);
  }
  const labels = categories[active];
  title.textContent = active;
  count.textContent = `${labels.length} ${labels.length === 1 ? "item" : "itens"}`;
  items.replaceChildren();
  if (!labels.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Nenhum item está cadastrado nesta categoria.";
    items.append(empty);
    return;
  }
  for (const label of labels) {
    const row = document.createElement("label");
    row.className = "item";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.disabled = true;
    checkbox.setAttribute("aria-label", `${label} — demonstração bloqueada`);
    const text = document.createElement("span");
    text.textContent = label;
    row.append(checkbox, text);
    items.append(row);
  }
}
render();
