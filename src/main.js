import { Device } from '@capacitor/device';
import {
  PLANS, PLAN_ORDER, DEFAULT_MODEL,
  ADMIN_SECRET, ENCRYPTED_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
  estimateBilledCostUsd,
} from './config/plans.js';

const STORAGE_KEY = 'eadchat_app_state_v6';
const LEGACY_STORAGE_KEY = 'eadchat_app_state_v5';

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

function getAllModelsWithTiers() {
  const list = [];
  PLAN_ORDER.forEach((pk) => {
    const p = PLANS[pk];
    if (!p) return;
    (p.models || []).forEach((m) => list.push({ model: m, planKey: pk, planName: p.name }));
  });
  return list;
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
  toastTimer = setTimeout(() => el.classList.add('opacity-0'), 2400);
}

let statusText = '';
let statusTimer = null;
function setStatus(msg, autoClearMs = 0) {
  statusText = msg || '';
  const el = document.getElementById('eadStatusBar');
  if (el) {
    el.textContent = statusText;
    el.classList.toggle('hidden', !statusText);
  }
  clearTimeout(statusTimer);
  if (statusText && autoClearMs > 0) {
    statusTimer = setTimeout(() => {
      statusText = '';
      const bar = document.getElementById('eadStatusBar');
      if (bar) { bar.textContent = ''; bar.classList.add('hidden'); }
    }, autoClearMs);
  }
}

async function extractPdfText(file) {
  try {
    if (!window.pdfjsLib) return '';
    const buf = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
    const maxPages = Math.min(pdf.numPages, 25);
    let out = '';
    for (let i = 1; i <= maxPages; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      const pageText = tc.items.map(it => it.str).join(' ').trim();
      if (pageText) out += `\n--- صفحه ${i} ---\n${pageText}`;
    }
    return out.trim().slice(0, 20000);
  } catch (e) {
    return '';
  }
}

async function sendTelegramMessage(text, replyMarkup = null) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return false;
  try {
    const payload = { chat_id: TELEGRAM_CHAT_ID, text };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const r = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return r.ok;
  } catch (e) {
    return false;
  }
}

async function answerCallbackQuery(callbackQueryId, text = '') {
  if (!TELEGRAM_BOT_TOKEN || !callbackQueryId) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    });
  } catch (e) {}
}

let activationPollingTimer = null;
async function pollTelegramUpdates() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID || !deviceId) return;
  try {
    const offsetParam = state.lastUpdateId ? `offset=${state.lastUpdateId + 1}` : 'offset=-15';
    const r = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?${offsetParam}&limit=20`);
    if (!r.ok) return;
    const data = await r.json();
    if (!data.ok || !Array.isArray(data.result)) return;

    let stateChanged = false;
    for (const upd of data.result) {
      const uid = upd.update_id;
      if (uid > (state.lastUpdateId || 0)) {
        state.lastUpdateId = uid;
        stateChanged = true;
      }
      if (state.handledUpdateIds.includes(uid)) continue;

      if (upd.callback_query) {
        const cb = upd.callback_query;
        const fromChatId = String(cb.message?.chat?.id || cb.from?.id || '');
        const cbData = String(cb.data || '');
        if (fromChatId === String(TELEGRAM_CHAT_ID) && cbData.startsWith('ACT:')) {
          const [, targetDev, planKey, cycle, amtStr] = cbData.split(':');
          if (targetDev === deviceId && PLANS[planKey]) {
            state.handledUpdateIds.push(uid);
            if (state.handledUpdateIds.length > 60) state.handledUpdateIds.shift();

            const minAmt = PLANS[planKey].minUsd || PLANS[planKey].creditUsd || 1;
            const parsedAmt = parseFloat(amtStr);
            const finalUsd = (!Number.isNaN(parsedAmt) && parsedAmt >= minAmt) ? parsedAmt : minAmt;

            state.isActivated = true;
            state.activePlan = planKey;
            state.planCycle = cycle === 'monthly' ? 'monthly' : 'weekly';
            state.creditTotalUsd = finalUsd;
            state.creditRemainingUsd = finalUsd;
            state.pendingActivation = false;
            state.selectedModel = getModelsForPlan(planKey)[0] || DEFAULT_MODEL;
            stateChanged = true;

            await answerCallbackQuery(cb.id, `طرح ${PLANS[planKey].name} ($${finalUsd.toFixed(2)}) فعال شد`);
            await sendTelegramMessage(
              `✅ اشتراک روی دستگاه فعال شد\nID: ${deviceId}\nطرح: ${PLANS[planKey].name} (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'})\nاعتبار: $${finalUsd.toFixed(2)}`
            );
            showToast(`طرح ${PLANS[planKey].name} با اعتبار $${finalUsd.toFixed(2)} فعال شد!`);
            const modalAct = document.getElementById('modalAct');
            if (modalAct) { modalAct.classList.add('hidden'); modalAct.classList.remove('flex'); }
          } else if (targetDev === deviceId && planKey === 'REJECT') {
            state.handledUpdateIds.push(uid);
            state.pendingActivation = false;
            stateChanged = true;
            await answerCallbackQuery(cb.id, 'درخواست رد شد');
            showToast('درخواست فعال‌سازی تایید نشد.');
          }
        }
        continue;
      }

      const msg = upd.message;
      if (!msg || String(msg.chat?.id) !== String(TELEGRAM_CHAT_ID)) continue;
      const txt = (msg.text || '').trim().toUpperCase();
      if (txt === `/REPORT ${deviceId}` || txt === '/REPORT ALL') {
        state.handledUpdateIds.push(uid);
        if (state.handledUpdateIds.length > 60) state.handledUpdateIds.shift();
        stateChanged = true;
        const plan = PLANS[state.activePlan] || PLANS.base;
        const pct = getUsageStats();
        const recent = state.tokenLogs.slice(0, 5).map(l => `- ${l.model}: In ${l.in} / Out ${l.out}`).join('\n') || 'ندارد';
        await sendTelegramMessage(
          `📊 گزارش مصرف\nID: ${deviceId}\nطرح: ${plan.name} (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'})\nباقی‌مانده: ${pct.totalRemainingPct.toFixed(1)}% ($${pct.remUsd.toFixed(3)})\nتوکن کل: In ${state.totalInputTokens} | Out ${state.totalOutputTokens}\n\nآخرین درخواست‌ها:\n${recent}`
        );
      }
    }
    if (stateChanged) {
      saveState();
      render();
    }
  } catch (e) {}
}

function startActivationPoller() {
  clearInterval(activationPollingTimer);
  const intervalMs = state.pendingActivation ? 5000 : 35000;
  activationPollingTimer = setInterval(pollTelegramUpdates, intervalMs);
}

