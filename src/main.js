import { Device } from '@capacitor/device';
import { PLANS, MODELS_LOCKED, ADMIN_SECRET, ENCRYPTED_KEY } from './config/plans.js';

const STORAGE_KEY = 'eadchat_app_state_v2';

function sha256(ascii) {
  function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
  const pow = Math.pow, max = pow(2, 32), words = [], len = ascii.length * 8;
  let hash = sha256.h || [], k = sha256.k || [], pc = k.length, comp = {}, i, j, res = '';
  for (let c = 2; pc < 64; c++) {
    if (!comp[c]) {
      for (i = 0; i < 313; i += c) comp[i] = c;
      hash[pc] = (pow(c, .5) * max) | 0; k[pc++] = (pow(c, 1 / 3) * max) | 0;
    }
  }
  sha256.h = hash; sha256.k = k; ascii += '\x80';
  while (ascii.length % 64 - 56) ascii += '\x00';
  for (i = 0; i < ascii.length; i++) { j = ascii.charCodeAt(i); words[i >> 2] |= j << ((3 - i) % 4) * 8; }
  words[words.length] = (len / max) | 0; words[words.length] = len;
  for (j = 0; j < words.length;) {
    const w = words.slice(j, j += 16), old = hash; hash = hash.slice(0, 8);
    for (i = 0; i < 64; i++) {
      const w15 = w[i - 15], w2 = w[i - 2], a = hash[0], e = hash[4];
      const t1 = hash[7] + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & hash[5]) ^ ((~e) & hash[6])) + k[i] + (w[i] = i < 16 ? w[i] : (w[i - 16] + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10))) | 0);
      const t2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash = [(t1 + t2) | 0].concat(hash); hash[4] = (hash[4] + t1) | 0;
    }
    for (i = 0; i < 8; i++) hash[i] = (hash[i] + old[i]) | 0;
  }
  for (i = 0; i < 8; i++) for (j = 3; j + 1; j--) { const b = (hash[i] >> (j * 8)) & 255; res += (b < 16 ? '0' : '') + b.toString(16); }
  return res;
}

function getApiKey() {
  if (!Array.isArray(ENCRYPTED_KEY) || ENCRYPTED_KEY.length === 0) return '';
  return ENCRYPTED_KEY.map((b, i) => String.fromCharCode(b ^ ADMIN_SECRET.charCodeAt(i % ADMIN_SECRET.length))).join('');
}

async function resolveDeviceId() {
  try {
    const info = await Device.getId();
    if (info?.identifier) return 'AND-' + info.identifier.slice(0, 8).toUpperCase();
  } catch (e) {}
  let saved = localStorage.getItem('eadchat_device_id');
  if (!saved) {
    saved = 'DEV-' + Math.random().toString(36).substring(2, 10).toUpperCase();
    localStorage.setItem('eadchat_device_id', saved);
  }
  return saved;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return {
    theme: 'dark',
    activePlan: 'free',
    planExpiresAt: null,
    usedCodes: [],
    quotaUsed: 0,
    quotaWindowStart: Date.now(),
    selectedModel: PLANS.free.models[0],
    totalInputTokens: 0,
    totalOutputTokens: 0,
    chats: [{ id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [] }],
    activeChatId: null,
  };
}

let state = loadState();
if (!state.activeChatId && state.chats.length) state.activeChatId = state.chats[0].id;
let deviceId = '';
let isSending = false;

function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
}

function checkQuota() {
  if (state.activePlan !== 'free' && state.planExpiresAt && Date.now() > state.planExpiresAt) {
    state.activePlan = 'free';
    state.planExpiresAt = null;
    state.quotaUsed = 0;
    state.quotaWindowStart = Date.now();
    state.selectedModel = PLANS.free.models[0];
  }
  const p = PLANS[state.activePlan] || PLANS.free;
  if (Date.now() - state.quotaWindowStart >= p.windowHours * 3600000) {
    state.quotaUsed = 0;
    state.quotaWindowStart = Date.now();
  }
  saveState();
}

