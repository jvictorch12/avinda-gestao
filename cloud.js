import { auth, db } from "./firebase-config.js?v=2";
import {
  signInWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, doc, getDocs, getDoc, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { SHEET_URL } from "./planilha-config.js?v=2";

const LOCAL_KEY = 'avina_gestao_2026_12m_v6';           // NUNCA trocar esta chave
const COLS = { produtos: 'products', vendas: 'sales', gastos: 'expenses' };

let uid = null;
let pending = 0;
let failed = false;
let last = { produtos: new Map(), vendas: new Map(), gastos: new Map(), goal: null, orderCounter: 0 };

// Estado da planilha espelho
const DIRTY_KEY = 'avina_sheet_dirty';
const SYNCED_KEY = 'avina_sheet_synced_once';
let currentState = null;
let sheetState = SHEET_URL ? (localStorage.getItem(DIRTY_KEY) === '1' ? 'pendente' : 'ok') : 'off';
let sheetTimer = null, sheetBusy = false, sheetAgain = false, dirtyVersion = 0;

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

const sheetBtn = document.createElement('button');
sheetBtn.type = 'button';
sheetBtn.textContent = '📊 Atualizar planilha';
sheetBtn.style.cssText = 'position:fixed;left:8px;bottom:112px;z-index:45;padding:4px 10px;border-radius:999px;border:1px solid #b79f7b;background:#352B28;font-size:10px;font-weight:700;color:#fff;font-family:inherit;display:none';
sheetBtn.onclick = () => { if (!navigator.onLine) { alert('Sem internet. A planilha será atualizada quando a conexão voltar.'); return; } markDirty(0); };
document.body.appendChild(sheetBtn);

function setStatus() {
  if (!uid) { pill.style.display = 'none'; sheetBtn.style.display = 'none'; return; }
  pill.style.display = 'block';
  sheetBtn.style.display = SHEET_URL ? 'block' : 'none';
  let t;
  if (failed) t = '⚠ Erro ao sincronizar (toque para sair)';
  else if (!navigator.onLine) t = `☁ Sem internet • salvo no aparelho${pending ? ` (${pending} pendente)` : ''}`;
  else t = pending ? `☁ Sincronizando (${pending})…` : '☁ Sincronizado';
  if (sheetState === 'ok') t += ' • 📊 planilha ok';
  else if (sheetState === 'syncing') t += ' • 📊 enviando…';
  else if (sheetState === 'pendente') t += ' • 📊 planilha desatualizada';
  pill.textContent = t;
}
window.addEventListener('online', () => { setStatus(); if (localStorage.getItem(DIRTY_KEY) === '1') scheduleSheet(2000); });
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
  last = { produtos: new Map(), vendas: new Map(), gastos: new Map(), goal: null, orderCounter: 0 };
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
  if (cfg.exists()) {
    s.goal = cfg.data().goal || 2000; last.goal = s.goal;
    s.orderCounter = cfg.data().orderCounter || 0; last.orderCounter = s.orderCounter;
    hasCfg = true;
  }

  s.sales.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.orderCode || '').localeCompare(a.orderCode || ''));
  s.expenses.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { s, empty: !hasCfg && !s.products.length && !s.sales.length && !s.expenses.length };
}

/* ---------- Gravação por diferença (só envia o que mudou) ---------- */
function save(state) {
  if (!uid || !state) return;
  currentState = state;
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
  const oc = Number(state.orderCounter) || 0;
  if (last.goal !== state.goal || last.orderCounter !== oc) {
    last.goal = state.goal; last.orderCounter = oc;
    ops.push(b => b.set(doc(db, 'users', uid, 'config', 'geral'), { goal: Number(state.goal) || 2000, orderCounter: oc }, { merge: true }));
  }

  if (ops.length) markDirty();                          // só mexe na planilha quando algo mudou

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

/* ---------- Planilha espelho (Google Sheets) ---------- */
function markDirty(delay = 3000) {
  if (!SHEET_URL) return;
  dirtyVersion++;
  localStorage.setItem(DIRTY_KEY, '1');
  sheetState = 'pendente'; setStatus();
  scheduleSheet(delay);
}
function scheduleSheet(ms) {
  if (!SHEET_URL || !uid) return;
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(syncSheet, ms);
}
async function syncSheet() {
  if (!SHEET_URL || !uid || !currentState) return;
  if (sheetBusy) { sheetAgain = true; return; }
  if (!navigator.onLine) { sheetState = 'pendente'; setStatus(); return; }
  sheetBusy = true; sheetState = 'syncing'; setStatus();
  const versao = dirtyVersion;
  let ok = false;
  try {
    const token = await auth.currentUser.getIdToken();
    const st = currentState;
    const data = {
      goal: st.goal,
      products: st.products.map(({ photo, ...p }) => p),   // fotos não vão para a planilha
      sales: st.sales,
      expenses: st.expenses
    };
    const r = await fetch(SHEET_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token, action: 'sync', data })
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'falha');
    ok = true;
    localStorage.setItem(SYNCED_KEY, '1');
    if (versao === dirtyVersion) localStorage.removeItem(DIRTY_KEY);
  } catch (err) {
    console.error('Erro ao atualizar planilha:', err);
  }
  sheetBusy = false;
  sheetState = localStorage.getItem(DIRTY_KEY) === '1' ? 'pendente' : 'ok';
  setStatus();
  if (!ok) scheduleSheet(60000);                      // tenta de novo em 1 minuto
  else if (sheetAgain) { sheetAgain = false; scheduleSheet(1000); }
}

/* ---------- Sessão ---------- */
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    uid = null; window.avinaCloud = null; currentState = null; clearTimeout(sheetTimer);
    overlay.style.display = 'flex'; setStatus();
    return;
  }
  uid = user.uid;
  try {
    let { s, empty } = await loadAll();
    let importar = false;

    if (empty) {
      let local = null;
      try { local = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null'); } catch (e) { /* ignora */ }
      const ehExemplo = local && (local.sales || []).some(x => /^s_2026_\d{2}_\d+$/.test(String(x.id)));   // dados fictícios de versões antigas
      const temDados = local && !ehExemplo && ((local.products || []).length || (local.sales || []).length || (local.expenses || []).length);
      if (temDados && confirm('Sua nuvem está vazia.\n\nImportar os dados que estão neste aparelho?\n\nOK = importar\nCancelar = começar do zero')) {
        s = local; importar = true;
      }
    }

    window.setAppState(s);          // entrega os dados ao app
    window.avinaCloud = { save, logout: () => signOut(auth) };
    overlay.style.display = 'none';
    currentState = s;
    setStatus();
    if (importar) save(s);
    else if (SHEET_URL && (localStorage.getItem(DIRTY_KEY) === '1' || !localStorage.getItem(SYNCED_KEY))) markDirty(3000);          // 'last' está vazio, então tudo sobe de uma vez
  } catch (err) {
    console.error(err);
    alert('Não foi possível carregar os dados da nuvem. Verifique a internet e as regras do Firestore.');
    signOut(auth);
  }
});
