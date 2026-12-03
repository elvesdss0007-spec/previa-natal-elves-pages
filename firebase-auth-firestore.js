import { categories } from "./catalog.js";
import { firebaseConfig, eventId, emulator, deploymentMode, hostedConnectionEnabled, hostedExpectedProjectId } from "./firebase-config.js";
import { setPanelSession } from "./panel.js";

const localHost = ["localhost", "127.0.0.1"].includes(location.hostname);
const authButton = document.getElementById("google-login");
const modeBanner = document.getElementById("mode-banner");
const modeDescription = document.getElementById("mode-description");
if (modeBanner) modeBanner.textContent = deploymentMode === "emulator" ? "DEMO LOCAL — Emulator isolado" : "PRÉVIA — dados de teste (gate fechado)";
if (modeDescription) modeDescription.textContent = deploymentMode === "emulator"
  ? "Entre com Google pelo Emulator local; somente dados sintéticos são usados."
  : "Google Auth e Firestore hospedados exigem configuração comprovada e liberação explícita; permanecem bloqueados.";
const logoutButton = document.getElementById("google-logout");
const authStatus = document.getElementById("auth-status");
const privateStatus = document.getElementById("private-status");
const profileForm = document.getElementById("profile-form");
const nameField = document.getElementById("display-name");
const profileButton = document.getElementById("profile-submit");
let backendReady = false;
let currentStore = null;
let currentUser = null;
const report = (el, text, error = false) => { if (el) { el.textContent = text; el.dataset.kind = error ? "error" : "ok"; } };
// Dois modos explícitos. Hospedado permanece bloqueado nesta cópia; config/eventId
// incompletos, host divergente ou flag false impedem initializeApp e qualquer I/O.
const emulatorMode = deploymentMode === "emulator";
const emulatorValid = emulatorMode && localHost && emulator.host === "127.0.0.1" && emulator.authPort === 9099 && emulator.firestorePort === 8080 && firebaseConfig.projectId === "demo-natal-preview" && firebaseConfig.apiKey.startsWith("demo-") && eventId === "preview-local-event";
const hostedValid = deploymentMode === "hosted" && hostedConnectionEnabled === true && !localHost && typeof hostedExpectedProjectId === "string" && hostedExpectedProjectId.length > 0 && firebaseConfig.projectId === hostedExpectedProjectId && typeof firebaseConfig.authDomain === "string" && firebaseConfig.authDomain.length > 0 && /^AIza[\w-]{30,}$/.test(firebaseConfig.apiKey) && /^1:\d+:web:[a-f0-9]+$/i.test(firebaseConfig.appId) && /^[-A-Za-z0-9_]{1,100}$/.test(eventId);
if (!(emulatorValid || hostedValid)) {
  authButton.disabled = true;
  const reason = deploymentMode === "hosted" ? "Hospedado bloqueado: ativação desligada, evento não comprovado ou configuração inválida." : "Demo bloqueado: use somente localhost e o Emulator demo esperado.";
  report(authStatus, reason, true);
  report(privateStatus, "Gate fechado: nenhuma conexão, leitura ou gravação foi iniciada.", true);
  setPanelSession({ user: null, error: reason });
} else {
  const { createSharedChoiceStore } = await import("./shared-choice-store.js");
  const [appSdk, authSdk, firestoreSdk] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js"),
    import("https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js")
  ]);
  const { initializeApp } = appSdk;
  const { getAuth, GoogleAuthProvider, browserSessionPersistence, setPersistence, connectAuthEmulator, signInWithPopup, signOut, onAuthStateChanged, updateProfile } = authSdk;
  const { getFirestore, initializeFirestore, connectFirestoreEmulator, doc, collection, query, where, getDocFromServer, getDocsFromServer, onSnapshot, runTransaction, serverTimestamp } = firestoreSdk;
  const sdk = Object.freeze({ doc, collection, query, where, getDocFromServer, getDocsFromServer, onSnapshot, runTransaction, serverTimestamp });
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  // Emulator streams can stall in loopback/proxied test environments; force the
  // supported long-polling transport locally. Hosted mode retains SDK defaults.
  const db = emulatorMode
    ? initializeFirestore(app, { experimentalForceLongPolling: true })
    : getFirestore(app);
  if (emulatorMode) {
    connectAuthEmulator(auth, `http://${emulator.host}:${emulator.authPort}`, { disableWarnings: true });
    connectFirestoreEmulator(db, emulator.host, emulator.firestorePort);
  }
  const storeFor = (user) => createSharedChoiceStore({
    db, uid: user.uid, eventId, sdk, categories,
    writesAllowed: () => backendReady && currentUser?.uid === user.uid,
    // Opt-in, local-emulator-only diagnostics; store emits stage names and safe booleans/counts only.
    trace: emulatorMode && localHost && typeof globalThis.__natalStoreTrace === "function"
      ? globalThis.__natalStoreTrace : undefined,
  });
  const authenticateWithGoogle = async () => {
    authButton.disabled = true;
    report(authStatus, emulatorMode ? "Abrindo o fluxo Google do Emulator local…" : "Abrindo o login Google…");
    try { await signInWithPopup(auth, new GoogleAuthProvider()); }
    catch (e) { report(authStatus, `Login não concluído: ${e?.code || e?.message || "erro"}.`, true); }
    finally { authButton.disabled = false; }
  };
  authButton.disabled = false;
  authButton.addEventListener("click", authenticateWithGoogle);
  logoutButton?.addEventListener("click", async () => { backendReady = false; currentStore = null; currentUser = null; setPanelSession({ user: null }); await signOut(auth); });
  profileForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!backendReady || !currentStore || !currentUser) return report(privateStatus, "Gravação bloqueada até autenticação e banco serem confirmados.", true);
    profileButton.disabled = true;
    try {
      const existing = await currentStore.getParticipantProfile();
      if (!existing) await currentStore.ensureParticipant(nameField.value);
      const profile = await currentStore.getParticipantProfile();
      if (!profile) throw new Error("Cadastro não confirmado pelo servidor.");
      setPanelSession({ user: currentUser, store: currentStore, canWrite: true, displayName: profile.displayName });
      profileForm.hidden = true;
      report(privateStatus, `Cadastro confirmado. Nome de apresentação: ${profile.displayName}.`);
    } catch (e) { report(privateStatus, `Cadastro/Firestore bloqueado: ${e?.code || e?.message || "erro"}.`, true); }
    finally { profileButton.disabled = false; }
  });
  let authGeneration = 0;
  setPersistence(auth, browserSessionPersistence).then(() => {
    onAuthStateChanged(auth, async (user) => {
      const generation = ++authGeneration;
      const isCurrentCallback = () => generation === authGeneration && (user === null ? auth.currentUser === null : auth.currentUser?.uid === user.uid);

      // Revoke any earlier session immediately; no pending callback may leave its store active.
      backendReady = false; currentStore = null; currentUser = null;
      authButton.hidden = false; logoutButton.hidden = true; profileForm.hidden = true;
      setPanelSession({ user: null });
      if (!user) {
        report(authStatus, emulatorMode ? "Pronto: Google Auth Emulator local. Nenhuma conta autenticada." : "Pronto: Google Auth hospedado. Nenhuma conta autenticada.");
        report(privateStatus, emulatorMode ? "Somente o projeto demo local pode ser acessado; ainda sem cadastro." : "Modo hospedado preparado; nenhuma conta/cadastro ativo.");
        return;
      }
      const isGoogle = user.providerData?.some((provider) => provider.providerId === "google.com");
      if (!isGoogle) {
        report(authStatus, "Sessão não é Google: acesso recusado.", true);
        try { await signOut(auth); }
        catch (e) { if (isCurrentCallback()) report(authStatus, `Não foi possível encerrar a sessão recusada: ${e?.code || e?.message || "erro"}.`, true); }
        if (!isCurrentCallback()) return;
        return;
      }
      if (!isCurrentCallback()) return;
      authButton.hidden = true; logoutButton.hidden = false;
      report(authStatus, `Google autenticado; confirmando evento e perfil (${emulatorMode ? "Emulator local" : "hospedado"})…`);
      const store = storeFor(user);
      try {
        // Confirm event and server-side profile before opening the write gate in either mode.
        const eventDoc = await getDocFromServer(doc(db, "events", eventId));
        if (!isCurrentCallback()) return;
        if (!eventDoc.exists() || eventDoc.data().joinOpen !== true) throw new Error(emulatorMode ? "evento local ausente ou fechado; rode seed-emulator.mjs" : "evento ausente ou fechado");
        const profile = await store.getParticipantProfile();
        if (!isCurrentCallback()) return;

        currentUser = user;
        currentStore = store;
        backendReady = true;
        report(authStatus, `Google ${emulatorMode ? "Emulator" : "hospedado"} autenticado; sessão confirmada.`);
        if (profile) {
          setPanelSession({ user, store, canWrite: true, displayName: profile.displayName });
          profileForm.hidden = true;
          report(privateStatus, `Perfil existente confirmado pelo servidor. Nome de apresentação: ${profile.displayName}.`);
        } else {
          setPanelSession({ user, store, canWrite: true, displayName: "" });
          profileForm.hidden = false;
          report(privateStatus, `${emulatorMode ? "Emulator confirmado. Cadastro sintético local" : "Firestore hospedado confirmado. Cadastro"}. Digite um nome de apresentação.`);
        }
      } catch (e) {
        if (!isCurrentCallback()) return;
        backendReady = false;
        currentStore = null; currentUser = null;
        profileForm.hidden = true;
        setPanelSession({ user: null, error: e?.message || "Firestore indisponível." });
        report(privateStatus, `Acesso fechado: ${e?.code || e?.message || "erro"}.`, true);
      }
    });
  }).catch((e) => { authButton.disabled = true; report(authStatus, `Auth indisponível: ${e?.message || "erro"}.`, true); });
}
