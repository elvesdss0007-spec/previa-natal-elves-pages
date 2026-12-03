import { firebaseConfig, eventId, hostedExpectedProjectId, deploymentMode } from "./firebase-config.js";

const REQUIRED_ORIGIN = "https://elvesdss0007-spec.github.io";
const REQUIRED_PATH = "/previa-natal-elves-pages/test-comida-cafe.html";
const TEST_ITEM_ID = "comida--cafe";
const TEST_CATEGORIES = Object.freeze({ Comida: Object.freeze(["Café"]) });
const statusEl = document.getElementById("status");
const loginButton = document.getElementById("login");
const logoutButton = document.getElementById("logout");
const profileForm = document.getElementById("profile-form");
const nameInput = document.getElementById("display-name");
const registerButton = document.getElementById("register");
const choiceArea = document.getElementById("choice-area");
const choiceStatus = document.getElementById("choice-status");
const toggleButton = document.getElementById("toggle-choice");
let authSdk;
let db;
let auth;
let currentUser = null;
let choiceStore = null;
let writesReady = false;
let adapterReady = false;
let selected = false;

function status(message, error = false) {
  statusEl.textContent = message;
  statusEl.dataset.kind = error ? "error" : "ok";
}
function safeCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return /^(auth|firestore|app)\/[a-z0-9-]+$/.test(code) ? code : "falha de verificação";
}
function stopWrites(message, error = true) {
  writesReady = false;
  adapterReady = false;
  toggleButton.disabled = true;
  choiceStatus.textContent = message;
  if (error) choiceStatus.dataset.kind = "error";
}

// Isolated opt-in for this one page. The emulator config may remain exported in
// hosted mode; this page never imports or calls emulator connectors. All other
// exact-host, protocol, mode, project, credentials, and event gates stay closed.
if (location.origin !== REQUIRED_ORIGIN || location.pathname !== REQUIRED_PATH ||
    location.protocol !== "https:" || deploymentMode !== "hosted" ||
    firebaseConfig.projectId !== hostedExpectedProjectId || !firebaseConfig.authDomain ||
    !firebaseConfig.apiKey || !firebaseConfig.appId || !/^preview-[A-Za-z0-9_-]{1,100}$/.test(eventId)) {
  status("Endereço de teste não autorizado; nenhuma sessão ou conexão foi iniciada.", true);
  throw new Error("test-page-gate-closed");
}