function shouldAutoWebSearch(prompt) {
  const q = String(prompt || '').toLowerCase();
  const triggers = [
    'امروز', 'الان', 'قیمت', 'اخبار', 'خبر', 'آب و هوا', 'هواشناسی',
    'بورس', 'دلار', 'طلا', 'سکه', 'ارز', 'نتیجه بازی', 'جدیدترین', 'آخرین',
    '۲۰۲۵', '۲۰۲۶', '2025', '2026', 'today', 'latest', 'price', 'news', 'weather',
  ];
  return triggers.some(t => q.includes(t));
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
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.activePlan === 'free') parsed.activePlan = 'base';
      if (!PLANS[parsed.activePlan]) parsed.activePlan = 'base';
      if (typeof parsed.isActivated !== 'boolean') {
        parsed.isActivated = parsed.activePlan !== 'base';
      }
      if (!Array.isArray(parsed.projects)) parsed.projects = [];
      parsed.chats = (parsed.chats || []).filter(c => Array.isArray(c.messages) && c.messages.length > 0);
      const nc = { id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [], projectId: '', pinned: false, archived: false };
      parsed.chats = [nc, ...parsed.chats];
      parsed.activeChatId = nc.id;
      return parsed;
    }
  } catch (e) {}
  const firstId = 'c_' + Date.now();
  return {
    theme: 'dark',
    activePlan: 'base',
    planCycle: 'weekly',
    isActivated: false,
    pendingActivation: false,
    creditTotalUsd: PLANS.base.creditUsd,
    creditRemainingUsd: PLANS.base.creditUsd,
    totalSpentUsd: 0,
    handledUpdateIds: [],
    lastUpdateId: 0,
    selectedModel: DEFAULT_MODEL,
    webSearchMode: 'auto',
    totalInputTokens: 0,
    totalOutputTokens: 0,
    masterUnlocked: false,
    tokenLogs: [],
    projects: [],
    chats: [{ id: firstId, title: 'گفتگوی جدید', messages: [], projectId: '', pinned: false, archived: false }],
    activeChatId: firstId,
  };
}

let state = loadState();
if (!Array.isArray(state.tokenLogs)) state.tokenLogs = [];
if (!Array.isArray(state.handledUpdateIds)) state.handledUpdateIds = [];
if (!Array.isArray(state.projects)) state.projects = [];
if (!state.webSearchMode) state.webSearchMode = 'auto';

let deviceId = '';
let isSending = false;
let chartCounter = 0;
let logStartDate = todayStr(-1);
let logEndDate = todayStr(0);
let pendingAttachments = [];
let selectedReqPlan = 'plus';
let selectedReqCycle = 'weekly';
let selectedReqAmount = PLANS.plus.minUsd;
let chatSearchQuery = '';
let showProjectsSection = false;
let activeProjectFilter = '';
let showArchivedChats = false;
let openChatMenuId = '';
let showAttachToProjPicker = false;

function saveState() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {} }

function getUsageStats() {
  const totalUsd = Math.max(0.01, state.creditTotalUsd || PLANS[state.activePlan]?.creditUsd || 0.2);
  const remUsd = Math.max(0, state.creditRemainingUsd ?? totalUsd);
  const totalRemainingPct = Math.min(100, Math.max(0, (remUsd / totalUsd) * 100));
  return { totalUsd, remUsd, totalRemainingPct };
}

function checkPlanState() {
  if (state.activePlan !== 'base' && (state.creditRemainingUsd ?? 0) <= 0) {
    state.activePlan = 'base';
    state.planCycle = 'weekly';
    state.isActivated = false;
    state.creditTotalUsd = PLANS.base.creditUsd;
    state.creditRemainingUsd = 0;
  }
  if (!state.isActivated) {
    state.selectedModel = DEFAULT_MODEL;
  } else {
    const allowed = getModelsForPlan(state.activePlan);
    if (!allowed.includes(state.selectedModel)) state.selectedModel = allowed[0] || DEFAULT_MODEL;
  }
  saveState();
}

function renderCreditBarHtml(pct, colorClass = 'bg-indigo-500') {
  const clamped = Math.min(100, Math.max(0, pct));
  const empty = 100 - clamped;
  return `
    <div class="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex border border-slate-300/50 dark:border-slate-700/60">
      <div class="h-full ${colorClass} transition-all duration-300" style="width:${clamped.toFixed(1)}%"></div>
      <div class="h-full bg-transparent" style="width:${empty.toFixed(1)}%"></div>
    </div>`;
}

