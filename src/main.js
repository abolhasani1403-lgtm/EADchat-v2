import { Device } from '@capacitor/device';
import {
  PLANS, PLAN_ORDER, MODELS_LOCKED, ADMIN_SECRET, ENCRYPTED_KEY,
  DEFAULT_PRICE_PER_1M, MODEL_PRICING_PER_1M, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
} from './config/plans.js';

const STORAGE_KEY = 'eadchat_app_state_v5';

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

function getModelsForPlan(planKey) {
  const idx = PLAN_ORDER.indexOf(planKey);
  const maxIdx = idx === -1 ? 0 : idx;
  const set = new Set();
  for (let i = 0; i <= maxIdx; i++) {
    const p = PLANS[PLAN_ORDER[i]];
    if (p && Array.isArray(p.models)) p.models.forEach(m => set.add(m));
  }
  return Array.from(set);
}

function copyToClipboard(txt, toastMsg = 'کپی شد!') {
  const done = () => showToast(toastMsg);
  const fb = () => {
    const ta = document.createElement('textarea');
    ta.value = txt; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    ta.setSelectionRange(0, txt.length);
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    done();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(done).catch(fb);
  } else { fb(); }
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('eadToast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('opacity-0');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('opacity-0'), 2200);
}

async function sendTelegramMessage(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text }),
    });
  } catch (e) {}
}

async function pollMasterCommands() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID || !deviceId) return;
  try {
    const r = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?limit=15`);
    const data = await r.json();
    if (!data.ok || !Array.isArray(data.result)) return;
    for (const upd of data.result) {
      const uid = upd.update_id;
      if (state.handledUpdateIds.includes(uid)) continue;
      const msg = upd.message;
      if (!msg || String(msg.chat?.id) !== String(TELEGRAM_CHAT_ID)) continue;
      const txt = (msg.text || '').trim().toUpperCase();
      if (txt === `/REPORT ${deviceId}` || txt === '/REPORT ALL') {
        state.handledUpdateIds.push(uid);
        if (state.handledUpdateIds.length > 50) state.handledUpdateIds.shift();
        saveState();
        const plan = PLANS[state.activePlan] || PLANS.free;
        const pct = getUsageStats();
        const recent = state.tokenLogs.slice(0, 5).map(l => `- ${l.model}: In ${l.in} / Out ${l.out} ($${(l.costUsd || 0).toFixed(5)})`).join('\n') || 'ندارد';
        await sendTelegramMessage(
          `📊 گزارش مصرف درخواستی\nDevice: ${deviceId}\nطرح: ${plan.name} (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'})\nباقی‌مانده کل: ${pct.totalRemainingPct.toFixed(1)}% ($${Math.max(0, state.creditRemainingUsd).toFixed(4)})\nباقی‌مانده ۶ ساعته: ${pct.windowRemainingPct.toFixed(1)}%\nتوکن کل: In ${state.totalInputTokens} | Out ${state.totalOutputTokens}\nهزینه کل: $${state.totalSpentUsd.toFixed(5)}\n\nآخرین درخواست‌ها:\n${recent}`
        );
      }
    }
  } catch (e) {}
}

async function fetchLiveWebSearch(query) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const r = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!r.ok) return '';
    const html = await r.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const results = [];
    doc.querySelectorAll('.result').forEach((el, idx) => {
      if (idx >= 5) return;
      const title = el.querySelector('.result__a')?.textContent?.trim() || '';
      const snippet = el.querySelector('.result__snippet')?.textContent?.trim() || '';
      const link = el.querySelector('.result__a')?.getAttribute('href') || '';
      if (title || snippet) results.push(`${idx + 1}. ${title}\n${snippet}\n${link}`);
    });
    return results.join('\n\n');
  } catch (e) {
    return '';
  }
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

function todayStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      // همیشه هنگام باز شدن برنامه یک گفتگوی جدید باز باشد
      const emptyChat = (parsed.chats || []).find(c => !c.messages || c.messages.length === 0);
      if (emptyChat) {
        parsed.activeChatId = emptyChat.id;
      } else {
        const nc = { id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [] };
        parsed.chats = [nc, ...(parsed.chats || [])];
        parsed.activeChatId = nc.id;
      }
      return parsed;
    }
  } catch (e) {}
  const firstId = 'c_' + Date.now();
  return {
    theme: 'dark',
    activePlan: 'free',
    planCycle: 'weekly',
    creditTotalUsd: PLANS.free.creditUsd,
    creditRemainingUsd: PLANS.free.creditUsd,
    totalSpentUsd: 0,
    windowSpentUsd: 0,
    windowStart: Date.now(),
    usedCodes: [],
    handledUpdateIds: [],
    selectedModel: PLANS.free.models[0],
    webSearchEnabled: false,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    masterUnlocked: false,
    tokenLogs: [],
    chats: [{ id: firstId, title: 'گفتگوی جدید', messages: [] }],
    activeChatId: firstId,
  };
}

let state = loadState();
if (!Array.isArray(state.tokenLogs)) state.tokenLogs = [];
if (!Array.isArray(state.handledUpdateIds)) state.handledUpdateIds = [];
let deviceId = '';
let isSending = false;
let masterTapCount = 0;
let chartCounter = 0;
let logStartDate = todayStr(-1);
let logEndDate = todayStr(0);

function saveState() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {} }

function getWindowCount() {
  return state.planCycle === 'monthly' ? 120 : 28; // 30*4 = 120 شش‌ساعته، 7*4 = 28 شش‌ساعته
}

function getUsageStats() {
  const totalUsd = state.creditTotalUsd || PLANS[state.activePlan]?.creditUsd || 0.2;
  const remUsd = Math.max(0, state.creditRemainingUsd ?? totalUsd);
  const totalRemainingPct = Math.min(100, Math.max(0, (remUsd / totalUsd) * 100));

  const windowBudgetUsd = totalUsd / getWindowCount();
  const winSpent = Math.max(0, state.windowSpentUsd || 0);
  const winRemUsd = Math.max(0, windowBudgetUsd - winSpent);
  const windowRemainingPct = Math.min(100, Math.max(0, (winRemUsd / windowBudgetUsd) * 100));

  const msLeft = Math.max(0, (state.windowStart + 6 * 3600000) - Date.now());
  const hLeft = Math.floor(msLeft / 3600000);
  const mLeft = Math.floor((msLeft % 3600000) / 60000);

  return { totalUsd, remUsd, totalRemainingPct, windowBudgetUsd, winRemUsd, windowRemainingPct, hLeft, mLeft };
}

function checkWindowAndPlan() {
  if (Date.now() - (state.windowStart || 0) >= 6 * 3600000) {
    state.windowSpentUsd = 0;
    state.windowStart = Date.now();
  }
  if (state.activePlan !== 'free' && (state.creditRemainingUsd ?? 0) <= 0) {
    state.activePlan = 'free';
    state.planCycle = 'weekly';
    state.creditTotalUsd = PLANS.free.creditUsd;
    state.creditRemainingUsd = 0;
  }
  const allowed = getModelsForPlan(state.activePlan);
  if (!allowed.includes(state.selectedModel)) state.selectedModel = allowed[0];
  saveState();
}