try {
  // The preview app already uses this official Firebase SDK release. Load it
  // only after the exact page boundary passes; Auth/Firestore work waits for login.
  const [appModule, authModule, firestoreModule, storeModule] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js"),
    import("https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js"),
    import("./shared-choice-store.js"),
  ]);
  const app = appModule.initializeApp(firebaseConfig, "isolated-comida-cafe-test");
  auth = authModule.getAuth(app);
  authSdk = authModule;
  await authModule.setPersistence(auth, authModule.inMemoryPersistence);
  db = firestoreModule.getFirestore(app);
  const sdk = Object.freeze({
    doc: firestoreModule.doc,
    collection: firestoreModule.collection,
    query: firestoreModule.query,
    where: firestoreModule.where,
    getDocFromServer: firestoreModule.getDocFromServer,
    getDocsFromServer: firestoreModule.getDocsFromServer,
    onSnapshot: firestoreModule.onSnapshot,
    runTransaction: firestoreModule.runTransaction,
    serverTimestamp: firestoreModule.serverTimestamp,
  });
  const makeStore = (user) => storeModule.createSharedChoiceStore({
    db, uid: user.uid, eventId, sdk, categories: TEST_CATEGORIES,
    writesAllowed: () => currentUser?.uid === user.uid && adapterReady,
  });

  async function confirmProfileAndItem(user, store) {
    const eventSnap = await firestoreModule.getDocFromServer(
      firestoreModule.doc(db, "events", eventId),
    );
    if (!eventSnap.exists() || eventSnap.data()?.joinOpen !== true) {
      throw new Error("event-unavailable");
    }
    adapterReady = true;
    const profile = await store.getParticipantProfile();
    if (!profile) {
      writesReady = false;
      choiceStore = store;
      profileForm.hidden = false;
      choiceArea.hidden = true;
      status("Login confirmado. Informe um nome de exibição apenas para criar o perfil de teste.");
      return;
    }
    await confirmCatalogAndEnable(user, store);
  }

  async function confirmCatalogAndEnable(user, store) {
    const catalogSnap = await firestoreModule.getDocFromServer(
      firestoreModule.doc(db, "events", eventId, "catalog", TEST_ITEM_ID),
    );
    if (!catalogSnap.exists()) throw new Error("synthetic-catalog-item-missing");
    writesReady = false;
    currentUser = user;
    choiceStore = store;
    profileForm.hidden = true;
    choiceArea.hidden = false;
    await refreshChoice();
    writesReady = true;
    toggleButton.disabled = false;
    logoutButton.hidden = false;
    status("Login, evento e item sintético confirmados no Firebase de prévia.");
  }

  async function refreshChoice() {
    const confirmation = await choiceStore.verifyChoice(currentUser.uid, TEST_ITEM_ID);
    selected = confirmation.selected;
    choiceStatus.dataset.kind = "ok";
    choiceStatus.textContent = selected
      ? "Escolha confirmada pelo servidor: marcada."
      : "Escolha confirmada pelo servidor: desmarcada.";
    toggleButton.textContent = selected ? "Desmarcar Café" : "Marcar Café";
  }

  loginButton.disabled = false;
  status("Página isolada pronta. O Firebase só será acessado depois de entrar com Google.");
  loginButton.addEventListener("click", async () => {
    loginButton.disabled = true;
    status("Abrindo login Google para a prévia…");
    try {
      const result = await authModule.signInWithPopup(auth, new authModule.GoogleAuthProvider());
      const user = result.user;
      if (!user.providerData?.some((provider) => provider.providerId === "google.com")) {
        await authModule.signOut(auth);
        throw new Error("google-provider-required");
      }
      currentUser = user;
      choiceStore = makeStore(user);
      logoutButton.hidden = false;
      await confirmProfileAndItem(user, choiceStore);
    } catch (error) {
      currentUser = null;
      choiceStore = null;
      profileForm.hidden = true;
      stopWrites("Teste bloqueado; nenhum estado foi alterado.");
      try { await authSdk.signOut(auth); } catch { /* keep the fail-closed message */ }
      status(`Login/verificação não concluídos (${safeCode(error)}).`, true);
    } finally {
      loginButton.disabled = false;
    }
  });

  profileForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!currentUser || !choiceStore) return;
    registerButton.disabled = true;
    try {
      await choiceStore.ensureParticipant(nameInput.value);
      const profile = await choiceStore.getParticipantProfile();
      if (!profile) throw new Error("profile-not-confirmed");
      await confirmCatalogAndEnable(currentUser, choiceStore);
    } catch (error) {
      stopWrites("Perfil não confirmado; a escolha continua bloqueada.");
      status(`Cadastro/verificação não concluídos (${safeCode(error)}).`, true);
    } finally {
      registerButton.disabled = false;
    }
  });

  toggleButton.addEventListener("click", async () => {
    if (!writesReady || !currentUser || !choiceStore) return;
    writesReady = false;
    toggleButton.disabled = true;
    choiceStatus.textContent = "Gravando somente a escolha sintética…";
    try {
      await choiceStore.save(currentUser.uid, TEST_ITEM_ID, !selected);
      await refreshChoice();
      writesReady = true;
      status("Alteração confirmada por releitura do servidor.");
    } catch (error) {
      stopWrites("Gravação ou confirmação bloqueada pelo Firebase.");
      status(`Alteração não confirmada (${safeCode(error)}).`, true);
    } finally {
      toggleButton.disabled = !writesReady;
    }
  });

  logoutButton.addEventListener("click", async () => {
    writesReady = false;
    currentUser = null;
    choiceStore = null;
    selected = false;
    profileForm.reset();
    profileForm.hidden = true;
    choiceArea.hidden = true;
    logoutButton.hidden = true;
    loginButton.disabled = false;
    stopWrites("Entre para verificar a escolha.", false);
    try { await authSdk.signOut(auth); }
    catch { status("Sessão encerrada nesta página."); }
    status("Sessão encerrada nesta página.");
  });
} catch (error) {
  loginButton.disabled = true;
  stopWrites("Conexão não inicializada.");
  status(`Página indisponível (${safeCode(error)}). Nenhuma ação foi confirmada.`, true);
}