function formatContentHtml(text, images = [], audioData = null, pendingCharts = [], attachments = []) {
  let s = String(text || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const placeholders = [];
  const putPh = (html) => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `@@EAD_PH_${idx}@@`;
  };

  s = s.replace(/```chartjs\n([\s\S]*?)```/g, (_, jsonStr) => {
    const cid = `ead_chart_${++chartCounter}`;
    pendingCharts.push({ id: cid, raw: jsonStr });
    return putPh(`<div class="my-3 p-3 rounded-xl bg-white border border-slate-200 text-slate-900 shadow-sm ltr"><div class="relative h-60"><canvas id="${cid}"></canvas></div></div>`);
  });

  s = s.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) =>
    putPh(`<div class="my-2 rounded-xl overflow-hidden border border-slate-700 bg-[#0d1117] text-slate-100 ltr"><div class="px-3 py-1 bg-slate-800 text-[10px] text-slate-300">${lang || 'code'}</div><pre class="p-3 overflow-x-auto text-xs"><code>${code}</code></pre></div>`)
  );

  s = s.replace(/\$\$([\s\S]*?)\$\$/g, (m) => putPh(m));
  s = s.replace(/\\\[([\s\S]*?)\\\]/g, (m) => putPh(m));
  s = s.replace(/\\\(([\s\S]*?)\\\)/g, (m) => putPh(m));
  s = s.replace(/\$([^\n$]+?)\$/g, (m) => putPh(m));

  s = s.replace(/^\s*#{1,6}\s+(.+)$/gm, (_, heading) =>
    `<div class="font-bold text-indigo-600 dark:text-indigo-400 text-[15px] mt-3 mb-1">${heading.trim()}</div>`
  );
  s = s.replace(/^\s*[-*_]{3,}\s*$/gm, '<hr class="my-2 border-slate-300/40 dark:border-slate-700/60" />');
  s = s.replace(/^\s*[-*]\s+(.+)$/gm, '<div class="pr-3 relative"><span class="absolute right-0 text-indigo-500">•</span>$1</div>');

  s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|data:image\/[^\s)]+)\)/g, (_, alt, url) =>
    `<div class="my-2"><img src="${url}" alt="${alt}" class="rounded-xl max-w-full border border-slate-300 dark:border-slate-700" /><a href="${url}" target="_blank" rel="noopener noreferrer" class="text-[11px] text-indigo-500 underline block mt-1">باز کردن تصویر</a></div>`
  );
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
    `<a href="${url}" target="_blank" rel="noopener noreferrer" class="text-indigo-500 dark:text-indigo-400 hover:underline">${label}</a>`
  );
  s = s.replace(/(https?:\/\/[^\s<]+\.(?:mp3|wav|ogg|m4a)(?:\?[^\s<]*)?)/gi, (url) =>
    `<div class="my-2 ltr"><audio controls src="${url}" class="w-full"></audio></div>`
  );
  s = s.replace(/(^|[\s>])(https?:\/\/[^\s<]+)/g, (_, prefix, url) =>
    `${prefix}<a href="${url}" target="_blank" rel="noopener noreferrer" class="text-indigo-500 dark:text-indigo-400 hover:underline ltr inline-block break-all">${url}</a>`
  );
  s = s.replace(/`([^`]+)`/g, '<code class="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-indigo-500 dark:text-indigo-400 text-xs font-mono ltr">$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  s = s.replace(/\n/g, '<br>');

  s = s.replace(/@@EAD_PH_(\d+)@@/g, (_, idx) => placeholders[Number(idx)] || '');

  let mediaHtml = '';
  if (Array.isArray(attachments) && attachments.length > 0) {
    mediaHtml += `<div class="mt-2 flex flex-wrap gap-1.5">${attachments.map(a =>
      a.type === 'image'
        ? `<img src="${a.dataUrl}" class="w-20 h-20 object-cover rounded-lg border border-white/20" />`
        : `<span class="px-2 py-1 rounded-lg bg-black/20 text-[10px]">${a.type === 'pdf' ? '📕' : '📎'} ${String(a.name).replace(/</g, '&lt;')}</span>`
    ).join('')}</div>`;
  }
  if (Array.isArray(images)) {
    images.forEach(img => {
      const src = typeof img === 'string' ? img : (img?.url || img?.image_url?.url || '');
      if (src) mediaHtml += `<div class="mt-2"><img src="${src}" class="rounded-xl max-w-full border border-slate-300 dark:border-slate-700" /></div>`;
    });
  }
  if (audioData) {
    const src = audioData.startsWith('data:') || audioData.startsWith('http') ? audioData : `data:audio/wav;base64,${audioData}`;
    mediaHtml += `<div class="mt-2 ltr"><audio controls src="${src}" class="w-full"></audio></div>`;
  }
  return s + mediaHtml;
}

function exportChatAsPdf(chat) {
  if (!chat || chat.messages.length === 0) {
    showToast('گفتگویی برای خروجی PDF وجود ندارد.');
    return;
  }
  const canvases = document.querySelectorAll('#msgList canvas');
  const replaced = [];
  canvases.forEach((cv) => {
    try {
      const img = document.createElement('img');
      img.src = cv.toDataURL('image/png');
      img.className = 'w-full h-auto rounded-lg';
      cv.parentNode.insertBefore(img, cv);
      cv.style.display = 'none';
      replaced.push({ cv, img });
    } catch (e) {}
  });
  setTimeout(() => {
    window.print();
    replaced.forEach(({ cv, img }) => {
      img.remove();
      cv.style.display = '';
    });
  }, 150);
}

function renderChatRowHtml(c, activeId) {
  const menuOpen = openChatMenuId === c.id;
  return `
    <div class="relative flex items-center gap-1">
      <div data-cid="${c.id}" class="chat-item flex-1 px-3 py-2.5 rounded-xl text-xs cursor-pointer truncate flex items-center gap-1.5 ${c.id === activeId ? 'bg-indigo-500/15 text-indigo-500 dark:text-indigo-400 font-medium' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}">
        ${c.pinned ? '<span class="text-[10px]">📌</span>' : ''}
        <span class="truncate">${String(c.title).replace(/</g, '&lt;')}</span>
      </div>
      <button data-menu-cid="${c.id}" class="chat-menu-btn px-2 py-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-800 font-bold text-sm" title="گزینه‌ها">⋯</button>
      ${menuOpen ? `
        <div class="chat-action-menu absolute left-8 top-9 z-50 w-44 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl py-1 text-xs">
          <button data-act-type="pin" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-2">
            <span>📌</span><span>${c.pinned ? 'برداشتن پین' : 'پین کردن'}</span>
          </button>
          <button data-act-type="archive" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-2">
            <span>📦</span><span>${c.archived ? 'خروج از آرشیو' : 'آرشیو کردن'}</span>
          </button>
          ${state.projects.length > 0 ? `
            <div class="border-t border-slate-200 dark:border-slate-700 my-1 pt-1 px-3 text-[10px] text-slate-400">افزودن به پروژه:</div>
            ${state.projects.map(p => `
              <button data-act-type="proj" data-proj-id="${p.id}" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 truncate ${c.projectId === p.id ? 'text-indigo-400 font-bold' : ''}">📁 ${String(p.name).replace(/</g, '&lt;')}</button>
            `).join('')}
          ` : ''}
          <button data-act-type="delete" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-2 text-rose-500 hover:bg-rose-500/10 flex items-center gap-2 border-t border-slate-200 dark:border-slate-700 mt-1">
            <span>🗑</span><span>حذف گفتگو</span>
          </button>
        </div>` : ''}
    </div>`;
}

function render() {
  checkPlanState();
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  const plan = PLANS[state.activePlan] || PLANS.base;
  const availableModels = getModelsForPlan(state.activePlan);
  const allModels = getAllModelsWithTiers();
  const stats = getUsageStats();
  const chat = state.chats.find(c => c.id === state.activeChatId) || state.chats[0];
  const pendingCharts = [];

  const filteredLogs = state.tokenLogs.filter(l => {
    const d = l.date || todayStr(0);
    return (!logStartDate || d >= logStartDate) && (!logEndDate || d <= logEndDate);
  });

  const nonEmptyChats = state.chats.filter(c => Array.isArray(c.messages) && c.messages.length > 0);
  const visibleChats = nonEmptyChats.filter(c => {
    const matchSearch = !chatSearchQuery || String(c.title || '').toLowerCase().includes(chatSearchQuery.toLowerCase());
    const matchProj = !activeProjectFilter || c.projectId === activeProjectFilter;
    const matchArchive = showArchivedChats ? Boolean(c.archived) : !c.archived;
    return matchSearch && matchProj && matchArchive;
  });
  const pinnedChats = visibleChats.filter(c => c.pinned);
  const regularChats = visibleChats.filter(c => !c.pinned);
  const chatsOutsideProject = nonEmptyChats.filter(c => activeProjectFilter && c.projectId !== activeProjectFilter && !c.archived);

  const reqPlanObj = PLANS[selectedReqPlan] || PLANS.plus;
  const minUsd = reqPlanObj.minUsd || 1;
  if (selectedReqAmount < minUsd) selectedReqAmount = minUsd;
  const amountValid = !Number.isNaN(Number(selectedReqAmount)) && Number(selectedReqAmount) >= minUsd;

  const searchLabel = state.webSearchMode === 'auto' ? 'هوشمند' : (state.webSearchMode === 'on' ? 'روشن' : 'خاموش');
  const activeProjObj = state.projects.find(p => p.id === activeProjectFilter);
  const chatProjObj = state.projects.find(p => p.id === chat?.projectId);

  document.getElementById('app').innerHTML = `
    <div id="sidebarBackdrop" class="fixed inset-0 z-30 bg-black/50 hidden md:hidden"></div>

    <!-- منوی سه خط -->
    <aside id="sidebar" class="fixed md:static inset-y-0 right-0 z-40 w-72 bg-white dark:bg-[#111827] border-l border-slate-200 dark:border-slate-800 flex flex-col transform translate-x-full md:translate-x-0 transition-transform">
      <div class="p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <div class="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold shadow">E</div>
          <div><div class="font-bold text-sm">EADchat</div><div class="text-[11px] text-slate-400">منوی کاربری</div></div>
        </div>
        <button id="btnCloseSidebar" class="md:hidden p-1.5 text-slate-400">✕</button>
      </div>

      <div class="p-3 space-y-3 text-xs flex-1 overflow-y-auto scrollbar-thin">
        <button id="btnOpenActivate" class="w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-sm">⬆️ ارتقا طرح و فعال‌سازی</button>

        <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-900 space-y-2 border border-slate-200 dark:border-slate-800">
          <div class="flex justify-between items-center gap-1">
            <span class="font-bold text-indigo-500 dark:text-indigo-400 truncate">${plan.name} (${state.planCycle === 'monthly' ? 'ماهانه' : 'هفتگی'})</span>
            <span class="font-mono font-bold text-emerald-600 dark:text-emerald-400 shrink-0">${stats.totalRemainingPct.toFixed(1)}% ($${stats.remUsd.toFixed(2)})</span>
          </div>
          ${renderCreditBarHtml(stats.totalRemainingPct, 'bg-indigo-500')}
          <div class="flex justify-between text-[10px] text-slate-400">
            <span>میزان باقی‌مانده اعتبار</span>
            <span class="font-mono">$${stats.remUsd.toFixed(2)} / $${stats.totalUsd.toFixed(2)}</span>
          </div>
        </div>

        <button id="btnOpenLogs" class="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium">📊 لاگ مصرف</button>

        <div class="flex items-center justify-between p-3 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <span>حالت صفحه نمایش:</span>
          <button id="btnThemeSidebar" class="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-[11px] font-medium">${state.theme === 'dark' ? '🌙 تاریک' : '☀️ روشن'}</button>
        </div>
      </div>
    </aside>

    <!-- صفحه اصلی -->
    <main class="flex-1 flex flex-col min-w-0">
      <header class="h-14 border-b border-slate-200 dark:border-slate-800 px-2.5 sm:px-4 flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <button id="btnOpenSidebar" class="md:hidden p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-sm">☰</button>
          <button id="btnOpenModels" class="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-mono max-w-[155px] sm:max-w-[230px] truncate">
            <span class="truncate">${state.selectedModel}</span>
            <span class="text-[10px] text-slate-400">▾</span>
          </button>
          ${chatProjObj ? `<span class="hidden sm:inline text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-400 truncate max-w-[100px]">📁 ${String(chatProjObj.name).replace(/</g, '&lt;')}</span>` : ''}
        </div>
        <div class="flex items-center gap-1.5">
          <button id="btnHeaderNewChat" class="px-2.5 py-1.5 rounded-xl bg-indigo-600/15 hover:bg-indigo-600/25 text-indigo-500 dark:text-indigo-400 text-xs font-medium" title="گفتگوی جدید">+ جدید</button>
          <button id="btnExportPdf" class="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium" title="خروجی PDF از گفتگوی فعلی">📄 PDF</button>
          <button id="btnOpenSettingsHeader" class="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-sm" title="گفتگوها و پروژه‌ها">⚙️</button>
        </div>
      </header>

      <div id="eadStatusBar" class="hidden px-4 py-1.5 text-[11px] bg-indigo-500/10 text-indigo-500 dark:text-indigo-400 border-b border-indigo-500/20 text-center"></div>

      <div id="msgList" class="flex-1 overflow-y-auto p-4 space-y-4 scrollbar-thin">
        ${chat.messages.length === 0 ? `
          <div class="text-center pt-14 space-y-3 max-w-md mx-auto">
            <div class="w-12 h-12 mx-auto rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white text-xl font-bold shadow-lg">E</div>
            <h2 class="text-xl font-bold">EADchat آماده پاسخگویی است</h2>
            <p class="text-xs text-slate-400">مدل فعال: <span class="font-mono text-indigo-500 dark:text-indigo-400">${state.selectedModel}</span>${chatProjObj ? ` • پروژه: <span class="text-indigo-400">📁 ${String(chatProjObj.name).replace(/</g, '&lt;')}</span>` : ''}</p>
            ${!state.isActivated ? `<button id="btnBannerActivate" class="mt-2 px-4 py-2 rounded-xl bg-amber-600/20 border border-amber-500/40 text-amber-500 dark:text-amber-400 text-xs hover:bg-amber-600/30">🔓 ارتقا طرح و باز کردن تمام مدل‌ها</button>` : ''}
          </div>` :
          chat.messages.map((m, idx) => m.role === 'user'
            ? `<div class="flex flex-col items-start gap-1">
                <div class="max-w-[85%] rounded-2xl bg-indigo-600 text-white px-4 py-2.5 text-sm">${formatContentHtml(m.content, [], null, pendingCharts, m.attachments)}</div>
                <button class="copy-msg-btn no-print text-[10px] text-slate-400 hover:text-indigo-400 px-1" data-idx="${idx}">📋 کپی سوال</button>
              </div>`
            : `<div class="flex flex-col gap-1">
                <div class="text-[10px] text-slate-400 font-mono">${m.model || ''}</div>
                <div class="msg-ai rounded-2xl bg-white dark:bg-[#131b2b] border border-slate-200 dark:border-slate-800 px-4 py-3 text-sm leading-relaxed">${formatContentHtml(m.content, m.images, m.audio, pendingCharts)}</div>
                <button class="copy-msg-btn no-print text-[10px] text-slate-400 hover:text-indigo-400 self-start px-1" data-idx="${idx}">📋 کپی پاسخ</button>
              </div>`).join('')}
      </div>

      <div id="composerBar" class="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
        ${pendingAttachments.length > 0 ? `
          <div class="flex flex-wrap gap-2">
            ${pendingAttachments.map((att, i) => `
              <div class="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px]">
                ${att.type === 'image' ? `<img src="${att.dataUrl}" class="w-5 h-5 rounded object-cover" />` : `<span>${att.type === 'pdf' ? '📕' : '📄'}</span>`}
                <span class="max-w-[120px] truncate">${String(att.name).replace(/</g, '&lt;')}</span>
                <button data-rm-att="${i}" class="rm-att-btn text-rose-400 hover:text-rose-300 font-bold">✕</button>
              </div>`).join('')}
          </div>` : ''}
        <div class="flex items-center justify-between gap-2">
          <button id="btnToggleSearch" class="px-3 py-1 rounded-full text-[11px] font-medium border transition ${state.webSearchMode !== 'off' ? 'bg-emerald-500/20 border-emerald-500 text-emerald-600 dark:text-emerald-400' : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-400'}">
            🌐 جستجوی وب: ${searchLabel}
          </button>
        </div>
        <div class="flex gap-2 items-end">
          <input id="fileInput" type="file" accept="image/*,.pdf,application/pdf,.txt,.md,.json,.csv,.py,.js,.html,.css,.c,.cpp,.java" multiple class="hidden" />
          <button id="btnAttach" class="p-2.5 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-sm" title="پیوست تصویر، PDF یا فایل متنی">📎</button>
          <textarea id="chatInput" rows="1" placeholder="پیام خود را بنویسید..." class="flex-1 bg-white dark:bg-[#141b29] border border-slate-300 dark:border-slate-700 rounded-2xl px-3 py-2.5 text-sm resize-none focus:outline-none"></textarea>
          <button id="btnSend" class="px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium">${isSending ? '...' : 'ارسال'}</button>
        </div>
      </div>
    </main>

    <!-- Modal: Models Panel -->
    <div id="modalModels" class="modal-overlay fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-3">
        <div class="flex justify-between items-center"><h3 class="font-bold text-sm">انتخاب مدل هوش مصنوعی</h3><button id="btnCloseModels">✕</button></div>
        <div class="space-y-2 max-h-80 overflow-y-auto scrollbar-thin">
          ${allModels.map(item => {
            const unlocked = state.isActivated ? availableModels.includes(item.model) : (item.model === DEFAULT_MODEL);
            const active = item.model === state.selectedModel;
            return `
              <button data-model="${item.model}" data-unlocked="${unlocked ? '1' : '0'}" class="model-pick-btn w-full p-3 rounded-xl border text-right flex items-center justify-between transition ${active ? 'bg-indigo-600/15 border-indigo-500' : 'bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-indigo-500/50'}">
                <div>
                  <div class="font-mono text-xs font-bold ${active ? 'text-indigo-500 dark:text-indigo-400' : ''}">${item.model}</div>
                  <div class="text-[10px] text-slate-400 mt-0.5">سطح ${item.planName}</div>
                </div>
                <span class="text-xs">${unlocked ? (active ? '✅ فعال' : 'انتخاب') : '🔒 ارتقا'}</span>
              </button>`;
          }).join('')}
        </div>
      </div>
    </div>

    <!-- Modal: Telegram Activation -->
    <div id="modalAct" class="modal-overlay fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4">
        <div class="flex justify-between items-center"><h3 class="font-bold text-sm">فعال‌سازی و ارتقای طرح</h3><button id="btnCloseAct">✕</button></div>
        <p class="text-xs text-slate-400 leading-relaxed">طرح، دوره و مبلغ اعتبار دلاری را انتخاب کنید (می‌توانید بیشتر از حداقل هر طرح وارد کنید):</p>
        <div class="space-y-2">
          <label class="block text-[11px] text-slate-400">انتخاب طرح:</label>
          <div class="grid grid-cols-3 gap-2">
            ${['plus', 'pro', 'ultra'].map(pk => `
              <button data-req-plan="${pk}" class="req-plan-btn py-2 px-2 rounded-xl border text-xs font-medium flex flex-col items-center gap-0.5 ${selectedReqPlan === pk ? 'bg-indigo-600 text-white border-indigo-500' : 'bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-700'}">
                <span>${PLANS[pk].name}</span>
                <span class="text-[10px] opacity-80">حداقل $${PLANS[pk].minUsd}</span>
              </button>
            `).join('')}
          </div>
        </div>
        <div class="space-y-1.5">
          <label class="block text-[11px] text-slate-400">مبلغ اعتبار درخواستی (دلار - حداقل $${minUsd}):</label>
          <input id="reqAmountInp" type="number" step="0.5" min="${minUsd}" value="${selectedReqAmount}" class="w-full ltr bg-slate-100 dark:bg-slate-900 border ${amountValid ? 'border-slate-300 dark:border-slate-700' : 'border-rose-500'} rounded-xl px-3 py-2 text-sm font-mono focus:outline-none" />
          ${!amountValid ? `<p class="text-[11px] text-rose-500">حداقل مبلغ برای طرح ${reqPlanObj.name} معادل $${minUsd} دلار است.</p>` : ''}
        </div>
        <div class="space-y-2">
          <label class="block text-[11px] text-slate-400">دوره:</label>
          <div class="grid grid-cols-2 gap-2">
            <button data-req-cycle="weekly" class="req-cycle-btn py-2 rounded-xl border text-xs font-medium ${selectedReqCycle === 'weekly' ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-700'}">هفتگی</button>
            <button data-req-cycle="monthly" class="req-cycle-btn py-2 rounded-xl border text-xs font-medium ${selectedReqCycle === 'monthly' ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-700'}">ماهانه</button>
          </div>
        </div>
        ${state.pendingActivation ? `<div class="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-500 dark:text-amber-400 text-xs text-center">⏳ درخواست ارسال شده است؛ در انتظار تایید خودکار...</div>` : ''}
        <button id="btnRequestActivation" ${!amountValid ? 'disabled' : ''} class="w-full py-2.5 rounded-xl ${amountValid ? 'bg-indigo-600 hover:bg-indigo-500' : 'bg-slate-500 cursor-not-allowed'} text-white text-sm font-medium">📩 ارسال درخواست ($${Number(selectedReqAmount || 0).toFixed(2)})</button>
      </div>
    </div>

    <!-- Drawer: Settings (منوی تمام‌قد شبیه ChatGPT/Gemini) -->
    <div id="modalSettings" class="modal-overlay fixed inset-0 z-50 bg-black/50 hidden">
      <div class="fixed inset-y-0 left-0 w-[82%] max-w-sm bg-white dark:bg-[#111827] border-r border-slate-200 dark:border-slate-800 h-full flex flex-col shadow-2xl">
        <div class="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <span class="font-bold text-base">EADchat</span>
          <button id="btnCloseSettings" class="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>

        <div class="p-3 space-y-2 border-b border-slate-200 dark:border-slate-800">
          <input id="chatSearchInp" type="search" value="${String(chatSearchQuery).replace(/"/g, '&quot;')}" placeholder="🔍 جستجو در گفتگوها..." class="w-full bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs focus:outline-none" />

          <button id="btnSettingsNewChat" class="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium">
            <span>✏️</span>
            <span>${activeProjObj ? `گفتگوی جدید در «${String(activeProjObj.name).replace(/</g, '&lt;')}»` : 'گفتگوی جدید'}</span>
          </button>

          <button id="btnSettingsProjects" class="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-900 hover:bg-slate-200 dark:hover:bg-slate-800 text-sm font-medium">
            <span class="flex items-center gap-2.5"><span>📁</span><span>${activeProjObj ? `پروژه: ${String(activeProjObj.name).replace(/</g, '&lt;')}` : 'پروژه‌ها'}</span></span>
            <span class="text-xs text-slate-400">${showProjectsSection ? '▴' : '▾'}</span>
          </button>

          ${showProjectsSection ? `
            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2">
              <div class="flex gap-1.5">
                <input id="newProjectInp" type="text" placeholder="نام پروژه جدید..." class="flex-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none" />
                <button id="btnAddProject" class="px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs">+</button>
              </div>
              <div class="space-y-1 max-h-32 overflow-y-auto scrollbar-thin">
                <button data-proj-id="" class="proj-filter-btn w-full text-right px-2.5 py-1.5 rounded-lg text-xs ${!activeProjectFilter ? 'bg-indigo-500/15 text-indigo-500 dark:text-indigo-400 font-medium' : 'hover:bg-slate-200 dark:hover:bg-slate-800'}">همه گفتگوها</button>
                ${state.projects.map(p => `
                  <button data-proj-id="${p.id}" class="proj-filter-btn w-full text-right px-2.5 py-1.5 rounded-lg text-xs truncate flex items-center justify-between ${activeProjectFilter === p.id ? 'bg-indigo-500/15 text-indigo-500 dark:text-indigo-400 font-medium' : 'hover:bg-slate-200 dark:hover:bg-slate-800'}">
                    <span class="truncate">📁 ${String(p.name).replace(/</g, '&lt;')}</span>
                    <span class="text-[10px] opacity-60">${nonEmptyChats.filter(c => c.projectId === p.id && !c.archived).length}</span>
                  </button>
                `).join('')}
              </div>
            </div>` : ''}

          ${activeProjObj ? `
            <div class="flex items-center justify-between gap-2 pt-1">
              <button id="btnToggleAddExistingToProj" class="flex-1 py-1.5 px-2.5 rounded-lg bg-indigo-500/10 text-indigo-400 text-[11px] font-medium hover:bg-indigo-500/20">+ افزودن گفتگوی قبلی به پروژه</button>
              <button id="btnExitProject" class="py-1.5 px-2.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-[11px]">همه</button>
            </div>
            ${showAttachToProjPicker ? `
              <div class="p-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 max-h-32 overflow-y-auto space-y-1 scrollbar-thin">
                ${chatsOutsideProject.length === 0 ? '<div class="text-[11px] text-slate-400 text-center py-2">گفتگوی دیگری برای افزودن نیست</div>' :
                  chatsOutsideProject.map(c => `
                    <button data-assign-cid="${c.id}" class="assign-proj-btn w-full text-right px-2 py-1.5 rounded-lg text-[11px] hover:bg-indigo-500/15 truncate">+ ${String(c.title).replace(/</g, '&lt;')}</button>
                  `).join('')}
              </div>` : ''}
          ` : ''}
        </div>

        <div class="px-4 pt-3 pb-1 flex items-center justify-between text-[11px] font-medium text-slate-400">
          <span>${showArchivedChats ? 'آرشیو گفتگوها' : (activeProjObj ? `گفتگوهای پروژه ${String(activeProjObj.name).replace(/</g, '&lt;')}` : 'گفتگوهای قبل')}</span>
          <button id="btnToggleArchiveView" class="text-[10px] text-indigo-500 dark:text-indigo-400 hover:underline">${showArchivedChats ? 'بازگشت به گفتگوها' : '📦 آرشیو'}</button>
        </div>

        <div id="settingsChatList" class="flex-1 overflow-y-auto px-3 pb-6 space-y-1 scrollbar-thin">
          ${visibleChats.length === 0 ? '<div class="text-center text-xs text-slate-400 py-8">گفتگویی ثبت نشده است</div>' : `
            ${pinnedChats.length > 0 ? `<div class="px-2 py-1 text-[10px] text-slate-400">پین‌شده</div>${pinnedChats.map(c => renderChatRowHtml(c, chat.id)).join('')}` : ''}
            ${regularChats.length > 0 ? `${pinnedChats.length > 0 ? '<div class="px-2 pt-2 py-1 text-[10px] text-slate-400">گفتگوها</div>' : ''}${regularChats.map(c => renderChatRowHtml(c, chat.id)).join('')}` : ''}
          `}
        </div>
      </div>
    </div>

    <!-- Modal: Date-Filtered Consumption Logs -->
    <div id="modalLogs" class="modal-overlay fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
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
                <div class="truncate"><span class="font-mono text-indigo-500 dark:text-indigo-400">${l.model}</span><div class="text-[10px] text-slate-400">${l.date} • ${l.time}</div></div>
                <div class="font-mono text-[10px] ltr shrink-0">In: ${l.in} | Out: ${l.out}</div>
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
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '\\[', right: '\\]', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false },
          ],
          throwOnError: false,
        });
      } catch (e) {}
    });
  }

  // Render Chart.js روی پس‌زمینه سفید
  if (typeof window.Chart === 'function') {
    pendingCharts.forEach(c => {
      const canvas = document.getElementById(c.id);
      if (!canvas) return;
      try {
        const cfg = JSON.parse(c.raw);
        if ((cfg.type || 'line') === 'line' && cfg.data?.datasets) {
          cfg.data.datasets = cfg.data.datasets.map(ds => ({
            tension: 0.4,
            cubicInterpolationMode: 'monotone',
            ...ds,
          }));
        }
        const opts = Object.assign({ responsive: true, maintainAspectRatio: false }, cfg.options || {});
        opts.plugins = opts.plugins || {};
        opts.plugins.legend = Object.assign({ labels: { color: '#1e293b' } }, opts.plugins.legend || {});
        if (opts.plugins.title) {
          opts.plugins.title = Object.assign({ color: '#0f172a' }, opts.plugins.title);
        }
        if ((cfg.type || 'bar') !== 'pie' && (cfg.type || 'bar') !== 'doughnut') {
          opts.scales = opts.scales || {};
          opts.scales.x = Object.assign({ ticks: { color: '#334155' }, grid: { color: 'rgba(15,23,42,0.08)' } }, opts.scales.x || {});
          opts.scales.y = Object.assign({ ticks: { color: '#334155' }, grid: { color: 'rgba(15,23,42,0.08)' } }, opts.scales.y || {});
        }
        new window.Chart(canvas.getContext('2d'), {
          type: cfg.type || 'bar',
          data: cfg.data,
          options: opts,
        });
      } catch (e) {}
    });
  }

  const msgList = document.getElementById('msgList');
  msgList.scrollTop = msgList.scrollHeight;

  const openModal = (id) => {
    const m = document.getElementById(id);
    if (m) {
      m.classList.remove('hidden');
      if (id !== 'modalSettings') m.classList.add('flex');
    }
  };
  const closeModal = (id) => {
    const m = document.getElementById(id);
    if (m) {
      m.classList.add('hidden');
      m.classList.remove('flex');
    }
  };

  const openSidebar = () => {
    document.getElementById('sidebar').classList.remove('translate-x-full');
    document.getElementById('sidebarBackdrop').classList.remove('hidden');
  };
  const closeSidebar = () => {
    document.getElementById('sidebar').classList.add('translate-x-full');
    document.getElementById('sidebarBackdrop').classList.add('hidden');
  };

  document.getElementById('btnOpenSidebar').onclick = openSidebar;
  document.getElementById('btnCloseSidebar').onclick = closeSidebar;
  document.getElementById('sidebarBackdrop').onclick = closeSidebar;

  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.onclick = (e) => {
      if (e.target === overlay) {
        openChatMenuId = '';
        closeModal(overlay.id);
      }
    };
  });

  document.getElementById('btnThemeSidebar').onclick = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; saveState(); render(); };

  document.getElementById('btnToggleSearch').onclick = () => {
    const order = ['auto', 'on', 'off'];
    state.webSearchMode = order[(order.indexOf(state.webSearchMode) + 1) % order.length];
    saveState(); render();
  };

  document.querySelectorAll('.copy-msg-btn').forEach(btn => {
    btn.onclick = () => {
      const m = chat.messages[Number(btn.dataset.idx)];
      if (m) copyToClipboard(m.content, 'متن کپی شد!');
    };
  });

  const startNewChat = (forceProject = '') => {
    closeSidebar();
    closeModal('modalSettings');
    const targetProj = forceProject || activeProjectFilter || '';
    if (chat && chat.messages.length === 0) {
      chat.projectId = targetProj;
      saveState(); render();
      document.getElementById('chatInput').focus();
      return;
    }
    const existingEmpty = state.chats.find(c => c.messages.length === 0);
    if (existingEmpty) {
      existingEmpty.projectId = targetProj;
      state.activeChatId = existingEmpty.id;
    } else {
      const nc = { id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [], projectId: targetProj, pinned: false, archived: false };
      state.chats.unshift(nc); state.activeChatId = nc.id;
    }
    saveState(); render();
  };

  document.getElementById('btnHeaderNewChat').onclick = () => startNewChat('');
  document.getElementById('btnSettingsNewChat').onclick = () => startNewChat(activeProjectFilter);
  document.getElementById('btnExportPdf').onclick = () => exportChatAsPdf(chat);

  document.getElementById('btnSettingsProjects').onclick = () => {
    showProjectsSection = !showProjectsSection;
    render();
    openModal('modalSettings');
  };

  const btnAddProj = document.getElementById('btnAddProject');
  if (btnAddProj) {
    btnAddProj.onclick = () => {
      const name = document.getElementById('newProjectInp').value.trim();
      if (!name) return;
      const pid = 'p_' + Date.now();
      state.projects.unshift({ id: pid, name });
      activeProjectFilter = pid;
      showProjectsSection = false;
      saveState(); render(); openModal('modalSettings');
    };
  }
  document.querySelectorAll('.proj-filter-btn').forEach(btn => {
    btn.onclick = () => {
      activeProjectFilter = btn.dataset.projId || '';
      showAttachToProjPicker = false;
      render(); openModal('modalSettings');
    };
  });

  const btnExitProj = document.getElementById('btnExitProject');
  if (btnExitProj) {
    btnExitProj.onclick = () => {
      activeProjectFilter = '';
      showAttachToProjPicker = false;
      render(); openModal('modalSettings');
    };
  }
  const btnToggleAssign = document.getElementById('btnToggleAddExistingToProj');
  if (btnToggleAssign) {
    btnToggleAssign.onclick = () => {
      showAttachToProjPicker = !showAttachToProjPicker;
      render(); openModal('modalSettings');
    };
  }
  document.querySelectorAll('.assign-proj-btn').forEach(btn => {
    btn.onclick = () => {
      const target = state.chats.find(c => c.id === btn.dataset.assignCid);
      if (target && activeProjectFilter) {
        target.projectId = activeProjectFilter;
        showToast('گفتگو به پروژه اضافه شد');
        saveState(); render(); openModal('modalSettings');
      }
    };
  });

  document.getElementById('btnToggleArchiveView').onclick = () => {
    showArchivedChats = !showArchivedChats;
    openChatMenuId = '';
    render(); openModal('modalSettings');
  };

  document.getElementById('chatSearchInp').oninput = (e) => {
    chatSearchQuery = e.target.value;
    render();
    openModal('modalSettings');
    const inp = document.getElementById('chatSearchInp');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  };

  document.querySelectorAll('.chat-item').forEach(el => {
    el.onclick = () => {
      openChatMenuId = '';
      state.activeChatId = el.dataset.cid;
      saveState();
      closeModal('modalSettings');
      render();
    };
  });

  document.querySelectorAll('.chat-menu-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const cid = btn.dataset.menuCid;
      openChatMenuId = openChatMenuId === cid ? '' : cid;
      render(); openModal('modalSettings');
    };
  });

  document.querySelectorAll('.chat-act-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const actType = btn.dataset.actType;
      const cid = btn.dataset.actCid;
      const target = state.chats.find(c => c.id === cid);
      if (!target) return;

      if (actType === 'pin') {
        target.pinned = !target.pinned;
      } else if (actType === 'archive') {
        target.archived = !target.archived;
      } else if (actType === 'proj') {
        const pid = btn.dataset.projId;
        target.projectId = target.projectId === pid ? '' : pid;
        showToast('گفتگو به پروژه منتقل شد');
      } else if (actType === 'delete') {
        state.chats = state.chats.filter(c => c.id !== cid);
        if (state.chats.length === 0) {
          const nc = { id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [], projectId: '', pinned: false, archived: false };
          state.chats.push(nc);
        }
        if (state.activeChatId === cid) state.activeChatId = state.chats[0].id;
      }
      openChatMenuId = '';
      saveState(); render(); openModal('modalSettings');
    };
  });

  document.getElementById('btnOpenModels').onclick = () => openModal('modalModels');
  document.getElementById('btnCloseModels').onclick = () => closeModal('modalModels');
  document.querySelectorAll('.model-pick-btn').forEach(btn => {
    btn.onclick = () => {
      if (btn.dataset.unlocked !== '1') {
        closeModal('modalModels');
        openModal('modalAct');
        showToast('این مدل نیازمند فعال‌سازی یا ارتقای طرح است');
        return;
      }
      state.selectedModel = btn.dataset.model;
      saveState();
      closeModal('modalModels');
      render();
    };
  });

  document.getElementById('btnOpenActivate').onclick = () => { closeSidebar(); openModal('modalAct'); };
  const btnBannerAct = document.getElementById('btnBannerActivate');
  if (btnBannerAct) btnBannerAct.onclick = () => openModal('modalAct');
  document.getElementById('btnCloseAct').onclick = () => closeModal('modalAct');

  document.querySelectorAll('.req-plan-btn').forEach(btn => {
    btn.onclick = () => {
      selectedReqPlan = btn.dataset.reqPlan;
      selectedReqAmount = PLANS[selectedReqPlan]?.minUsd || 1;
      render(); openModal('modalAct');
    };
  });
  document.querySelectorAll('.req-cycle-btn').forEach(btn => {
    btn.onclick = () => { selectedReqCycle = btn.dataset.reqCycle; render(); openModal('modalAct'); };
  });
  document.getElementById('reqAmountInp').oninput = (e) => {
    selectedReqAmount = parseFloat(e.target.value);
    const btnReq = document.getElementById('btnRequestActivation');
    const valid = !Number.isNaN(selectedReqAmount) && selectedReqAmount >= minUsd;
    if (btnReq) {
      btnReq.disabled = !valid;
      btnReq.textContent = valid ? `📩 ارسال درخواست ($${selectedReqAmount.toFixed(2)})` : `حداقل $${minUsd} دلار`;
      btnReq.className = `w-full py-2.5 rounded-xl ${valid ? 'bg-indigo-600 hover:bg-indigo-500' : 'bg-slate-500 cursor-not-allowed'} text-white text-sm font-medium`;
    }
  };

  document.getElementById('btnRequestActivation').onclick = async () => {
    const amt = Number(selectedReqAmount);
    if (Number.isNaN(amt) || amt < minUsd) {
      showToast(`حداقل مبلغ برای این طرح $${minUsd} است`);
      return;
    }
    const reqPlan = PLANS[selectedReqPlan] || PLANS.plus;
    const cycleFa = selectedReqCycle === 'monthly' ? 'ماهانه' : 'هفتگی';
    const keyboard = {
      inline_keyboard: [
        [
          { text: `✅ تایید ${reqPlan.name} ($${amt.toFixed(2)} - ${cycleFa})`, callback_data: `ACT:${deviceId}:${selectedReqPlan}:${selectedReqCycle}:${amt.toFixed(2)}` },
        ],
        [
          { text: 'پلاس $1', callback_data: `ACT:${deviceId}:plus:weekly:1.00` },
          { text: 'پرو $2', callback_data: `ACT:${deviceId}:pro:weekly:2.00` },
          { text: 'اولترا $4', callback_data: `ACT:${deviceId}:ultra:weekly:4.00` },
        ],
        [
          { text: '❌ رد درخواست', callback_data: `ACT:${deviceId}:REJECT:${selectedReqCycle}:0` },
        ],
      ],
    };
    setStatus('در حال ارسال درخواست فعال‌سازی...');
    const ok = await sendTelegramMessage(
      `🔔 درخواست فعال‌سازی جدید\nID: ${deviceId}\nطرح درخواستی: ${reqPlan.name} (${cycleFa})\nمبلغ درخواستی: $${amt.toFixed(2)}`,
      keyboard
    );
    if (ok) {
      state.pendingActivation = true;
      saveState();
      startActivationPoller();
      setStatus('درخواست ارسال شد؛ منتظر تایید در تلگرام...', 5000);
      showToast('درخواست ارسال شد! منتظر تایید...');
      render();
      openModal('modalAct');
    } else {
      setStatus('خطا در ارسال درخواست. اتصال اینترنت را بررسی کنید.', 4000);
      showToast('ارسال ناموفق بود');
    }
  };

  document.getElementById('btnOpenSettingsHeader').onclick = () => openModal('modalSettings');
  document.getElementById('btnCloseSettings').onclick = () => { openChatMenuId = ''; closeModal('modalSettings'); };

  document.getElementById('btnOpenLogs').onclick = () => { closeSidebar(); openModal('modalLogs'); };
  document.getElementById('btnCloseLogs').onclick = () => closeModal('modalLogs');
  document.getElementById('logStartInp').onchange = (e) => { logStartDate = e.target.value; render(); openModal('modalLogs'); };
  document.getElementById('logEndInp').onchange = (e) => { logEndDate = e.target.value; render(); openModal('modalLogs'); };

  document.getElementById('btnAttach').onclick = () => document.getElementById('fileInput').click();
  document.getElementById('fileInput').onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        const dataUrl = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(file); });
        pendingAttachments.push({ name: file.name, type: 'image', dataUrl });
      } else if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        setStatus('📕 در حال خواندن فایل PDF...');
        const pdfText = await extractPdfText(file);
        setStatus('', 0);
        if (pdfText) {
          pendingAttachments.push({ name: file.name, type: 'pdf', textContent: pdfText });
        } else {
          showToast('متن قابل استخراج در PDF یافت نشد');
        }
      } else {
        const textContent = await file.text();
        pendingAttachments.push({ name: file.name, type: 'text', textContent: textContent.slice(0, 15000) });
      }
    }
    e.target.value = '';
    render();
  };
  document.querySelectorAll('.rm-att-btn').forEach(btn => {
    btn.onclick = () => { pendingAttachments.splice(Number(btn.dataset.rmAtt), 1); render(); };
  });

  document.getElementById('chatInput').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      document.getElementById('btnSend').click();
    }
  };

  document.getElementById('btnSend').onclick = async () => {
    if (isSending) return;
    checkPlanState();
    const curStats = getUsageStats();
    if (curStats.remUsd <= 0) {
      showToast('موجودی اعتبار شما به پایان رسیده است!');
      openModal('modalAct');
      return;
    }
    const apiKey = getApiKey();
    if (!apiKey) {
      chat.messages.push({ role: 'assistant', content: 'کلید API تنظیم نشده است.', model: state.selectedModel });
      saveState(); render(); return;
    }
    const text = document.getElementById('chatInput').value.trim();
    if (!text && pendingAttachments.length === 0) return;

    const usedAttachments = [...pendingAttachments];
    pendingAttachments = [];
    if (chat.messages.length === 0) chat.title = (text || usedAttachments[0]?.name || 'گفتگو').slice(0, 28);
    if (activeProjectFilter && !chat.projectId) chat.projectId = activeProjectFilter;
    chat.messages.push({ role: 'user', content: text, attachments: usedAttachments });
    isSending = true; saveState(); render();

    const doWebSearch = state.webSearchMode === 'on' || (state.webSearchMode === 'auto' && shouldAutoWebSearch(text));
    let liveSearchContext = '';
    if (doWebSearch && text) {
      setStatus('🌐 در حال جستجوی وب...');
      liveSearchContext = await fetchLiveWebSearch(text);
    }

    setStatus('در حال دریافت پاسخ...');
    const sysPrompt = {
      role: 'system',
      content: 'همیشه فرمول‌ها و معادلات ریاضی را با LaTeX ($...$ و $$...$$) بنویس. هر وقت نمودار یا مقایسه عددی لازم بود، یک بلوک کد با زبان chartjs و JSON معتبر Chart.js (شامل type, data.labels, data.datasets با رنگ‌های واضح روی پس‌زمینه سفید) بنویس تا گرافیکی نمایش داده شود.' +
        (liveSearchContext ? `\n\nنتایج جستجوی زنده وب برای پاسخ دقیق و به‌روز:\n${liveSearchContext}` : ''),
    };

    const apiMessages = [sysPrompt, ...chat.messages.map((m) => {
      if (m.role === 'user' && Array.isArray(m.attachments) && m.attachments.length > 0) {
        const parts = [];
        let combinedText = m.content || '';
        m.attachments.forEach((a) => {
          if (a.type === 'text' || a.type === 'pdf') {
            combinedText += `\n\n[فایل پیوست (${a.type === 'pdf' ? 'PDF' : 'متنی'}): ${a.name}]\n${a.textContent}`;
          }
        });
        if (combinedText.trim()) parts.push({ type: 'text', text: combinedText.trim() });
        m.attachments.forEach((a) => {
          if (a.type === 'image' && a.dataUrl) parts.push({ type: 'image_url', image_url: { url: a.dataUrl } });
        });
        return { role: 'user', content: parts.length > 0 ? parts : combinedText };
      }
      return { role: m.role, content: m.content };
    })];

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

      let r = await makeRequest(doWebSearch);
      if (!r.ok && doWebSearch) r = await makeRequest(false);

      const rawText = await r.text();
      let data = {};
      try { data = JSON.parse(rawText); } catch (e) { throw new Error(`پاسخ نامعتبر (${r.status}): ${rawText.slice(0, 120)}`); }
      if (!r.ok) throw new Error(data.error?.message || `HTTP ${r.status}`);

      const choiceMsg = data.choices?.[0]?.message || {};
      const inTok = data.usage?.prompt_tokens || 0, outTok = data.usage?.completion_tokens || 0;
      state.totalInputTokens += inTok;
      state.totalOutputTokens += outTok;

      const hasImages = Array.isArray(choiceMsg.images) && choiceMsg.images.length > 0;
      const hasAudio = Boolean(choiceMsg.audio?.data || choiceMsg.audio?.url);
      const kind = hasImages ? 'image' : (hasAudio ? 'audio' : 'text');

      const costUsd = estimateBilledCostUsd(state.selectedModel, inTok, outTok, kind, state.activePlan);
      state.totalSpentUsd = (state.totalSpentUsd || 0) + costUsd;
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
      setStatus('پاسخ دریافت شد', 2000);
    } catch (err) {
      chat.messages.push({ role: 'assistant', content: 'خطا: ' + err.message, model: state.selectedModel });
      setStatus('خطا در دریافت پاسخ', 3000);
    }
    isSending = false; saveState(); render();
  };
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && deviceId) pollTelegramUpdates();
});
window.addEventListener('focus', () => {
  if (deviceId) pollTelegramUpdates();
});

resolveDeviceId().then(id => {
  deviceId = id;
  render();
  pollTelegramUpdates();
  startActivationPoller();
});
