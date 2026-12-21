// Firebase web app config. This is NOT secret: it only identifies the project.
// Access is controlled by database.rules.json.
export const firebaseConfig = {
  apiKey: "AIzaSyDsZO9p0F2SvdSRsAF9l0jqkZ5N5wkKKRo",
  authDomain: "secret-santa-fa635.firebaseapp.com",
  databaseURL: "https://secret-santa-fa635-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "secret-santa-fa635",
  appId: "1:1045524757783:web:314e192c0e40d085d04b52",
};

// Emulators are used only on localhost with ?emulator=1 (e.g. http://localhost:5500/?emulator=1).
export const USE_EMULATORS =
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  new URLSearchParams(location.search).get("emulator") === "1";

const emulatorConfig = {
  apiKey: "demo",
  authDomain: "demo-secret-santa.firebaseapp.com",
  databaseURL: "https://demo-secret-santa-default-rtdb.firebaseio.com",
  projectId: "demo-secret-santa",
  appId: "demo",
};

export const activeConfig = USE_EMULATORS ? emulatorConfig : firebaseConfig;
export const isConfigured = USE_EMULATORS || !JSON.stringify(firebaseConfig).includes("YOUR_");