function render() {
  checkQuota();
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  const plan = PLANS[state.activePlan] || PLANS.free;
  const remaining = Math.max(0, plan.limit - state.quotaUsed);
  const chat = state.chats.find(c => c.id === state.activeChatId) || state.chats[0];
  const totalTokens = state.totalInputTokens + state.totalOutputTokens;

  document.getElementById('app').innerHTML = `
    <aside id="sidebar" class="fixed md:static inset-y-0 right-0 z-40 w-72 bg-white dark:bg-[#111827] border-l border-slate-200 dark:border-slate-800 flex flex-col transform translate-x-full md:translate-x-0 transition-transform">
      <div class="p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <div class="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold">E</div>
          <div><div class="font-bold text-sm">EADchat</div><div class="text-[11px] text-slate-400">دستیار هوشمند</div></div>
        </div>
        <button id="btnCloseSidebar" class="md:hidden p-1.5 text-slate-400">✕</button>
      </div>
      <div class="p-3"><button id="btnNewChat" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-medium">+ گفتگوی جدید</button></div>
      <div class="flex-1 overflow-y-auto px-3 space-y-1 scrollbar-thin">
        ${state.chats.map(c => `<div data-cid="${c.id}" class="chat-item px-3 py-2 rounded-xl text-xs cursor-pointer truncate ${c.id === chat.id ? 'bg-indigo-500/15 text-indigo-400 font-medium' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}">${escapeHtml(c.title)}</div>`).join('')}
      </div>
      <div class="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
        <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-900 space-y-1.5">
          <div class="flex justify-between"><span>طرح فعال:</span><span class="font-bold text-indigo-400">${plan.name}</span></div>
          <div class="flex justify-between"><span>سهمیه:</span><span>${remaining} / ${plan.limit}</span></div>
          <div class="flex justify-between"><span>کل توکن‌ها:</span><span class="font-mono">${totalTokens.toLocaleString('en-US')}</span></div>
          <div class="text-[10px] text-slate-400 ltr truncate">Device ID: ${deviceId}</div>
        </div>
        <button id="btnOpenActivate" class="w-full py-2 rounded-lg bg-amber-600 text-white font-medium">فعال‌سازی کد اشتراک</button>
      </div>
    </aside>
    <main class="flex-1 flex flex-col min-w-0">
      <header class="h-14 border-b border-slate-200 dark:border-slate-800 px-3 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <button id="btnOpenSidebar" class="md:hidden p-2 rounded-lg bg-slate-100 dark:bg-slate-800">☰</button>
          <select id="modelSelect" class="ltr bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-mono">
            ${plan.models.map(m => `<option value="${m}" ${m === state.selectedModel ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
          ${MODELS_LOCKED ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">قفل‌شده</span>' : ''}
        </div>
        <button id="btnTheme" class="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">${state.theme === 'dark' ? '☀️' : '🌙'}</button>
      </header>
      <div id="msgList" class="flex-1 overflow-y-auto p-4 space-y-4 scrollbar-thin">
        ${chat.messages.length === 0 ? `<div class="text-center pt-16 space-y-2"><h2 class="text-xl font-bold">EADchat آماده پاسخگویی است</h2><p class="text-xs text-slate-400">مدل فعال: <span class="font-mono text-indigo-400">${state.selectedModel}</span></p></div>` :
          chat.messages.map(m => m.role === 'user'
            ? `<div class="flex justify-start"><div class="max-w-[82%] rounded-2xl bg-indigo-600 text-white px-4 py-2.5 text-sm">${escapeHtml(m.content)}</div></div>`
            : `<div class="flex flex-col gap-1"><div class="text-[10px] text-slate-400 font-mono">${m.model || ''} ${m.tokens ? `• ورودی: ${m.tokens.input} | خروجی: ${m.tokens.output}` : ''}</div><div class="rounded-2xl bg-white dark:bg-[#131b2b] border border-slate-200 dark:border-slate-800 px-4 py-3 text-sm leading-relaxed">${escapeHtml(m.content)}</div></div>`
          ).join('')}
      </div>
      <div class="p-3 border-t border-slate-200 dark:border-slate-800 flex gap-2">
        <textarea id="chatInput" rows="1" placeholder="پیام خود را بنویسید..." class="flex-1 bg-white dark:bg-[#141b29] border border-slate-300 dark:border-slate-700 rounded-2xl px-3 py-2.5 text-sm resize-none focus:outline-none"></textarea>
        <button id="btnSend" class="px-4 rounded-2xl bg-indigo-600 text-white text-sm font-medium">${isSending ? '...' : 'ارسال'}</button>
      </div>
    </main>
    <div id="modalAct" class="fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-3">
        <div class="flex justify-between items-center"><h3 class="font-bold text-sm">فعال‌سازی اشتراک یک‌بارمصرف</h3><button id="btnCloseAct">✕</button></div>
        <p class="text-xs text-slate-400">این شناسه را برای سازنده بفرستید تا کد اختصاصی گوشی شما صادر شود:</p>
        <div class="p-2.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-indigo-400 ltr text-center select-all">${deviceId}</div>
        <input id="codeInput" type="text" placeholder="مثال: PRO-1M-A3F9-7C81B4E2" class="w-full ltr bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm font-mono uppercase" />
        <p id="actMsg" class="text-xs hidden"></p>
        <button id="btnSubmitCode" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-medium">ثبت و فعال‌سازی</button>
      </div>
    </div>`;

  document.getElementById('btnOpenSidebar').onclick = () => document.getElementById('sidebar').classList.remove('translate-x-full');
  document.getElementById('btnCloseSidebar').onclick = () => document.getElementById('sidebar').classList.add('translate-x-full');
  document.getElementById('btnTheme').onclick = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; saveState(); render(); };
  document.getElementById('btnNewChat').onclick = () => { const nc = { id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [] }; state.chats.unshift(nc); state.activeChatId = nc.id; saveState(); render(); };
  document.querySelectorAll('.chat-item').forEach(el => { el.onclick = () => { state.activeChatId = el.dataset.cid; saveState(); render(); }; });
  document.getElementById('modelSelect').onchange = (e) => { state.selectedModel = e.target.value; saveState(); };
  document.getElementById('btnOpenActivate').onclick = () => { const m = document.getElementById('modalAct'); m.classList.remove('hidden'); m.classList.add('flex'); };
  document.getElementById('btnCloseAct').onclick = () => { const m = document.getElementById('modalAct'); m.classList.add('hidden'); m.classList.remove('flex'); };

  document.getElementById('btnSubmitCode').onclick = () => {
    const code = document.getElementById('codeInput').value.trim().toUpperCase();
    const msg = document.getElementById('actMsg');
    msg.classList.remove('hidden', 'text-rose-500', 'text-emerald-500');
    const parts = code.split('-');
    if (parts.length !== 4 || state.usedCodes.includes(code)) {
      msg.textContent = state.usedCodes.includes(code) ? 'این کد قبلاً مصرف شده است.' : 'فرمت کد نامعتبر است.';
      msg.classList.add('text-rose-500'); return;
    }
    const [planUpper, dur, nonce, sig] = parts;
    const expected = sha256(`${deviceId}|${planUpper}|${dur}|${nonce}|${ADMIN_SECRET}`).slice(0, 8).toUpperCase();
    const planKey = planUpper.toLowerCase();
    if (sig !== expected || !PLANS[planKey] || planKey === 'free') {
      msg.textContent = 'کد نامعتبر است یا متعلق به گوشی دیگری است.';
      msg.classList.add('text-rose-500'); return;
    }
    state.usedCodes.push(code);
    state.activePlan = planKey;
    state.planExpiresAt = Date.now() + (dur === '1W' ? 7 : 30) * 86400000;
    state.quotaUsed = 0; state.quotaWindowStart = Date.now();
    state.selectedModel = PLANS[planKey].models[0];
    saveState();
    msg.textContent = `طرح ${PLANS[planKey].name} با موفقیت روی این گوشی فعال شد!`;
    msg.classList.add('text-emerald-500');
    setTimeout(render, 800);
  };

  document.getElementById('btnSend').onclick = async () => {
    if (isSending) return;
    checkQuota();
    if (state.quotaUsed >= plan.limit) { document.getElementById('btnOpenActivate').click(); return; }
    const apiKey = getApiKey();
    if (!apiKey) {
      chat.messages.push({ role: 'assistant', content: 'کلید API در فایل src/config/plans.js تنظیم نشده است.', model: state.selectedModel });
      saveState(); render(); return;
    }
    const text = document.getElementById('chatInput').value.trim();
    if (!text) return;
    if (chat.messages.length === 0) chat.title = text.slice(0, 28);
    chat.messages.push({ role: 'user', content: text });
    isSending = true; saveState(); render();
    try {
      const r = await fetch('https://api.gapgpt.app/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify({ model: state.selectedModel, messages: chat.messages.map(m => ({ role: m.role, content: m.content })) }),
      });
      const rawText = await r.text();
      let data = {};
      try { data = JSON.parse(rawText); } catch (e) { throw new Error(`پاسخ نامعتبر (${r.status}): ${rawText.slice(0, 120)}`); }
      if (!r.ok) throw new Error(data.error?.message || `HTTP ${r.status}`);
      const inTok = data.usage?.prompt_tokens || 0, outTok = data.usage?.completion_tokens || 0;
      state.totalInputTokens += inTok; state.totalOutputTokens += outTok; state.quotaUsed += 1;
      chat.messages.push({ role: 'assistant', content: data.choices?.[0]?.message?.content || '', model: state.selectedModel, tokens: { input: inTok, output: outTok } });
    } catch (err) {
      chat.messages.push({ role: 'assistant', content: 'خطا: ' + err.message, model: state.selectedModel });
    }
    isSending = false; saveState(); render();
  };
}

resolveDeviceId().then(id => { deviceId = id; render(); });
