const slug = (value) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const sharedCatalogItemId = (category, label) => `${slug(category)}--${slug(label)}`;
const validUid = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validShareId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{22,64}$/.test(value);
const validEventId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const validHistoryId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(value);
const cleanName = (value) => typeof value === "string" ? value.normalize("NFC").replace(/[\\<>]/g, "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, 60) : "";
const keys = (value) => Object.keys(value || {}).sort().join(",");
const exact = (value, allowed) => allowed.includes(keys(value));
const validEventToken = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(value);
const validTimestamp = (value) => {
  try {
    const millis = value instanceof Date ? value.getTime()
      : typeof value?.toMillis === "function" ? value.toMillis()
        : typeof value?.toDate === "function" ? value.toDate().getTime() : NaN;
    return Number.isFinite(millis);
  } catch { return false; }
};

/**
 * Local-only integrated adapter. Server rules must enforce the documented contract;
 * this code does not grant authorization and stays behind the false feature gate.
 */
export function createSharedChoiceStore({ db, uid, eventId, sdk, categories, writesAllowed = () => false, idFactory = () => crypto.randomUUID().replaceAll("-", ""), trace = () => {} }) {
  const emit = (stage, detail = {}) => {
    // Test diagnostics are opt-in and deliberately contain no UID, share ID,
    // profile name, document path, or error message/content.
    try { trace({ component: "choice-store", stage, ...detail }); } catch { /* diagnostics must never affect authorization or writes */ }
  };
  const safeError = (error) => ({ errorName: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error", errorCode: typeof error?.code === "string" ? error.code.slice(0, 60) : null });
  if (!validUid(uid)) throw new Error("Identidade autenticada inválida.");
  if (!validEventId(eventId)) throw new Error("Identificador de evento inválido.");
  const allowed = new Set(Object.entries(categories).flatMap(([category, labels]) => labels.map((label) => sharedCatalogItemId(category, label))));
  const base = ["events", eventId];
  const doc = (...parts) => sdk.doc(db, ...base, ...parts);
  const profileRef = (owner) => doc("participants", owner);
  const adminRef = (actor) => doc("admins", actor);
  const mapRef = (shareId) => doc("privateShareMap", shareId);
  const memberRef = (shareId) => doc("sharedMembers", shareId);
  const choicesRef = (owner) => sdk.collection(db, ...base, "participants", owner, "choices");
  const choiceRef = (owner, item) => doc("participants", owner, "choices", item);
  const publicChoicesRef = (shareId) => sdk.collection(db, ...base, "sharedMembers", shareId, "choices");
  const publicChoiceRef = (shareId, item) => doc("sharedMembers", shareId, "choices", item);
  const historyRef = (owner, eventKey) => doc("participants", owner, "history", eventKey);
  let ownShareId = null;
  let ownDisplayName = "";
  const requireUid = (value) => { if (!validUid(value)) throw new Error("Cadastro de participante inválido."); };
  const requireItem = (item) => { if (typeof item !== "string" || !allowed.has(item) || item.includes("/")) throw new Error("Item fora da lista permitida."); };
  const requireWritable = () => { if (!writesAllowed()) throw new Error("Gravação bloqueada: regras compartilhadas ainda não foram verificadas e autorizadas."); };
  const checkProfile = (data, expectedUid) => {
    if (!data || data.uid !== expectedUid || !validShareId(data.shareId) || !exact(data, ["createdAt,displayName,shareId,uid"]) || !validTimestamp(data.createdAt) || typeof data.displayName !== "string" || cleanName(data.displayName) !== data.displayName || !data.displayName) throw new Error("Cadastro incompatível; acesso bloqueado.");
    return data;
  };
  const checkProjection = (data, shareId) => {
    if (!data || data.shareId !== shareId || data.active !== true || !exact(data, ["active,displayName,shareId"]) || typeof data.displayName !== "string" || data.displayName.length > 60) throw new Error("Projeção de participante inválida; acesso bloqueado.");
  };

  /** Returns only a server-confirmed existing profile; null means a confirmed absence. */
  async function getParticipantProfile() {
    const existing = await sdk.getDocFromServer(profileRef(uid));
    if (!existing.exists()) return null;
    const profile = checkProfile(existing.data(), uid);
    const projection = await sdk.getDocFromServer(memberRef(profile.shareId));
    if (!projection.exists()) throw new Error("Cadastro/projeção incompletos; acesso bloqueado para revisão confiável.");
    checkProjection(projection.data(), profile.shareId);
    if (projection.data().displayName !== profile.displayName) throw new Error("Nome do cadastro e da projeção divergem; acesso bloqueado.");
    return { uid: profile.uid, shareId: profile.shareId, displayName: profile.displayName };
  }

  /** First registration writes the private profile, opaque UID map and public roster row atomically. */
  async function ensureParticipant(displayName = "") {
    const name = cleanName(displayName) || ownDisplayName;
    requireWritable();
    const result = await sdk.runTransaction(db, async (tx) => {
      const existing = await tx.get(profileRef(uid));
      if (existing.exists()) {
        const profile = checkProfile(existing.data(), uid);
        const projection = await tx.get(memberRef(profile.shareId));
        if (!projection.exists()) throw new Error("Cadastro/projeção incompletos; acesso bloqueado para revisão confiável.");
        checkProjection(projection.data(), profile.shareId);
        if (projection.data().displayName !== profile.displayName) throw new Error("Nome do cadastro e da projeção divergem; acesso bloqueado.");
        return { created: false, shareId: profile.shareId, displayName: profile.displayName };
      }
      if (!name) throw new Error("Cadastro bloqueado: informe um nome digitado por você.");
      const shareId = idFactory();
      if (!validShareId(shareId)) throw new Error("Identificador opaco inválido; cadastro bloqueado.");
      // Do not read another user's private UID map or public roster before self-registration.
      // The rules allow create-only writes; collisions cannot overwrite and atomically fail at commit.
      const profile = { uid, shareId, displayName: name, createdAt: sdk.serverTimestamp() };
      tx.set(profileRef(uid), profile);
      tx.set(mapRef(shareId), { uid });
      tx.set(memberRef(shareId), { shareId, displayName: name, active: true });
      return { created: true, shareId, displayName: name };
    });
    // Firestore may retry the callback or reject the commit (for example, a
    // create-only collision). Publish local identity state only after commit succeeds.
    ownShareId = result.shareId;
    ownDisplayName = result.displayName || name;
    return result;
  }

  async function getRole(displayName = "") {
    await ensureParticipant(displayName);
    const snap = await sdk.getDocFromServer(adminRef(uid));
    if (!snap.exists()) return "guest";
    const data = snap.data();
    if (data.uid !== uid || !exact(data, ["uid"])) throw new Error("Cadastro administrativo inválido; acesso bloqueado.");
    return "admin";
  }
  function getOwnShareId() { return ownShareId; }
  async function assertTarget(ownerUid) {
    emit("assertTarget.start");
    try {
      requireUid(ownerUid);
      emit("assertTarget.uid-valid");
      const role = await getRole();
      emit("assertTarget.role-confirmed", { role });
      if (ownerUid !== uid && role !== "admin") throw new Error("Convidados só podem editar as próprias escolhas.");
      emit("assertTarget.profile-read.start", { source: "server" });
      const profile = await sdk.getDocFromServer(profileRef(ownerUid));
      emit("assertTarget.profile-read.done", { exists: profile.exists(), source: "server" });
      if (!profile.exists()) throw new Error("Participante ativo não confirmado no servidor.");
      const data = checkProfile(profile.data(), ownerUid);
      emit("assertTarget.profile-valid");
      emit("assertTarget.projection-read.start", { source: "server" });
      const projection = await sdk.getDocFromServer(memberRef(data.shareId));
      emit("assertTarget.projection-read.done", { exists: projection.exists(), source: "server" });
      if (!projection.exists()) throw new Error("Projeção ativa não confirmada; acesso bloqueado.");
      checkProjection(projection.data(), data.shareId);
      if (projection.data().displayName !== data.displayName) throw new Error("Cadastro/projeção ativa incompatíveis; alteração bloqueada.");
      emit("assertTarget.authorized", { role, serverConfirmed: true });
      return { role, profile: data };
    } catch (error) {
      emit("assertTarget.failed", safeError(error));
      throw error;
    }
  }
  async function listMembers() {
    if (await getRole() !== "admin") throw new Error("Lista de convidados disponível somente para administração.");
    // Profiles are retained for audit/history after revocation, so the private
    // participant collection is not itself an active roster. Join its rows
    // against the trusted, server-confirmed public roster; trusted revocation
    // removes that row atomically with the tombstone.
    const rosterQuery = sdk.query(sdk.collection(db, ...base, "sharedMembers"), sdk.where("active", "==", true));
    const rosterSnap = await sdk.getDocsFromServer(rosterQuery);
    const activeByShareId = new Map();
    rosterSnap.forEach((entry) => {
      const projection = entry.data();
      checkProjection(projection, entry.id);
      activeByShareId.set(entry.id, projection);
    });

    const profiles = await sdk.getDocsFromServer(sdk.collection(db, ...base, "participants"));
    const result = [];
    const seenShareIds = new Set();
    profiles.forEach((entry) => {
      const raw = entry.data();
      // Ignore retained profiles with no active projection before validating or
      // returning their names; a revoked name must not remain in the selector.
      if (!raw || !activeByShareId.has(raw.shareId)) return;
      const data = checkProfile(raw, entry.id);
      const projection = activeByShareId.get(data.shareId);
      if (seenShareIds.has(data.shareId) || projection.displayName !== data.displayName) {
        throw new Error("Cadastro/projeção ativa incompatíveis; lista administrativa bloqueada.");
      }
      seenShareIds.add(data.shareId);
      result.push({ uid: data.uid, shareId: data.shareId, displayName: data.displayName });
    });
    if (seenShareIds.size !== activeByShareId.size) throw new Error("Projeção ativa sem perfil correspondente; lista administrativa bloqueada.");
    return result;
  }

  /** All-or-nothing server-confirmed collective live projection; never emits cache or partial members. */
  function subscribeSharedView(onValue, onError) {
    let active = true;
    let rosterStop = null;
    let memberStops = new Map();
    let roster = new Map();
    let views = new Map();
    let generation = 0;
    const fail = (error) => {
      if (!active) return;
      active = false;
      rosterStop?.();
      for (const stop of memberStops.values()) stop();
      memberStops.clear();
      onError(error);
    };
    const publish = (token) => {
      if (!active || token !== generation || [...roster.keys()].some((shareId) => !views.has(shareId))) return;
      const result = [...roster.values()].map((member) => ({ shareId: member.shareId, displayName: member.displayName, choices: { ...views.get(member.shareId) } }));
      onValue(result);
    };
    try {
      if (typeof sdk.onSnapshot !== "function") throw new Error("Atualização coletiva ao vivo indisponível nesta configuração.");
      const query = sdk.query(sdk.collection(db, ...base, "sharedMembers"), sdk.where("active", "==", true));
      rosterStop = sdk.onSnapshot(query, { includeMetadataChanges: true }, (snap) => {
        if (!active || snap.metadata?.fromCache !== false || snap.metadata?.hasPendingWrites === true) return;
        try {
          const nextRoster = new Map();
          snap.forEach((entry) => {
            checkProjection(entry.data(), entry.id);
            nextRoster.set(entry.id, { shareId: entry.id, displayName: entry.data().displayName });
          });
          const token = ++generation;
          for (const [shareId, stop] of memberStops) if (!nextRoster.has(shareId)) { stop(); memberStops.delete(shareId); views.delete(shareId); }
          roster = nextRoster;
          for (const shareId of roster.keys()) {
            if (memberStops.has(shareId)) continue;
            const collection = publicChoicesRef(shareId);
            const stop = sdk.onSnapshot(collection, { includeMetadataChanges: true }, (choiceSnap) => {
              if (!active || !roster.has(shareId) || choiceSnap.metadata?.fromCache !== false || choiceSnap.metadata?.hasPendingWrites === true) return;
              try {
                const choices = Object.create(null);
                choiceSnap.forEach((entry) => {
                  const data = entry.data();
                  if (!allowed.has(entry.id) || !exact(data, ["selected"]) || typeof data.selected !== "boolean") throw new Error("Escolha compartilhada inválida; nenhuma visão será exibida.");
                  choices[entry.id] = data.selected;
                });
                views.set(shareId, choices);
                publish(generation);
              } catch (error) { fail(error); }
            }, fail);
            memberStops.set(shareId, stop);
          }
          // Re-publish only after all current participant snapshots are server-authoritative.
          publish(token);
        } catch (error) { fail(error); }
      }, fail);
    } catch (error) { fail(error); }
    return () => {
      active = false;
      rosterStop?.();
      for (const stop of memberStops.values()) stop();
      memberStops.clear();
      roster.clear(); views.clear();
    };
  }

  /** Read-only server fetch useful to tests; rejects malformed data rather than returning a partial list. */
  async function loadSharedView() {
    const query = sdk.query(sdk.collection(db, ...base, "sharedMembers"), sdk.where("active", "==", true));
    const snap = await sdk.getDocsFromServer(query);
    const roster = [];
    snap.forEach((entry) => { checkProjection(entry.data(), entry.id); roster.push({ shareId: entry.id, displayName: entry.data().displayName }); });
    return Promise.all(roster.map(async (member) => {
      const choicesSnap = await sdk.getDocsFromServer(publicChoicesRef(member.shareId));
      const choices = Object.create(null);
      choicesSnap.forEach((entry) => {
        const data = entry.data();
        if (!allowed.has(entry.id) || !exact(data, ["selected"]) || typeof data.selected !== "boolean") throw new Error("Escolha compartilhada inválida; nenhuma visão será exibida.");
        choices[entry.id] = data.selected;
      });
      return { ...member, choices };
    }));
  }

  async function load(ownerUid = uid) {
    await assertTarget(ownerUid);
    const snap = await sdk.getDocsFromServer(choicesRef(ownerUid));
    const result = Object.create(null);
    snap.forEach((entry) => {
      const data = entry.data();
      if (!allowed.has(entry.id) || data.uid !== ownerUid || data.itemId !== entry.id || typeof data.selected !== "boolean" || !validEventToken(data.lastEventId) || !validUid(data.updatedByUid) || !validTimestamp(data.updatedAt) || !exact(data, ["itemId,lastEventId,selected,uid,updatedAt,updatedByUid"])) throw new Error("Escolha incompatível com catálogo/identidade; leitura bloqueada.");
      result[entry.id] = data.selected;
    });
    return result;
  }
  function subscribe(ownerUid, onValue, onError) {
    let active = true;
    let guardStop = null;
    let stop = null;
    emit("subscribe.start");
    const fail = (error) => {
      if (!active) return;
      emit("subscribe.failed", safeError(error));
      active = false;
      guardStop?.(); stop?.();
      onError(error);
    };
    Promise.resolve().then(async () => {
      emit("subscribe.assertTarget.start");
      const authorization = await assertTarget(ownerUid);
      emit("subscribe.assertTarget.done", { serverConfirmed: true, role: authorization.role });
      if (!active) return;
      if (typeof sdk.onSnapshot !== "function") throw new Error("Atualização ao vivo indisponível nesta configuração.");
      // Guard remains server-authoritative; never start the choice listener from cache.
      emit("subscribe.guard.attach");
      guardStop = sdk.onSnapshot(memberRef(authorization.profile.shareId), { includeMetadataChanges: true }, (guardSnap) => {
        const fromCache = guardSnap.metadata?.fromCache;
        const hasPendingWrites = guardSnap.metadata?.hasPendingWrites === true;
        emit("subscribe.guard.snapshot", { fromCache, hasPendingWrites, exists: guardSnap.exists() });
        if (!active || fromCache !== false || hasPendingWrites) return;
        try {
          if (!guardSnap.exists()) throw new Error("Participante inativo; assinatura ao vivo encerrada.");
          checkProjection(guardSnap.data(), authorization.profile.shareId);
          emit("subscribe.guard.valid", { serverConfirmed: true });
        } catch (error) { fail(error); return; }
        if (stop) return;
        emit("subscribe.choices.attach");
        stop = sdk.onSnapshot(choicesRef(ownerUid), { includeMetadataChanges: true }, (snap) => {
          const choicesFromCache = snap.metadata?.fromCache;
          const choicesPending = snap.metadata?.hasPendingWrites === true;
          emit("subscribe.choices.snapshot", { fromCache: choicesFromCache, hasPendingWrites: choicesPending, size: snap.size });
          if (!active || choicesFromCache !== false || choicesPending) return;
          try {
            const choices = Object.create(null); const eventIds = Object.create(null);
            snap.forEach((entry) => {
              const data = entry.data();
              if (!allowed.has(entry.id) || data.uid !== ownerUid || data.itemId !== entry.id || typeof data.selected !== "boolean" || !validEventToken(data.lastEventId) || !validUid(data.updatedByUid) || !validTimestamp(data.updatedAt) || !exact(data, ["itemId,lastEventId,selected,uid,updatedAt,updatedByUid"])) throw new Error("Escolha incompatível com catálogo/identidade; leitura bloqueada.");
              choices[entry.id] = data.selected; eventIds[entry.id] = data.lastEventId;
            });
            emit("subscribe.choices.authorized", { serverConfirmed: true, count: Object.keys(choices).length });
            onValue({ choices, eventIds });
          } catch (error) { fail(error); }
        }, fail);
      }, fail);
    }).catch(fail);
    return () => {
      emit("subscribe.stop");
      active = false; guardStop?.(); stop?.(); guardStop = null; stop = null;
    };
  }
  async function verifyChoice(ownerUid, itemId) {
    const { profile } = await assertTarget(ownerUid); requireItem(itemId);
    const [snap, shared] = await Promise.all([sdk.getDocFromServer(choiceRef(ownerUid, itemId)), sdk.getDocFromServer(publicChoiceRef(profile.shareId, itemId))]);
    if (!snap.exists()) {
      if (shared.exists()) throw new Error("Projeção sem escolha canônica; confirmação bloqueada.");
      return { selected: false, eventId: null };
    }
    const data = snap.data();
    if (data.uid !== ownerUid || data.itemId !== itemId || typeof data.selected !== "boolean" || !validEventToken(data.lastEventId) || !validUid(data.updatedByUid) || !validTimestamp(data.updatedAt) || !exact(data, ["itemId,lastEventId,selected,uid,updatedAt,updatedByUid"])) throw new Error("Escolha incompatível na releitura do servidor; confirmação bloqueada.");
    if (!shared.exists() || !exact(shared.data(), ["selected"]) || shared.data().selected !== data.selected) throw new Error("Projeção divergente; confirmação bloqueada.");
    return { selected: data.selected, eventId: data.lastEventId };
  }
  async function listHistory(ownerUid = uid) {
    await assertTarget(ownerUid);
    emit("history.read.start", { source: "server" });
    let snap;
    try { snap = await sdk.getDocsFromServer(sdk.collection(db, ...base, "participants", ownerUid, "history")); }
    catch (error) { emit("history.read.failed", safeError(error)); throw error; }
    const result = [];
    const timestampMillis = (value) => {
      try {
        const millis = typeof value?.toMillis === "function" ? value.toMillis()
          : typeof value?.toDate === "function" ? value.toDate().getTime()
            : value instanceof Date ? value.getTime() : NaN;
        return Number.isFinite(millis) ? millis : null;
      } catch { return null; }
    };
    snap.forEach((entry) => {
      const data = entry.data();
      const atMillis = timestampMillis(data?.at);
      if (!validHistoryId(entry.id) || !allowed.has(data?.itemId) || data.uid !== ownerUid || typeof data.selected !== "boolean" || !validUid(data.actorUid) || atMillis === null || !exact(data, ["actorUid,at,itemId,selected,uid"])) throw new Error("Histórico incompatível; leitura bloqueada.");
      result.push({ id: entry.id, uid: data.uid, itemId: data.itemId, selected: data.selected, actorUid: data.actorUid, at: data.at, atMillis });
    });
    result.sort((a, b) => b.atMillis - a.atMillis);
    emit("history.read.done", { source: "server", count: result.length });
    return result.map(({ atMillis, ...entry }) => entry);
  }
  async function save(ownerUid, itemId, selected, operationHooks = {}) {
    emit("save.start", { selected });
    let phase = "authorization";
    const { role } = await assertTarget(ownerUid);
    emit("save.authorized", { role });
    phase = "write-gate";
    requireWritable(); requireItem(itemId);
    if (typeof selected !== "boolean") throw new Error("Valor de escolha inválido.");
    const eventKey = idFactory();
    if (!validEventToken(eventKey)) throw new Error("ID de histórico inválido.");
    const profileRefTarget = profileRef(ownerUid);
    const canonical = choiceRef(ownerUid, itemId);
    const history = historyRef(ownerUid, eventKey);
    // These values belong to this save invocation. Every SDK callback retry replaces
    // `attemptBefore` with that attempt's own transaction read; no shared observer.
    let attemptBefore = null;
    phase = "transaction-start";
    emit("save.transaction.start");
    try {
      // role is only an early UX check; the transaction re-reads trusted authorization and all state.
      const result = await sdk.runTransaction(db, async (tx) => {
        phase = "transaction-read-profile";
        emit("save.transaction.attempt");
        const profileSnap = await tx.get(profileRefTarget);
        if (!profileSnap.exists()) throw new Error("Participante ativo não confirmado na transação.");
        const profile = checkProfile(profileSnap.data(), ownerUid);
        const projectionSnap = await tx.get(memberRef(profile.shareId));
        const currentSnap = await tx.get(canonical);
        attemptBefore = Object.freeze({ exists: currentSnap.exists(), data: currentSnap.exists() ? currentSnap.data() : null });
        const publicRef = publicChoiceRef(profile.shareId, itemId);
        const publicSnap = await tx.get(publicRef);
        const historySnap = await tx.get(history);
        const adminSnap = ownerUid === uid ? null : await tx.get(adminRef(uid));
        if (historySnap.exists()) throw new Error("ID de histórico já utilizado; transação bloqueada.");
        if (!projectionSnap.exists()) throw new Error("Projeção inativa; transação bloqueada.");
        checkProjection(projectionSnap.data(), profile.shareId);
        if (projectionSnap.data().displayName !== profile.displayName) throw new Error("Cadastro/projeção ativa incompatíveis; transação bloqueada.");
        if (ownerUid !== uid && (role !== "admin" || !adminSnap?.exists() || adminSnap.data().uid !== uid || !exact(adminSnap.data(), ["uid"]))) throw new Error("Administração não confirmada na transação; alteração bloqueada.");
        let previous;
        if (currentSnap.exists()) {
          const old = currentSnap.data();
          if (old.uid !== ownerUid || old.itemId !== itemId || typeof old.selected !== "boolean" || !validEventToken(old.lastEventId) || !validUid(old.updatedByUid) || !validTimestamp(old.updatedAt) || !exact(old, ["itemId,lastEventId,selected,uid,updatedAt,updatedByUid"])) throw new Error("Escolha privada incompatível; transação bloqueada.");
          previous = old.selected;
        } else previous = false;
        let projected;
        if (publicSnap.exists()) {
          const data = publicSnap.data();
          if (!exact(data, ["selected"]) || typeof data.selected !== "boolean") throw new Error("Projeção compartilhada incompatível; transação bloqueada.");
          projected = data.selected;
        } else projected = false;
        if (currentSnap.exists() !== publicSnap.exists() || previous !== projected) throw new Error("Escolha e projeção divergentes; gravação bloqueada.");
        if (previous === selected) { emit("save.transaction.noop"); return { changed: false, selected, eventId: null }; }
        phase = "transaction-queue-private";
        tx.set(canonical, { uid: ownerUid, itemId, selected, updatedAt: sdk.serverTimestamp(), lastEventId: eventKey, updatedByUid: uid });
        emit("save.transaction.private-queued");
        phase = "transaction-queue-history";
        tx.set(history, { uid: ownerUid, itemId, selected, at: sdk.serverTimestamp(), actorUid: uid });
        emit("save.transaction.history-queued");
        phase = "transaction-queue-projection";
        tx.set(publicRef, { selected });
        emit("save.transaction.projection-queued");
        phase = "transaction-commit";
        emit("save.transaction.callback-prepared");
        return { changed: true, selected, eventId: eventKey };
      });
      emit("save.transaction.committed");
      return result;
    } catch (error) {
      emit("save.transaction.failed", { phase, ...safeError(error) });
      if (error?.code === "permission-denied" && attemptBefore && typeof operationHooks.onPermissionDenied === "function") {
        // The adapter receives evidence only from this save's official SDK transaction.
        operationHooks.onPermissionDenied(Object.freeze({ before: attemptBefore, attemptEventId: eventKey }));
      }
      throw error;
    }
  }
  return Object.freeze({ getParticipantProfile, ensureParticipant, getRole, getOwnShareId, listMembers, loadSharedView, subscribeSharedView, load, subscribe, verifyChoice, listHistory, save });
}
