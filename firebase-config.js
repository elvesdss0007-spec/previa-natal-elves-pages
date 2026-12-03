// Configuração Web pública do projeto separado da prévia; não é uma credencial secreta.
// Sem SDK importado nesta página: configuração não inicia tráfego para Firebase.
export const deploymentMode = "hosted";
export const hostedConnectionEnabled = false; // FAIL-CLOSED: permanecer fechado.
export const hostedExpectedProjectId = "previa-natal-elves";
export const eventId = "preview-natal-isolado";
export const firebaseConfig = Object.freeze({
  apiKey: "AIzaSyA3Kf_RwONSiAw0N_DLZOIrASASDa6gDs0",
  authDomain: "previa-natal-elves.firebaseapp.com",
  projectId: "previa-natal-elves",
  appId: "1:742364264210:web:2972bbaf8afaa25d3465cb"
});
