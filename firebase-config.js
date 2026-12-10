import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyA-bX-33wVJfJsDnJNjujZEuORAYYPAaBA",
  authDomain: "gestao-avina.firebaseapp.com",
  projectId: "gestao-avina",
  storageBucket: "gestao-avina.firebasestorage.app",
  messagingSenderId: "909740731825",
  appId: "1:909740731825:web:80aad3c1a4cffad5ade190"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Cache persistente: funciona offline e sincroniza sozinho quando a internet volta
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});
