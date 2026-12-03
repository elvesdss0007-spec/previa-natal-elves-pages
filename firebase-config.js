// Projeto de PRÉVIA separado. Não preencher com dados do painel existente.
// Projeto Firebase Web confirmado: previa-natal-elves (Spark).
// O gate hospedado permanece fechado: Auth/Firestore não são acessados nesta publicação.
// A configuração Web não é segredo; não coloque tokens ou credenciais neste arquivo.
export const deploymentMode = "hosted";
export const hostedConnectionEnabled = false; // FAIL-CLOSED; não acessar Auth/Firestore.

export const firebaseConfig = Object.freeze({
  apiKey: "AIzaSyA3Kf_RwONSiAw0N_DLZOIrASASDa6gDs0",
  authDomain: "previa-natal-elves.firebaseapp.com",
  projectId: "previa-natal-elves",
  appId: "1:742364264210:web:2972bbaf8afaa25d3465cb",
});
export const hostedExpectedProjectId = "previa-natal-elves";
export const eventId = "preview-natal-isolado";
// Mantido apenas para que a cópia local continue autoexplicativa; modo hosted
// não conecta aos Emulators.
export const emulator = Object.freeze({ host: "127.0.0.1", authPort: 9099, firestorePort: 8080 });
