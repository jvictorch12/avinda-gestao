import { auth, db } from "./firebase-config.js";
import {
  signInWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, doc, getDocs, getDoc, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const LOCAL_KEY = 'avina_gestao_2026_12m_v6';           // NUNCA trocar esta chave
const COLS = { produtos: 'products', vendas: 'sales', gastos: 'expenses' };

let uid = null;
let pending = 0;
let failed = false;
let last = { produtos: new Map(), vendas: new Map(), gastos: new Map(), goal: null };

/* ---------- UI: tela de login + selo de status ---------- */
const overlay = document.createElement('div');
overlay.style.cssText = 'position:fixed;inset:0;z-index:100;background:#352B28;display:flex;align-items:center;justify-content:center;padding:24px;font-family:"Plus Jakarta Sans",system-ui,sans-serif';
overlay.innerHTML = `
  <form id="av-login" style="width:100%;max-width:340px;background:#f5f2ed;border-radius:24px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.4)">
    <div style="font-family:'Cormorant Garamond',Georgia,serif;font-size:44px;font-weight:700;color:#352B28;text-align:center;line-height:1">avina</div>
    <p style="text-align:center;font-size:12px;color:#856f56;margin:6px 0 18px">Gestão de Semijoias</p>
    <input id="av-email" type="email" required autocomplete="username" placeholder="E-mail"
      style="width:100%;padding:12px;border-radius:12px;border:1px solid #c6bdae;margin-bottom:10px;font-size:14px;background:#fff" />
    <input id="av-pass" type="password" required autocomplete="current-password" placeholder="Senha"
      style="width:100%;padding:12px;border-radius:12px;border:1px solid #c6bdae;margin-bottom:10px;font-size:14px;background:#fff" />
    <p id="av-msg" style="min-height:16px;font-size:12px;color:#b91c1c;margin:0 0 8px"></p>
    <button id="av-btn" type="submit" style="width:100%;padding:13px;border-radius:14px;border:0;background:#352B28;color:#fff;font-weight:800;font-size:14px">Entrar</button>
  </form>`;
document.body.appendChild(overlay);

const pill = document.createElement('button');
pill.type = 'button';
pill.style.cssText = 'position:fixed;left:8px;bottom:84px;z-index:45;padding:4px 10px;border-radius:999px;border:1px solid #c6bdae;background:#fff;font-size:10px;font-weight:700;color:#352B28;font-family:inherit;display:none';
pill.onclick = () => { if (confirm('Sair da conta neste aparelho?')) signOut(auth); };
document.body.appendChild(pill);

function setStatus() {
  if (!uid) { pill.style.display = 'none'; return; }
  pill.style.display = 'block';
  if (failed) pill.textContent = '⚠ Erro ao sincronizar (toque para sair)';
  else if (!navigator.onLine) pill.textContent = `☁ Sem internet • salvo no aparelho${pending ? ` (${pending} pendente)` : ''}`;
  else pill.textContent = pending ? `☁ Sincronizando (${pending})…` : '☁ Sincronizado';
}
window.addEventListener('online', setStatus);
window.addEventListener('offline', setStatus);

/* ---------- Login ---------- */
document.getElementById('av-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('av-msg');
  const btn = document.getElementById('av-btn');
  msg.textContent = '';
  btn.disabled = true; btn.textContent = 'Entrando…';
  try {
    await signInWithEmailAndPassword(auth, document.getElementById('av-email').value.trim(), document.getElementById('av-pass').value);
  } catch (err) {
    const map = {
      'auth/invalid-credential': 'E-mail ou senha incorretos.',
      'auth/invalid-email': 'E-mail inválido.',
      'auth/too-many-requests': 'Muitas tentativas. Aguarde um pouco.',
      'auth/network-request-failed': 'Sem internet para o primeiro login.',
      'auth/unauthorized-domain': 'Domínio não autorizado no Firebase (Authentication > Configurações).'
    };
    msg.textContent = map[err.code] || 'Não foi possível entrar.';
  }
  btn.disabled = false; btn.textContent = 'Entrar';
});

/* ---------- Carga da nuvem ---------- */
async function loadAll() {
  const s = { goal: 2000, products: [], sales: [], expenses: [] };
  last = { produtos: new Map(), vendas: new Map(), gastos: new Map(), goal: null };
  let hasCfg = false;

  for (const [col, key] of Object.entries(COLS)) {
    const snap = await getDocs(collection(db, 'users', uid, col));
    snap.forEach(d => {
      const o = d.data();
      if (!o.id) o.id = d.id;
      s[key].push(o);
      last[col].set(o.id, JSON.stringify(o));
    });
  }
  const cfg = await getDoc(doc(db, 'users', uid, 'config', 'geral'));
  if (cfg.exists()) { s.goal = cfg.data().goal || 2000; last.goal = s.goal; hasCfg = true; }

  s.sales.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.orderCode || '').localeCompare(a.orderCode || ''));
  s.expenses.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { s, empty: !hasCfg && !s.products.length && !s.sales.length && !s.expenses.length };
}

/* ---------- Gravação por diferença (só envia o que mudou) ---------- */
function save(state) {
  if (!uid || !state) return;
  const ops = [];

  for (const [col, key] of Object.entries(COLS)) {
    const seen = new Set();
    for (const item of state[key]) {
      seen.add(item.id);
      const js = JSON.stringify(item);
      if (last[col].get(item.id) !== js) {
        last[col].set(item.id, js);
        ops.push(b => b.set(doc(db, 'users', uid, col, String(item.id)), JSON.parse(js)));
      }
    }
    for (const id of [...last[col].keys()]) {
      if (!seen.has(id)) {
        last[col].delete(id);
        ops.push(b => b.delete(doc(db, 'users', uid, col, String(id))));
      }
    }
  }
  if (last.goal !== state.goal) {
    last.goal = state.goal;
    ops.push(b => b.set(doc(db, 'users', uid, 'config', 'geral'), { goal: Number(state.goal) || 2000 }, { merge: true }));
  }

  for (let i = 0; i < ops.length; i += 400) {          // limite do Firestore: 500 por lote
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(fn => fn(batch));
    pending++; setStatus();
    // Sem await: offline o lote fica na fila local e sobe sozinho quando voltar a internet
    batch.commit()
      .then(() => { pending--; failed = false; setStatus(); })
      .catch(err => { pending--; failed = true; console.error('Erro ao sincronizar:', err); setStatus(); });
  }
}

/* ---------- Sessão ---------- */
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    uid = null; window.avinaCloud = null;
    overlay.style.display = 'flex'; setStatus();
    return;
  }
  uid = user.uid;
  try {
    let { s, empty } = await loadAll();
    let importar = false;

    if (empty) {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (raw && confirm('Sua nuvem está vazia.\n\nImportar os dados que estão neste aparelho?\n\nOK = importar (se forem só os dados de exemplo, escolha Cancelar)\nCancelar = começar do zero')) {
        try { s = JSON.parse(raw); importar = true; } catch (e) { /* mantém vazio */ }
      }
    }

    window.setAppState(s);          // entrega os dados ao app
    window.avinaCloud = { save, logout: () => signOut(auth) };
    overlay.style.display = 'none';
    setStatus();
    if (importar) save(s);          // 'last' está vazio, então tudo sobe de uma vez
  } catch (err) {
    console.error(err);
    alert('Não foi possível carregar os dados da nuvem. Verifique a internet e as regras do Firestore.');
    signOut(auth);
  }
});