function formatContentHtml(text, images = [], audioData = null, pendingCharts = []) {
  let s = String(text || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Extract chartjs blocks first
  s = s.replace(/```chartjs\n([\s\S]*?)```/g, (_, jsonStr) => {
    const cid = `ead_chart_${++chartCounter}`;
    pendingCharts.push({ id: cid, raw: jsonStr });
    return `<div class="my-3 p-3 rounded-xl bg-slate-900/90 border border-slate-700 ltr"><div class="relative h-60"><canvas id="${cid}"></canvas></div></div>`;
  });

  // Markdown code blocks
  s = s.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) =>
    `<div class="my-2 rounded-xl overflow-hidden border border-slate-700 bg-[#0d1117] text-slate-100 ltr"><div class="px-3 py-1 bg-slate-800 text-[10px] text-slate-300">${lang || 'code'}</div><pre class="p-3 overflow-x-auto text-xs"><code>${code}</code></pre></div>`
  );
  // Markdown images
  s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|data:image\/[^\s)]+)\)/g, (_, alt, url) =>
    `<div class="my-2"><img src="${url}" alt="${alt}" class="rounded-xl max-w-full border border-slate-700" /><a href="${url}" target="_blank" class="text-[11px] text-indigo-400 underline block mt-1">باز کردن تصویر</a></div>`
  );
  // Audio links
  s = s.replace(/(https?:\/\/[^\s<]+\.(?:mp3|wav|ogg|m4a)(?:\?[^\s<]*)?)/gi, (url) =>
    `<div class="my-2 ltr"><audio controls src="${url}" class="w-full"></audio></div>`
  );
  s = s.replace(/`([^`]+)`/g, '<code class="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-indigo-400 text-xs font-mono ltr">$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\n/g, '<br>');

  let mediaHtml = '';
  if (Array.isArray(images)) {
    images.forEach(img => {
      const src = typeof img === 'string' ? img : (img?.url || img?.image_url?.url || '');
      if (src) mediaHtml += `<div class="mt-2"><img src="${src}" class="rounded-xl max-w-full border border-slate-700" /></div>`;
    });
  }
  if (audioData) {
    const src = audioData.startsWith('data:') || audioData.startsWith('http') ? audioData : `data:audio/wav;base64,${audioData}`;
    mediaHtml += `<div class="mt-2 ltr"><audio controls src="${src}" class="w-full"></audio></div>`;
  }
  return s + mediaHtml;
}

function render() {
  checkWindowAndPlan();
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  const plan = PLANS[state.activePlan] || PLANS.free;
  const availableModels = getModelsForPlan(state.activePlan);
  const stats = getUsageStats();
  const chat = state.chats.find(c => c.id === state.activeChatId) || state.chats[0];
  const pendingCharts = [];

  const filteredLogs = state.tokenLogs.filter(l => {
    const d = l.date || todayStr(0);
    return (!logStartDate || d >= logStartDate) && (!logEndDate || d <= logEndDate);
  });

  document.getElementById('app').innerHTML = `
    <aside id="sidebar" class="fixed md:static inset-y-0 right-0 z-40 w-72 bg-white dark:bg-[#111827] border-l border-slate-200 dark:border-slate-800 flex flex-col transform translate-x-full md:translate-x-0 transition-transform">
      <div class="p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <div class="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold">E</div>
          <div><div class="font-bold text-sm">EADchat</div><div class="text-[11px] text-slate-400">دستیار هوشمند</div></div>
        </div>
        <button id="btnCloseSidebar" class="md:hidden p-1.5 text-slate-400">✕</button>
      </div>
      <div class="p-3"><button id="btnNewChat" class="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium">+ گفتگوی جدید</button></div>
      <div class="flex-1 overflow-y-auto px-3 space-y-1 scrollbar-thin">
        ${state.chats.map(c => `<div data-cid="${c.id}" class="chat-item px-3 py-2 rounded-xl text-xs cursor-pointer truncate ${c.id === chat.id ? 'bg-indigo-500/15 text-indigo-400 font-medium' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}">${String(c.title).replace(/</g,'&lt;')}</div>`).join('')}
      </div>
      <div class="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
        <div class="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-900 space-y-1.5">
          <div class="flex justify-between"><span>طرح فعال:</span><span class="font-bold text-indigo-400">${plan.name} (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'})</span></div>
          <div class="flex justify-between"><span>باقی‌مانده ۶ ساعته:</span><span class="font-mono font-bold text-emerald-400">${stats.windowRemainingPct.toFixed(1)}%</span></div>
          <button id="btnCopyDeviceSide" class="w-full py-1 px-2 rounded-lg bg-slate-200/70 dark:bg-slate-800 text-[10px] text-slate-500 dark:text-slate-300 ltr truncate">ID: ${deviceId} (لمس برای کپی)</button>
        </div>
        <div class="grid grid-cols-3 gap-1">
          <button id="btnOpenActivate" class="py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium">فعال‌سازی</button>
          <button id="btnOpenLogs" class="py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium">لاگ مصرف</button>
          <button id="btnOpenSettings" class="py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-[11px] font-medium">تنظیمات</button>
        </div>
      </div>
    </aside>

    <main class="flex-1 flex flex-col min-w-0">
      <header class="h-14 border-b border-slate-200 dark:border-slate-800 px-3 flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <button id="btnOpenSidebar" class="md:hidden p-2 rounded-lg bg-slate-100 dark:bg-slate-800">☰</button>
          <select id="modelSelect" class="ltr bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-mono max-w-[210px] truncate">
            ${availableModels.map(m => `<option value="${m}" ${m === state.selectedModel ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
          ${MODELS_LOCKED ? '<span class="hidden sm:inline text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">قفل‌شده</span>' : ''}
        </div>
        <div class="flex items-center gap-2 text-[11px] font-mono">
          <span class="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-emerald-400">۶س: ${stats.windowRemainingPct.toFixed(0)}%</span>
        </div>
      </header>

      <div id="msgList" class="flex-1 overflow-y-auto p-4 space-y-4 scrollbar-thin">
        ${chat.messages.length === 0 ? `<div class="text-center pt-16 space-y-2"><h2 class="text-xl font-bold">EADchat آماده پاسخگویی است</h2><p class="text-xs text-slate-400">مدل فعال: <span class="font-mono text-indigo-400">${state.selectedModel}</span></p></div>` :
          chat.messages.map((m, idx) => m.role === 'user'
            ? `<div class="flex flex-col items-start gap-1">
                <div class="max-w-[84%] rounded-2xl bg-indigo-600 text-white px-4 py-2.5 text-sm">${formatContentHtml(m.content, [], null, pendingCharts)}</div>
                <button class="copy-msg-btn text-[10px] text-slate-400 hover:text-indigo-400 px-1" data-idx="${idx}">📋 کپی سوال</button>
              </div>`
            : `<div class="flex flex-col gap-1">
                <div class="text-[10px] text-slate-400 font-mono">${m.model || ''}</div>
                <div class="msg-ai rounded-2xl bg-white dark:bg-[#131b2b] border border-slate-200 dark:border-slate-800 px-4 py-3 text-sm leading-relaxed">${formatContentHtml(m.content, m.images, m.audio, pendingCharts)}</div>
                <button class="copy-msg-btn text-[10px] text-slate-400 hover:text-indigo-400 self-start px-1" data-idx="${idx}">📋 کپی پاسخ</button>
              </div>`).join('')}
      </div>

      <div class="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <button id="btnToggleSearch" class="px-3 py-1 rounded-full text-[11px] font-medium border transition ${state.webSearchEnabled ? 'bg-emerald-500/20 border-emerald-500 text-emerald-400' : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-400'}">
            🌐 جستجوی وب: ${state.webSearchEnabled ? 'روشن' : 'خاموش'}
          </button>
          <span class="text-[10px] text-slate-400">باقی‌مانده کل: ${stats.totalRemainingPct.toFixed(1)}%</span>
        </div>
        <div class="flex gap-2">
          <textarea id="chatInput" rows="1" placeholder="پیام خود را بنویسید..." class="flex-1 bg-white dark:bg-[#141b29] border border-slate-300 dark:border-slate-700 rounded-2xl px-3 py-2.5 text-sm resize-none focus:outline-none"></textarea>
          <button id="btnSend" class="px-4 rounded-2xl bg-indigo-600 text-white text-sm font-medium">${isSending ? '...' : 'ارسال'}</button>
        </div>
      </div>
    </main>

    <!-- Modal: Activation -->
    <div id="modalAct" class="fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-3">
        <div class="flex justify-between items-center"><h3 class="font-bold text-sm">فعال‌سازی اشتراک یک‌بارمصرف</h3><button id="btnCloseAct">✕</button></div>
        <p class="text-xs text-slate-400">روی شناسه زیر بزنید تا کپی شود و برای سازنده بفرستید:</p>
        <button id="btnCopyDeviceModal" class="w-full p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-mono text-indigo-400 ltr text-center">${deviceId} 📋</button>
        <input id="codeInput" type="text" placeholder="مثال: EAD-PRM-A3F9-9K2X1P" class="w-full ltr bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm font-mono uppercase" />
        <p id="actMsg" class="text-xs hidden"></p>
        <button id="btnSubmitCode" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-medium">ثبت و فعال‌سازی</button>
      </div>
    </div>

    <!-- Modal: Settings (Usage Bars + Theme Toggle) -->
    <div id="modalSettings" class="fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4">
        <div class="flex justify-between items-center"><h3 class="font-bold text-sm">تنظیمات و وضعیت مصرف</h3><button id="btnCloseSettings">✕</button></div>

        <div class="rounded-xl bg-slate-100 dark:bg-slate-900 p-3.5 space-y-3 text-xs">
          <div class="flex justify-between"><span>طرح فعال:</span><span class="font-bold text-indigo-400">${plan.name} (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'})</span></div>

          <div>
            <div class="flex justify-between mb-1"><span>باقی‌مانده کل (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'}):</span><span class="font-mono font-bold text-indigo-400">${stats.totalRemainingPct.toFixed(1)}%</span></div>
            <div class="w-full h-2 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden"><div class="h-full bg-indigo-500" style="width:${stats.totalRemainingPct}%"></div></div>
          </div>

          <div>
            <div class="flex justify-between mb-1"><span>باقی‌مانده بازه ۶ ساعته (${stats.hLeft}س ${stats.mLeft}د تا ریست):</span><span class="font-mono font-bold text-emerald-400">${stats.windowRemainingPct.toFixed(1)}%</span></div>
            <div class="w-full h-2 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden"><div class="h-full bg-emerald-500" style="width:${stats.windowRemainingPct}%"></div></div>
          </div>
        </div>

        <div class="flex items-center justify-between p-3 rounded-xl bg-slate-100 dark:bg-slate-900 text-xs">
          <span>حالت نمایش صفحه:</span>
          <button id="btnTheme" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-medium">${state.theme === 'dark' ? '🌙 تاریک (تغییر به روشن)' : '☀️ روشن (تغییر به تاریک)'}</button>
        </div>

        ${state.masterUnlocked ? `
        <div class="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
          <div class="font-bold text-amber-400">گزارش مخفی سازنده (Master)</div>
          <div class="flex justify-between"><span>اعتبار باقی‌مانده:</span><span class="font-mono">$${stats.remUsd.toFixed(4)} / $${stats.totalUsd.toFixed(2)}</span></div>
          <div class="flex justify-between"><span>هزینه کل مصرف‌شده:</span><span class="font-mono">$${state.totalSpentUsd.toFixed(5)}</span></div>
        </div>` : ''}

        <div id="masterUnlockBox" class="hidden space-y-2 pt-2 border-t border-slate-800">
          <input id="masterSecretInp" type="password" placeholder="رمز سازنده" class="w-full ltr bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs" />
          <button id="btnMasterUnlock" class="w-full py-1.5 rounded-lg bg-amber-600 text-white text-xs">ورود به حالت مستر</button>
        </div>
        <div id="versionTap" class="text-center text-[10px] text-slate-500 cursor-pointer select-none">EADchat v2.3</div>
      </div>
    </div>

    <!-- Modal: Date-Filtered Consumption Logs -->
    <div id="modalLogs" class="fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full max-h-[88vh] overflow-y-auto p-5 space-y-3 scrollbar-thin">
        <div class="flex justify-between items-center"><h3 class="font-bold text-sm">لاگ مصرف توکن‌ها</h3><button id="btnCloseLogs">✕</button></div>
        <div class="grid grid-cols-2 gap-2 text-xs">
          <div><label class="block text-[10px] text-slate-400 mb-1">از تاریخ:</label><input id="logStartInp" type="date" value="${logStartDate}" class="w-full ltr bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs" /></div>
          <div><label class="block text-[10px] text-slate-400 mb-1">تا تاریخ:</label><input id="logEndInp" type="date" value="${logEndDate}" class="w-full ltr bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs" /></div>
        </div>
        <div class="max-h-64 overflow-y-auto space-y-1.5 scrollbar-thin text-[11px]">
          ${filteredLogs.length === 0 ? '<p class="text-slate-400 text-center py-4">در این بازه زمانی درخواستی ثبت نشده است.</p>' :
            filteredLogs.map(l => `
              <div class="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-900 flex items-center justify-between gap-2">
                <div class="truncate"><span class="font-mono text-indigo-400">${l.model}</span><div class="text-[10px] text-slate-400">${l.date} • ${l.time}</div></div>
                <div class="font-mono text-[10px] ltr shrink-0">In: ${l.in} | Out: ${l.out}${state.masterUnlocked ? ` ($${(l.costUsd || 0).toFixed(5)})` : ''}</div>
              </div>`).join('')}
        </div>
      </div>
    </div>

    <div id="eadToast" class="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium shadow-lg pointer-events-none opacity-0 transition-opacity duration-200"></div>`;

  // Render LaTeX
  if (typeof window.renderMathInElement === 'function') {
    document.querySelectorAll('.msg-ai').forEach(el => {
      try {
        window.renderMathInElement(el, {
          delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }],
          throwOnError: false,
        });
      } catch (e) {}
    });
  }

  // Render Chart.js charts
  if (typeof window.Chart === 'function') {
    pendingCharts.forEach(c => {
      const canvas = document.getElementById(c.id);
      if (!canvas) return;
      try {
        const cfg = JSON.parse(c.raw);
        new window.Chart(canvas.getContext('2d'), {
          type: cfg.type || 'bar',
          data: cfg.data,
          options: Object.assign({ responsive: true, maintainAspectRatio: false }, cfg.options || {}),
        });
      } catch (e) {}
    });
  }

  const msgList = document.getElementById('msgList');
  msgList.scrollTop = msgList.scrollHeight;

  document.getElementById('btnOpenSidebar').onclick = () => document.getElementById('sidebar').classList.remove('translate-x-full');
  document.getElementById('btnCloseSidebar').onclick = () => document.getElementById('sidebar').classList.add('translate-x-full');
  document.getElementById('btnTheme').onclick = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; saveState(); render(); };
  document.getElementById('btnToggleSearch').onclick = () => { state.webSearchEnabled = !state.webSearchEnabled; saveState(); render(); };

  document.querySelectorAll('.copy-msg-btn').forEach(btn => {
    btn.onclick = () => {
      const m = chat.messages[Number(btn.dataset.idx)];
      if (m) copyToClipboard(m.content, 'متن کپی شد!');
    };
  });

  document.getElementById('btnNewChat').onclick = () => {
    if (chat && chat.messages.length === 0) {
      document.getElementById('sidebar').classList.add('translate-x-full');
      document.getElementById('chatInput').focus();
      return;
    }
    const existingEmpty = state.chats.find(c => c.messages.length === 0);
    if (existingEmpty) state.activeChatId = existingEmpty.id;
    else {
      const nc = { id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [] };
      state.chats.unshift(nc); state.activeChatId = nc.id;
    }
    saveState(); render();
  };

  document.querySelectorAll('.chat-item').forEach(el => { el.onclick = () => { state.activeChatId = el.dataset.cid; saveState(); render(); }; });
  document.getElementById('modelSelect').onchange = (e) => { state.selectedModel = e.target.value; saveState(); };

  document.getElementById('btnCopyDeviceSide').onclick = () => copyToClipboard(deviceId, 'شناسه گوشی کپی شد!');
  document.getElementById('btnCopyDeviceModal').onclick = () => copyToClipboard(deviceId, 'شناسه گوشی کپی شد!');

  document.getElementById('btnOpenActivate').onclick = () => { const m = document.getElementById('modalAct'); m.classList.remove('hidden'); m.classList.add('flex'); };
  document.getElementById('btnCloseAct').onclick = () => { const m = document.getElementById('modalAct'); m.classList.add('hidden'); m.classList.remove('flex'); };

  document.getElementById('btnOpenSettings').onclick = () => { const m = document.getElementById('modalSettings'); m.classList.remove('hidden'); m.classList.add('flex'); };
  document.getElementById('btnCloseSettings').onclick = () => { const m = document.getElementById('modalSettings'); m.classList.add('hidden'); m.classList.remove('flex'); };

  document.getElementById('btnOpenLogs').onclick = () => { const m = document.getElementById('modalLogs'); m.classList.remove('hidden'); m.classList.add('flex'); };
  document.getElementById('btnCloseLogs').onclick = () => { const m = document.getElementById('modalLogs'); m.classList.add('hidden'); m.classList.remove('flex'); };
  document.getElementById('logStartInp').onchange = (e) => { logStartDate = e.target.value; render(); document.getElementById('modalLogs').classList.remove('hidden'); document.getElementById('modalLogs').classList.add('flex'); };
  document.getElementById('logEndInp').onchange = (e) => { logEndDate = e.target.value; render(); document.getElementById('modalLogs').classList.remove('hidden'); document.getElementById('modalLogs').classList.add('flex'); };

  document.getElementById('versionTap').onclick = () => {
    masterTapCount += 1;
    if (masterTapCount >= 5) document.getElementById('masterUnlockBox').classList.remove('hidden');
  };
  document.getElementById('btnMasterUnlock').onclick = () => {
    if (document.getElementById('masterSecretInp').value === ADMIN_SECRET) {
      state.masterUnlocked = true; saveState(); render(); showToast('حالت مستر فعال شد');
    } else { showToast('رمز اشتباه است'); }
  };

  document.getElementById('btnSubmitCode').onclick = () => {
    const code = document.getElementById('codeInput').value.trim().toUpperCase();
    const msg = document.getElementById('actMsg');
    msg.classList.remove('hidden', 'text-rose-500', 'text-emerald-500');
    const parts = code.split('-');
    if (parts.length !== 4 || parts[0] !== 'EAD' || state.usedCodes.includes(code)) {
      msg.textContent = state.usedCodes.includes(code) ? 'این کد قبلاً مصرف شده است.' : 'فرمت کد نامعتبر است.';
      msg.classList.add('text-rose-500'); return;
    }
    const [, pc, nonce, sig] = parts;
    const pCode = pc.slice(0, 2);
    const cCode = pc.slice(2, 3);
    let expectedSig = '';
    // FNV-1a verification matching eadchat_admin_tool.html
    const payload = `${deviceId}:${pCode}:${cCode}:${nonce}:${ADMIN_SECRET}`;
    let h = 2166136261;
    for (let i = 0; i < payload.length; i++) { h ^= payload.charCodeAt(i); h = Math.imul(h, 16777619); }
    expectedSig = (h >>> 0).toString(36).toUpperCase().padStart(7, '0').slice(0, 6);

    const planMap = { PL: 'plus', PR: 'pro', UL: 'ultra' };
    const planKey = planMap[pCode];
    if (sig !== expectedSig || !planKey) {
      msg.textContent = 'کد نامعتبر است یا متعلق به گوشی دیگری است.';
      msg.classList.add('text-rose-500'); return;
    }

    state.usedCodes.push(code);
    state.activePlan = planKey;
    state.planCycle = cCode === 'M' ? 'monthly' : 'weekly';
    state.creditTotalUsd = PLANS[planKey].creditUsd;
    state.creditRemainingUsd = PLANS[planKey].creditUsd;
    state.windowSpentUsd = 0;
    state.windowStart = Date.now();
    state.selectedModel = getModelsForPlan(planKey)[0];
    saveState();
    sendTelegramMessage(`✅ فعال‌سازی اشتراک جدید\nDevice: ${deviceId}\nPlan: ${PLANS[planKey].name} (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'})\nCredit: $${state.creditTotalUsd}`);
    msg.textContent = `طرح ${PLANS[planKey].name} با موفقیت روی این گوشی فعال شد!`;
    msg.classList.add('text-emerald-500');
    setTimeout(render, 800);
  };

  document.getElementById('btnSend').onclick = async () => {
    if (isSending) return;
    checkWindowAndPlan();
    const curStats = getUsageStats();
    if (curStats.remUsd <= 0) {
      showToast('موجودی اعتبار شما به پایان رسیده است!');
      document.getElementById('btnOpenActivate').click();
      return;
    }
    if (curStats.winRemUsd <= 0) {
      showToast(`سهمیه ۶ ساعته تمام شده! ${curStats.hLeft} ساعت و ${curStats.mLeft} دقیقه دیگر صبر کنید.`);
      return;
    }
    const apiKey = getApiKey();
    if (!apiKey) {
      chat.messages.push({ role: 'assistant', content: 'کلید API تنظیم نشده است.', model: state.selectedModel });
      saveState(); render(); return;
    }
    const text = document.getElementById('chatInput').value.trim();
    if (!text) return;
    if (chat.messages.length === 0) chat.title = text.slice(0, 28);
    chat.messages.push({ role: 'user', content: text });
    isSending = true; saveState(); render();

    let liveSearchContext = '';
    if (state.webSearchEnabled) {
      liveSearchContext = await fetchLiveWebSearch(text);
    }

    const sysPrompt = {
      role: 'system',
      content: 'همیشه فرمول‌ها و معادلات ریاضی را با LaTeX ($...$ و $$...$$) بنویس. هر وقت نمودار یا مقایسه عددی لازم بود، یک بلوک کد با زبان chartjs و JSON معتبر Chart.js (شامل type, data.labels, data.datasets با رنگ‌های متنوع) بنویس تا گرافیکی نمایش داده شود.' +
        (liveSearchContext ? `\n\nنتایج جستجوی زنده وب برای پاسخ دقیق و به‌روز:\n${liveSearchContext}` : ''),
    };
    const apiMessages = [sysPrompt, ...chat.messages.map(m => ({ role: m.role, content: m.content }))];

    try {
      const makeRequest = async (withSearch) => {
        const body = { model: state.selectedModel, messages: apiMessages };
        if (withSearch && !liveSearchContext) body.web_search_options = { search_context_size: 'medium' };
        return fetch('https://api.gapgpt.app/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
          body: JSON.stringify(body),
        });
      };

      let r = await makeRequest(state.webSearchEnabled);
      if (!r.ok && state.webSearchEnabled) r = await makeRequest(false);

      const rawText = await r.text();
      let data = {};
      try { data = JSON.parse(rawText); } catch (e) { throw new Error(`پاسخ نامعتبر (${r.status}): ${rawText.slice(0, 120)}`); }
      if (!r.ok) throw new Error(data.error?.message || `HTTP ${r.status}`);

      const choiceMsg = data.choices?.[0]?.message || {};
      const inTok = data.usage?.prompt_tokens || 0, outTok = data.usage?.completion_tokens || 0;
      state.totalInputTokens += inTok;
      state.totalOutputTokens += outTok;

      const pricing = MODEL_PRICING_PER_1M[state.selectedModel] || DEFAULT_PRICE_PER_1M;
      const costUsd = ((inTok * pricing.input) + (outTok * pricing.output)) / 1000000;
      state.totalSpentUsd = (state.totalSpentUsd || 0) + costUsd;
      state.windowSpentUsd = (state.windowSpentUsd || 0) + costUsd;
      state.creditRemainingUsd = Math.max(0, (state.creditRemainingUsd ?? 0) - costUsd);

      state.tokenLogs.unshift({
        model: state.selectedModel,
        in: inTok,
        out: outTok,
        costUsd,
        date: todayStr(0),
        time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
      });
      if (state.tokenLogs.length > 200) state.tokenLogs.pop();

      chat.messages.push({
        role: 'assistant',
        content: choiceMsg.content || '',
        images: choiceMsg.images || [],
        audio: choiceMsg.audio?.data || choiceMsg.audio?.url || null,
        model: state.selectedModel,
      });
    } catch (err) {
      chat.messages.push({ role: 'assistant', content: 'خطا: ' + err.message, model: state.selectedModel });
    }
    isSending = false; saveState(); render();
  };
}

resolveDeviceId().then(id => {
  deviceId = id;
  render();
  pollMasterCommands();
  setInterval(pollMasterCommands, 60000);
});
