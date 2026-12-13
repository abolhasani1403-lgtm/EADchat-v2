import { Device } from '@capacitor/device';
import {
  PLANS, PLAN_ORDER, DEFAULT_MODEL, MAX_BASE_REQUESTS, MODEL_TAGS,
  ADMIN_SECRET, ENCRYPTED_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
  estimateBilledCostUsd, isGeminiTtsModel,
} from './config/plans.js';

const STORAGE_KEY = 'eadchat_app_state_v6';
const LEGACY_STORAGE_KEY = 'eadchat_app_state_v5';
const BASE_COUNT_KEY = 'eadchat_base_req_count_v1';

function getPersistedBaseCount() {
  try {
    return Math.max(0, parseInt(localStorage.getItem(BASE_COUNT_KEY) || '0', 10) || 0);
  } catch (e) { return 0; }
}

function setPersistedBaseCount(val) {
  try {
    localStorage.setItem(BASE_COUNT_KEY, String(val));
  } catch (e) {}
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

function getAllModelsWithTiers() {
  const list = [];
  const seen = new Set();
  PLAN_ORDER.forEach((pk) => {
    const p = PLANS[pk];
    if (!p) return;
    (p.models || []).forEach((m) => {
      if (!seen.has(m)) {
        seen.add(m);
        list.push({ model: m, planKey: pk, planName: p.name, tag: MODEL_TAGS[m] || '' });
      }
    });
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
  const txtEl = document.getElementById('eadStatusText');
  if (el && txtEl) {
    txtEl.textContent = statusText;
    el.classList.toggle('hidden', !statusText);
  }
  clearTimeout(statusTimer);
  if (statusText && autoClearMs > 0) {
    statusTimer = setTimeout(() => {
      statusText = '';
      const bar = document.getElementById('eadStatusBar');
      const tEl = document.getElementById('eadStatusText');
      if (tEl) tEl.textContent = '';
      if (bar) bar.classList.add('hidden');
    }, autoClearMs);
  }
}

function autoResizeChatInput(el) {
  if (!el) return;
  el.style.height = 'auto';
  const maxH = 22 * 3 + 20; // حداکثر حدود ۳ خط
  const nextH = Math.min(el.scrollHeight, maxH);
  el.style.height = `${Math.max(42, nextH)}px`;
  el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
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

function parseReportArgs(tokens) {
  let limit = 5;
  let startDate = '';
  let endDate = '';
  let sinceMs = 0;
  let filterDesc = '۵ درخواست اخیر';

  for (const rawTok of tokens) {
    const tok = rawTok.trim();
    if (!tok) continue;
    if (/^\d+$/.test(tok)) {
      limit = Math.min(50, Math.max(1, parseInt(tok, 10)));
      filterDesc = `${limit} درخواست اخیر`;
    } else if (/^(\d+)([hHdD])$/.test(tok)) {
      const m = tok.match(/^(\d+)([hHdD])$/);
      const num = parseInt(m[1], 10);
      const unit = m[2].toLowerCase();
      sinceMs = Date.now() - (unit === 'h' ? num * 3600000 : num * 86400000);
      limit = 50;
      filterDesc = unit === 'h' ? `${num} ساعت اخیر` : `${num} روز اخیر`;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(tok)) {
      if (!startDate) {
        startDate = tok;
        endDate = tok;
        limit = 50;
        filterDesc = `تاریخ ${tok}`;
      } else {
        endDate = tok;
        if (endDate < startDate) { const tmp = startDate; startDate = endDate; endDate = tmp; }
        filterDesc = `از ${startDate} تا ${endDate}`;
      }
    }
  }
  return { limit, startDate, endDate, sinceMs, filterDesc };
}

async function pollTelegramUpdates() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID || !deviceId) return;
  try {
    const offsetParam = state.lastUpdateId ? `offset=${state.lastUpdateId + 1}` : 'offset=-20';
    const r = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?${offsetParam}&limit=25`);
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
          const [, targetDev, planKey, amtStr] = cbData.split(':');
          if (targetDev === deviceId && PLANS[planKey]) {
            state.handledUpdateIds.push(uid);
            if (state.handledUpdateIds.length > 80) state.handledUpdateIds.shift();

            const minAmt = PLANS[planKey].minUsd || PLANS[planKey].creditUsd || 1;
            const parsedAmt = parseFloat(amtStr);
            const finalUsd = (!Number.isNaN(parsedAmt) && parsedAmt >= minAmt) ? parsedAmt : minAmt;

            state.isActivated = true;
            state.activePlan = planKey;
            state.creditTotalUsd = finalUsd;
            state.creditRemainingUsd = finalUsd;
            state.pendingActivation = false;
            state.selectedModel = getModelsForPlan(planKey)[0] || DEFAULT_MODEL;
            stateChanged = true;

            await answerCallbackQuery(cb.id, `طرح ${PLANS[planKey].name} ($${finalUsd.toFixed(2)}) فعال شد`);
            await sendTelegramMessage(
              `✅ اشتراک روی دستگاه فعال شد\nID: ${deviceId}\nطرح: ${PLANS[planKey].name}\nاعتبار: $${finalUsd.toFixed(2)}`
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
      const rawText = String(msg.text || '').trim();
      if (!rawText.startsWith('/')) continue;

      const parts = rawText.split(/\s+/);
      const cmd = parts[0].split('@')[0].toLowerCase();
      const args = parts.slice(1);

      if (cmd === '/help' || cmd === '/start') {
        state.handledUpdateIds.push(uid);
        if (state.handledUpdateIds.length > 80) state.handledUpdateIds.shift();
        stateChanged = true;
        await sendTelegramMessage(
          `🤖 راهنمای دستورات ربات EADchat\n` +
          `📱 دستگاه فعال: ${deviceId}\n\n` +
          `• /help — نمایش تمام دستورات\n` +
          `• /devices — وضعیت دستگاه‌های آنلاین\n` +
          `• /report all — گزارش همه دستگاه‌ها (۵ درخواست اخیر)\n` +
          `• /report ${deviceId} — گزارش یک مصرف‌کننده\n` +
          `• /report ${deviceId} 15 — گزارش ۱۵ درخواست اخیر\n` +
          `• /report ${deviceId} 24h — گزارش ۲۴ ساعت اخیر (یا 7d برای ۷ روز)\n` +
          `• /report ${deviceId} 2026-12-13 — گزارش یک روز مشخص\n` +
          `• /report ${deviceId} 2026-12-01 2026-12-13 — گزارش بازه زمانی\n` +
          `• /report all 10 یا /report all 24h — گزارش همه با فیلتر تعداد/زمان`
        );
      } else if (cmd === '/devices') {
        state.handledUpdateIds.push(uid);
        if (state.handledUpdateIds.length > 80) state.handledUpdateIds.shift();
        stateChanged = true;
        const plan = PLANS[state.activePlan] || PLANS.base;
        const pct = getUsageStats();
        await sendTelegramMessage(
          `📱 دستگاه آنلاین\nID: ${deviceId}\nطرح: ${plan.name}\nاعتبار باقی‌مانده: ${pct.totalRemainingPct.toFixed(1)}% ($${pct.remUsd.toFixed(2)})\nتعداد درخواست ثبت‌شده: ${state.tokenLogs.length}`
        );
      } else if (cmd === '/report') {
        const target = (args[0] || 'ALL').toUpperCase();
        const isAll = target === 'ALL';
        const isMe = target === deviceId.toUpperCase();
        if (!isAll && !isMe) {
          // اگر اولین آرگومان فیلتر بود (مثلاً /report 10 یا /report 24h) برای همه اعمال شود
          if (/^(\d+|\d+[hHdD]|\d{4}-\d{2}-\d{2})$/.test(args[0] || '')) {
            args.unshift('ALL');
          } else {
            continue;
          }
        }

        state.handledUpdateIds.push(uid);
        if (state.handledUpdateIds.length > 80) state.handledUpdateIds.shift();
        stateChanged = true;

        const filterArgs = (args[0] && (args[0].toUpperCase() === 'ALL' || args[0].toUpperCase() === deviceId.toUpperCase()))
          ? args.slice(1)
          : args;
        const { limit, startDate, endDate, sinceMs, filterDesc } = parseReportArgs(filterArgs);

        let logs = [...state.tokenLogs];
        if (sinceMs > 0) {
          logs = logs.filter(l => {
            const ts = l.ts || (l.date ? new Date(l.date + 'T00:00:00').getTime() : 0);
            return ts >= sinceMs;
          });
        }
        if (startDate) {
          logs = logs.filter(l => {
            const d = l.date || todayStr(0);
            return d >= startDate && (!endDate || d <= endDate);
          });
        }
        logs = logs.slice(0, limit);

        const sumIn = logs.reduce((s, l) => s + (l.in || 0), 0);
        const sumOut = logs.reduce((s, l) => s + (l.out || 0), 0);
        const sumUsd = logs.reduce((s, l) => s + Number(l.costUsd || 0), 0);

        const plan = PLANS[state.activePlan] || PLANS.base;
        const pct = getUsageStats();
        const lines = logs.map((l, i) =>
          `${i + 1}. ${l.date || ''} ${l.time || ''} | ${l.model} | In:${l.in || 0} Out:${l.out || 0} | $${Number(l.costUsd || 0).toFixed(4)}`
        );
        const bodyText = lines.length > 0 ? lines.join('\n') : 'درخواستی در این فیلتر یافت نشد.';

        const header =
          `📊 گزارش مصرف (${filterDesc})\n` +
          `ID: ${deviceId}\n` +
          `طرح: ${plan.name}\n` +
          `باقی‌مانده: ${pct.totalRemainingPct.toFixed(1)}% ($${pct.remUsd.toFixed(3)})\n` +
          `کل توکن‌های دستگاه: In ${state.totalInputTokens} | Out ${state.totalOutputTokens}\n` +
          `جمع این فیلتر (${logs.length} مورد): In ${sumIn} | Out ${sumOut} | $${sumUsd.toFixed(4)}\n\n` +
          `جزئیات درخواست‌ها:\n`;

        const fullMsg = header + bodyText;
        if (fullMsg.length <= 3800) {
          await sendTelegramMessage(fullMsg);
        } else {
          await sendTelegramMessage(header + lines.slice(0, 25).join('\n'));
          if (lines.length > 25) {
            await sendTelegramMessage(`ادامه گزارش (${deviceId}):\n` + lines.slice(25, 50).join('\n'));
          }
        }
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
  const intervalMs = state.pendingActivation ? 4000 : 7000;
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

async function fetchLiveWebSearch(query, parentSignal = null) {
  try {
    if (parentSignal?.aborted) return '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const onAbort = () => controller.abort();
    if (parentSignal) parentSignal.addEventListener('abort', onAbort, { once: true });
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const r = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener('abort', onAbort);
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
  const persistedBase = getPersistedBaseCount();
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.activePlan === 'free') parsed.activePlan = 'base';
      if (!PLANS[parsed.activePlan]) parsed.activePlan = 'base';
      if (typeof parsed.isActivated !== 'boolean') {
        parsed.isActivated = parsed.activePlan !== 'base';
      }
      if (!parsed.theme) parsed.theme = 'light';
      parsed.baseRequestsUsed = Math.max(persistedBase, parsed.baseRequestsUsed || 0);
      setPersistedBaseCount(parsed.baseRequestsUsed);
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
    theme: 'light',
    activePlan: 'base',
    isActivated: false,
    baseRequestsUsed: persistedBase,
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
let currentAbortController = null;
let chartCounter = 0;
let logStartDate = todayStr(-1);
let logEndDate = todayStr(0);
let pendingAttachments = [];
let selectedReqPlan = 'plus';
let selectedReqAmount = PLANS.plus.minUsd;
let chatSearchQuery = '';
let showProjectsSection = false;
let activeProjectFilter = '';
let showArchivedChats = false;
let openChatMenuId = '';
let openChatMenuPos = { top: 100, left: 24 };
let pendingDeleteProjectId = '';
let chatDraft = '';
let scrollToLastUserPrompt = false;
let keepUserPromptAtTop = false;

function saveState() {
  setPersistedBaseCount(state.baseRequestsUsed || 0);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
}

function getUsageStats() {
  const totalUsd = Math.max(0.01, state.creditTotalUsd || PLANS[state.activePlan]?.creditUsd || 0.2);
  const remUsd = Math.max(0, state.creditRemainingUsd ?? totalUsd);
  const totalRemainingPct = Math.min(100, Math.max(0, (remUsd / totalUsd) * 100));
  return { totalUsd, remUsd, totalRemainingPct };
}

function checkPlanState() {
  if (state.activePlan !== 'base' && (state.creditRemainingUsd ?? 0) <= 0) {
    state.activePlan = 'base';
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
    const rawSrc = audioData.startsWith('data:') || audioData.startsWith('http') ? audioData : `data:audio/mpeg;base64,${audioData}`;
    const playSrc = getPlayableAudioSrc(rawSrc);
    const isMp3 = rawSrc.includes('audio/mpeg') || rawSrc.includes('.mp3');
    const approxKb = rawSrc.startsWith('data:') ? Math.max(1, Math.round((rawSrc.split(',')[1]?.length || 0) * 0.75 / 1024)) : 0;
    mediaHtml += `
      <div class="mt-2 space-y-1.5">
        <div class="ltr"><audio controls preload="auto" src="${playSrc}" class="w-full"></audio></div>
        <div class="flex items-center gap-2">
          <button type="button" data-audio-src="${rawSrc}" class="save-audio-btn no-print px-3 py-1.5 rounded-xl bg-indigo-600/15 hover:bg-indigo-600/25 text-indigo-600 dark:text-indigo-400 text-[11px] font-medium inline-flex items-center gap-1.5">⬇️ ذخیره فایل صوتی (${isMp3 ? 'MP3' : 'WAV'})</button>
          ${approxKb ? `<span class="text-[10px] text-slate-400 font-mono">${approxKb} KB</span>` : ''}
        </div>
      </div>`;
  }
  return s + mediaHtml;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      resolve(res.includes(',') ? res.split(',')[1] : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function uint8ToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUint8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function pcmBytesToWavBytes(pcmBytes, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes.length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, pcmBytes.length, true);
  const wav = new Uint8Array(44 + pcmBytes.length);
  wav.set(new Uint8Array(header), 0);
  wav.set(pcmBytes, 44);
  return wav;
}

function pcmBytesToMp3Bytes(pcmBytes, sampleRate = 24000) {
  if (!window.lamejs || typeof window.lamejs.Mp3Encoder !== 'function') return null;
  try {
    const encoder = new window.lamejs.Mp3Encoder(1, sampleRate, 128);
    const sampleCount = Math.floor(pcmBytes.length / 2);
    const samples = new Int16Array(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount);
    const mp3Chunks = [];
    const blockSize = 1152;
    for (let i = 0; i < samples.length; i += blockSize) {
      const slice = samples.subarray(i, i + blockSize);
      const buf = encoder.encodeBuffer(slice);
      if (buf && buf.length > 0) mp3Chunks.push(new Uint8Array(buf));
    }
    const endBuf = encoder.flush();
    if (endBuf && endBuf.length > 0) mp3Chunks.push(new Uint8Array(endBuf));
    const totalLen = mp3Chunks.reduce((s, c) => s + c.length, 0);
    if (totalLen === 0) return null;
    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of mp3Chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  } catch (e) {
    return null;
  }
}

function isHtmlOrJsonBytes(bytes) {
  let i = 0;
  while (i < bytes.length && i < 32 && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
  if (i >= bytes.length) return true;
  return bytes[i] === 0x3c || bytes[i] === 0x7b || bytes[i] === 0x5b; // <, {, [
}

function normalizeAudioToPlayableDataUrl(bytes, mimeType = '') {
  if (!bytes || bytes.length < 100 || isHtmlOrJsonBytes(bytes)) return '';
  const mt = String(mimeType || '').toLowerCase();
  const isRiff = bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isId3 = bytes.length > 4 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  const isMp3Sync = bytes.length > 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  const isOgg = bytes.length > 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;

  if (isId3 || isMp3Sync || mt.includes('mpeg') || mt.includes('mp3')) {
    return `data:audio/mpeg;base64,${uint8ToBase64(bytes)}`;
  }
  if (isRiff) {
    // اگر WAV بود و lamejs موجود بود، به MP3 تبدیل کن
    if (bytes.length > 44) {
      const mp3 = pcmBytesToMp3Bytes(bytes.subarray(44), 24000);
      if (mp3) return `data:audio/mpeg;base64,${uint8ToBase64(mp3)}`;
    }
    return `data:audio/wav;base64,${uint8ToBase64(bytes)}`;
  }
  if (isOgg) return `data:audio/ogg;base64,${uint8ToBase64(bytes)}`;

  const rateMatch = mt.match(/rate=(\d+)/);
  const rate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
  const mp3Bytes = pcmBytesToMp3Bytes(bytes, rate);
  if (mp3Bytes) {
    return `data:audio/mpeg;base64,${uint8ToBase64(mp3Bytes)}`;
  }
  const wavBytes = pcmBytesToWavBytes(bytes, rate);
  return `data:audio/wav;base64,${uint8ToBase64(wavBytes)}`;
}

const audioBlobUrlCache = new Map();
function getPlayableAudioSrc(dataUrl) {
  if (!dataUrl || dataUrl.startsWith('http') || dataUrl.startsWith('blob:')) return dataUrl;
  if (audioBlobUrlCache.has(dataUrl)) return audioBlobUrlCache.get(dataUrl);
  try {
    const [meta, b64] = dataUrl.split(',');
    const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'audio/wav';
    const blob = new Blob([base64ToUint8(b64)], { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    audioBlobUrlCache.set(dataUrl, blobUrl);
    return blobUrl;
  } catch (e) {
    return dataUrl;
  }
}

async function saveBinaryDataUrl(dataUrl, defaultName, mimeType = 'audio/wav') {
  try {
    let blob;
    let detectedMime = mimeType;
    if (dataUrl.startsWith('http')) {
      const r = await fetch(dataUrl);
      blob = await r.blob();
      detectedMime = blob.type || mimeType;
    } else {
      const [meta, b64] = dataUrl.includes(',') ? dataUrl.split(',') : ['', dataUrl];
      detectedMime = (meta.match(/data:([^;]+)/) || [])[1] || mimeType;
      blob = new Blob([base64ToUint8(b64)], { type: detectedMime });
    }
    const ext = detectedMime.includes('mpeg') ? 'mp3' : (detectedMime.includes('ogg') ? 'ogg' : 'wav');
    const finalName = defaultName.replace(/\.[^.]+$/, `.${ext}`);

    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: finalName,
          types: [{ description: 'Audio', accept: { [detectedMime]: [`.${ext}`] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        showToast('فایل صوتی ذخیره شد.');
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }

    const capPlugins = window.Capacitor?.Plugins || {};
    if (capPlugins.Filesystem) {
      const base64Data = await blobToBase64(blob);
      if (capPlugins.Share) {
        try {
          const written = await capPlugins.Filesystem.writeFile({
            path: finalName,
            data: base64Data,
            directory: 'CACHE',
          });
          await capPlugins.Share.share({
            title: finalName,
            url: written.uri,
            dialogTitle: 'ذخیره یا اشتراک‌گذاری فایل صوتی',
          });
          showToast('منوی ذخیره فایل صوتی باز شد.');
          return;
        } catch (shareErr) {}
      }
      await capPlugins.Filesystem.writeFile({
        path: finalName,
        data: base64Data,
        directory: 'DOCUMENTS',
      });
      showToast(`فایل در پوشه Documents ذخیره شد: ${finalName}`);
      return;
    }

    const fileObj = new File([blob], finalName, { type: detectedMime });
    if (navigator.canShare && navigator.canShare({ files: [fileObj] })) {
      try {
        await navigator.share({ files: [fileObj], title: finalName });
        showToast('منوی ذخیره فایل باز شد.');
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = finalName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast('فایل صوتی دانلود شد.');
  } catch (e) {
    showToast('خطا در ذخیره فایل: ' + (e?.message || 'نامشخص'));
  }
}

function renderTextToPdfBlobFallback(title, rawText) {
  const jsPDFCtor = window.jspdf?.jsPDF || window.jsPDF;
  if (typeof jsPDFCtor !== 'function') return null;

  const canvas = document.createElement('canvas');
  const W = 1240;
  const H = 1754;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#4f46e5';
  ctx.font = 'bold 34px Vazirmatn, sans-serif';
  ctx.fillText(title, W - 70, 85);

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(70, 110);
  ctx.lineTo(W - 70, 110);
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = '26px Vazirmatn, sans-serif';
  const maxW = W - 140;
  const lineH = 42;
  let y = 165;

  const doc = new jsPDFCtor({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  let firstPage = true;

  const flushPage = () => {
    const imgData = canvas.toDataURL('image/jpeg', 0.94);
    if (!firstPage) doc.addPage();
    doc.addImage(imgData, 'JPEG', 0, 0, 210, 297);
    firstPage = false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#0f172a';
    ctx.font = '26px Vazirmatn, sans-serif';
    y = 85;
  };

  const paragraphs = String(rawText || '').split(/\n/);
  for (const para of paragraphs) {
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, W - 70, y);
        y += lineH;
        if (y > H - 80) flushPage();
        line = w;
      } else {
        line = test;
      }
    }
    if (line) {
      ctx.fillText(line, W - 70, y);
      y += lineH;
      if (y > H - 80) flushPage();
    }
    y += 10;
    if (y > H - 80) flushPage();
  }
  const imgData = canvas.toDataURL('image/jpeg', 0.94);
  if (!firstPage) doc.addPage();
  doc.addImage(imgData, 'JPEG', 0, 0, 210, 297);
  return doc.output('blob');
}

async function exportLastResponseAsPdf(chat) {
  if (!chat || !Array.isArray(chat.messages) || chat.messages.length === 0) {
    showToast('پاسخی برای تبدیل به PDF وجود ندارد.');
    return;
  }
  let lastAiIdx = -1;
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    if (chat.messages[i].role === 'assistant' && !chat.messages[i].stopped) {
      lastAiIdx = i;
      break;
    }
  }
  if (lastAiIdx === -1) {
    showToast('پاسخ هوش مصنوعی برای ذخیره به صورت PDF یافت نشد.');
    return;
  }

  const lastAiMsg = chat.messages[lastAiIdx];
  const aiEl = document.querySelector(`.msg-ai[data-msg-idx="${lastAiIdx}"]`);
  const defaultName = `EADchat-${new Date().toISOString().slice(0, 10)}.pdf`;

  let blob = null;
  let wrapper = null;
  try {
    setStatus('📄 در حال ساخت فایل PDF...');
    if (aiEl && typeof window.html2pdf === 'function') {
      try {
        const clone = aiEl.cloneNode(true);
        const origCanvases = aiEl.querySelectorAll('canvas');
        const cloneCanvases = clone.querySelectorAll('canvas');
        origCanvases.forEach((cv, idx) => {
          try {
            const img = document.createElement('img');
            img.src = cv.toDataURL('image/png');
            img.style.cssText = 'width:100%;height:auto;display:block;';
            if (cloneCanvases[idx] && cloneCanvases[idx].parentNode) {
              cloneCanvases[idx].parentNode.replaceChild(img, cloneCanvases[idx]);
            }
          } catch (e) {}
        });

        wrapper = document.createElement('div');
        wrapper.setAttribute('dir', 'rtl');
        wrapper.style.cssText = 'position:fixed;top:0;left:0;z-index:99998;width:700px;max-width:96vw;background:#ffffff;color:#0f172a;padding:20px;font-family:Vazirmatn,sans-serif;font-size:13px;line-height:1.8;box-shadow:0 0 0 9999px rgba(255,255,255,0.96);';
        const titleEl = document.createElement('div');
        titleEl.style.cssText = 'font-weight:700;font-size:15px;color:#4f46e5;margin-bottom:12px;border-bottom:1px solid #e2e8f0;padding-bottom:8px;';
        titleEl.textContent = `EADchat • ${chat.title || 'پاسخ'}`;
        wrapper.appendChild(titleEl);
        clone.removeAttribute('class');
        clone.style.cssText = 'background:#ffffff;color:#0f172a;border:none;padding:0;';
        wrapper.appendChild(clone);
        document.body.appendChild(wrapper);

        await new Promise(r => setTimeout(r, 120));
        blob = await window.html2pdf()
          .set({
            margin: 10,
            filename: defaultName,
            image: { type: 'jpeg', quality: 0.95 },
            html2canvas: { scale: 2, useCORS: true, allowTaint: true, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0 },
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
          })
          .from(wrapper)
          .outputPdf('blob');
      } catch (htmlErr) {
        blob = null;
      } finally {
        if (wrapper) { wrapper.remove(); wrapper = null; }
      }
    }

    if (!blob) {
      blob = renderTextToPdfBlobFallback(`EADchat • ${chat.title || 'پاسخ'}`, lastAiMsg.content || '');
    }
    setStatus('', 0);

    if (!blob) {
      showToast('کتابخانه PDF در دسترس نیست؛ اتصال اینترنت را بررسی کنید.');
      return;
    }

    // ۱. انتخابگر پوشه و نام فایل در مرورگرهای مدرن
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: defaultName,
          types: [{ description: 'PDF Document', accept: { 'application/pdf': ['.pdf'] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        showToast('فایل PDF در مسیر انتخاب‌شده ذخیره شد.');
        return;
      } catch (pickerErr) {
        if (pickerErr?.name === 'AbortError') return;
      }
    }

    // ۲. برنامه اندروید (Capacitor): باز کردن منوی فایل‌ها و اشتراک‌گذاری دستگاه
    const capPlugins = window.Capacitor?.Plugins || {};
    if (capPlugins.Filesystem && capPlugins.Share) {
      const base64Data = await blobToBase64(blob);
      const written = await capPlugins.Filesystem.writeFile({
        path: defaultName,
        data: base64Data,
        directory: 'CACHE',
      });
      await capPlugins.Share.share({
        title: defaultName,
        text: 'ذخیره یا ارسال فایل PDF',
        url: written.uri,
        dialogTitle: 'انتخاب محل ذخیره یا ارسال PDF',
      });
      showToast('منوی ذخیره فایل باز شد.');
      return;
    }

    // ۳. اشتراک‌گذاری فایل در مرورگر موبایل
    const pdfFile = new File([blob], defaultName, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
      try {
        await navigator.share({ files: [pdfFile], title: defaultName });
        showToast('منوی ذخیره فایل باز شد.');
        return;
      } catch (shareErr) {
        if (shareErr?.name === 'AbortError') return;
      }
    }

    // ۴. دانلود مستقیم فایل PDF
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast('فایل PDF دانلود شد.');
  } catch (e) {
    setStatus('', 0);
    if (wrapper) wrapper.remove();
    showToast('خطا در ساخت PDF: ' + (e?.message || 'نامشخص'));
  }
}

function renderChatRowHtml(c, activeId, showProjectBadge = false) {
  const projObj = showProjectBadge && c.projectId ? state.projects.find(p => p.id === c.projectId) : null;
  return `
    <div class="relative flex items-center gap-1">
      <div data-cid="${c.id}" class="chat-item flex-1 px-3 py-2 rounded-xl text-xs cursor-pointer flex items-center justify-between gap-1.5 min-w-0 ${c.id === activeId ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-medium' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}">
        <div class="flex items-center gap-1.5 min-w-0">
          ${c.pinned ? '<span class="text-[10px] shrink-0">📌</span>' : ''}
          <span class="truncate">${String(c.title).replace(/</g, '&lt;')}</span>
        </div>
        ${projObj ? `<span class="text-[10px] px-1.5 py-0.5 rounded-md bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 shrink-0 max-w-[90px] truncate">📁 ${String(projObj.name).replace(/</g, '&lt;')}</span>` : ''}
      </div>
      <button data-menu-cid="${c.id}" class="chat-menu-btn px-2 py-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-800 font-bold text-sm shrink-0" title="گزینه‌ها">⋯</button>
    </div>`;
}

function renderFloatingChatMenuHtml() {
  if (!openChatMenuId) return '';
  const c = state.chats.find(x => x.id === openChatMenuId);
  if (!c) return '';
  const top = Math.min(window.innerHeight - 230, Math.max(12, openChatMenuPos.top));
  const left = Math.min(window.innerWidth - 190, Math.max(12, openChatMenuPos.left));
  return `
    <div id="floatingChatMenuBackdrop" class="fixed inset-0 z-[9998]"></div>
    <div id="floatingChatMenu" style="top:${top}px;left:${left}px;" class="chat-action-menu fixed z-[9999] w-48 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-2xl py-1 text-xs">
      <button data-act-type="pin" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-2">
        <span>📌</span><span>${c.pinned ? 'برداشتن پین' : 'پین کردن'}</span>
      </button>
      <button data-act-type="archive" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-2">
        <span>📦</span><span>${c.archived ? 'خروج از آرشیو' : 'آرشیو کردن'}</span>
      </button>
      ${c.projectId ? `
        <button data-act-type="unproj" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-2 border-t border-slate-200 dark:border-slate-700 mt-1">
          <span>💬</span><span>افزودن به گفتگو</span>
        </button>
      ` : (state.projects.length > 0 ? `
        <div class="border-t border-slate-200 dark:border-slate-700 my-1 pt-1 px-3 text-[10px] text-slate-400">افزودن به پروژه:</div>
        <div class="max-h-28 overflow-y-auto scrollbar-thin">
          ${state.projects.map(p => `
            <button data-act-type="proj" data-proj-id="${p.id}" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 truncate">📁 ${String(p.name).replace(/</g, '&lt;')}</button>
          `).join('')}
        </div>
      ` : '')}
      <button data-act-type="delete" data-act-cid="${c.id}" class="chat-act-btn w-full text-right px-3 py-2 text-rose-500 hover:bg-rose-500/10 flex items-center gap-2 border-t border-slate-200 dark:border-slate-700 mt-1">
        <span>🗑</span><span>حذف گفتگو</span>
      </button>
    </div>`;
}

function friendlyErrorMessage(err) {
  const raw = String(err?.message || err || '');
  const low = raw.toLowerCase();
  if (raw.includes('<!DOCTYPE') || raw.includes('<html') || low.includes('504') || low.includes('502') || low.includes('503')) {
    return 'سرور موقتاً شلوغ است یا زمان پاسخ‌گویی به پایان رسید. لطفاً چند ثانیه بعد دوباره تلاش کنید.';
  }
  if (low.includes('unable to resolve host') || low.includes('failed to fetch') || low.includes('networkerror') || low.includes('err_name_not_resolved')) {
    return 'خطا در اتصال اینترنت یا DNS گوشی (عدم دسترسی به api.gapgpt.app). اینترنت خود را بررسی کنید و دوباره بزنید.';
  }
  return 'خطا: ' + raw;
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const tid = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(tid);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithTimeoutAndRetry(url, options, parentSignal) {
  const attempt = async () => {
    if (parentSignal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 55000);
    const onParentAbort = () => ctrl.abort();
    if (parentSignal) parentSignal.addEventListener('abort', onParentAbort, { once: true });
    try {
      const res = await fetch(url, { ...options, signal: ctrl.signal });
      clearTimeout(tid);
      return res;
    } catch (e) {
      clearTimeout(tid);
      throw e;
    } finally {
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  let res;
  try {
    res = await attempt();
    if ([502, 503, 504].includes(res.status) && !parentSignal?.aborted) {
      await abortableSleep(1500, parentSignal);
      res = await attempt();
    }
    return res;
  } catch (e) {
    if (parentSignal?.aborted || e?.name === 'AbortError') throw e;
    await abortableSleep(1500, parentSignal);
    return await attempt();
  }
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
  const baseRem = Math.max(0, MAX_BASE_REQUESTS - (state.baseRequestsUsed || 0));
  const basePct = (baseRem / MAX_BASE_REQUESTS) * 100;

  const filteredLogs = state.tokenLogs.filter(l => {
    const d = l.date || todayStr(0);
    return (!logStartDate || d >= logStartDate) && (!logEndDate || d <= logEndDate);
  });

  const nonEmptyChats = state.chats.filter(c => Array.isArray(c.messages) && c.messages.length > 0);
  const q = chatSearchQuery.trim().toLowerCase();
  const isSearching = q.length > 0;

  // در حالت جستجو، گفتگوهای داخل پروژه‌ها هم برمی‌گردند (با برچسب پروژه)
  const listedChats = nonEmptyChats.filter(c => {
    const matchArchive = showArchivedChats ? Boolean(c.archived) : !c.archived;
    if (!matchArchive) return false;
    if (isSearching) {
      const inTitle = String(c.title || '').toLowerCase().includes(q);
      const inMsgs = (c.messages || []).some(m => String(m.content || '').toLowerCase().includes(q));
      return inTitle || inMsgs;
    }
    return !c.projectId;
  });
  const pinnedListed = listedChats.filter(c => c.pinned);
  const regularListed = listedChats.filter(c => !c.pinned);

  const reqPlanObj = PLANS[selectedReqPlan] || PLANS.plus;
  const minUsd = reqPlanObj.minUsd || 1;
  if (selectedReqAmount < minUsd) selectedReqAmount = minUsd;
  const amountValid = !Number.isNaN(Number(selectedReqAmount)) && Number(selectedReqAmount) >= minUsd;

  const searchLabel = state.webSearchMode === 'auto' ? 'هوشمند' : (state.webSearchMode === 'on' ? 'روشن' : 'خاموش');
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

        ${!state.isActivated ? `
          <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-900 space-y-2 border border-slate-200 dark:border-slate-800">
            <div class="flex justify-between items-center gap-1">
              <span class="font-bold text-indigo-500 dark:text-indigo-400 truncate">${plan.name}</span>
              <span class="font-bold text-emerald-600 dark:text-emerald-400 shrink-0">${baseRem} از ${MAX_BASE_REQUESTS} درخواست</span>
            </div>
            ${renderCreditBarHtml(basePct, 'bg-indigo-500')}
            <div class="text-[10px] text-slate-400">سهمیه رایگان: ${baseRem} درخواست باقی‌مانده</div>
          </div>
        ` : `
          <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-900 space-y-2 border border-slate-200 dark:border-slate-800">
            <div class="flex justify-between items-center gap-1">
              <span class="font-bold text-indigo-500 dark:text-indigo-400 truncate">${plan.name}</span>
              <span class="font-mono font-bold text-emerald-600 dark:text-emerald-400 shrink-0">${stats.totalRemainingPct.toFixed(1)}% ($${stats.remUsd.toFixed(2)})</span>
            </div>
            ${renderCreditBarHtml(stats.totalRemainingPct, 'bg-indigo-500')}
            <div class="flex justify-between text-[10px] text-slate-400">
              <span>میزان باقی‌مانده اعتبار</span>
              <span class="font-mono">$${stats.remUsd.toFixed(2)} / $${stats.totalUsd.toFixed(2)}</span>
            </div>
          </div>
        `}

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
          ${chatProjObj ? `<span class="hidden sm:inline text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-500 dark:text-indigo-400 truncate max-w-[100px]">📁 ${String(chatProjObj.name).replace(/</g, '&lt;')}</span>` : ''}
        </div>
        <div class="flex items-center gap-1.5">
          <button id="btnHeaderNewChat" class="px-2.5 py-1.5 rounded-xl bg-indigo-600/15 hover:bg-indigo-600/25 text-indigo-600 dark:text-indigo-400 text-xs font-medium" title="گفتگوی جدید">+ جدید</button>
          <button id="btnExportPdf" class="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium" title="ذخیره آخرین پاسخ به صورت PDF">📄 PDF</button>
          <button id="btnOpenSettingsHeader" class="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-sm" title="گفتگوها و پروژه‌ها">⚙️</button>
        </div>
      </header>

      <div id="eadStatusBar" class="${statusText ? '' : 'hidden'} px-4 py-1.5 text-[11px] bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-b border-indigo-500/20 flex items-center justify-center">
        <span id="eadStatusText">${statusText}</span>
      </div>

      <div id="msgList" class="flex-1 overflow-y-auto p-4 space-y-4 scrollbar-thin">
        ${chat.messages.length === 0 ? `
          <div class="text-center pt-14 space-y-3 max-w-md mx-auto">
            <div class="w-12 h-12 mx-auto rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white text-xl font-bold shadow-lg">E</div>
            <h2 class="text-xl font-bold">EADchat آماده پاسخگویی است</h2>
            <p class="text-xs text-slate-400">مدل فعال: <span class="font-mono text-indigo-500 dark:text-indigo-400">${state.selectedModel}</span>${chatProjObj ? ` • پروژه: <span class="text-indigo-500 dark:text-indigo-400">📁 ${String(chatProjObj.name).replace(/</g, '&lt;')}</span>` : ''}</p>
            ${!state.isActivated ? `<button id="btnBannerActivate" class="mt-2 px-4 py-2 rounded-xl bg-amber-600/20 border border-amber-500/40 text-amber-600 dark:text-amber-400 text-xs hover:bg-amber-600/30">🔓 ارتقا طرح و باز کردن تمام مدل‌ها</button>` : ''}
          </div>` :
          chat.messages.map((m, idx) => {
            if (m.role === 'user') {
              return `
                <div data-user-msg-idx="${idx}" class="flex flex-col items-start gap-1">
                  <div class="max-w-[85%] rounded-2xl bg-indigo-600 text-white px-4 py-2.5 text-sm">${formatContentHtml(m.content, [], null, pendingCharts, m.attachments)}</div>
                  <button class="copy-msg-btn no-print text-[10px] text-slate-400 hover:text-indigo-500 px-1" data-idx="${idx}">📋 کپی سوال</button>
                </div>`;
            }
            if (m.stopped) {
              return `<div class="text-xs text-rose-500 font-medium px-2 -mt-2">⏹ متوقف شد</div>`;
            }
            return `
              <div class="flex flex-col gap-1">
                <div class="text-[10px] text-slate-400 font-mono">${m.model || ''}</div>
                <div data-msg-idx="${idx}" class="msg-ai rounded-2xl bg-white dark:bg-[#131b2b] border border-slate-200 dark:border-slate-800 px-4 py-3 text-sm leading-relaxed">${formatContentHtml(m.content, m.images, m.audio, pendingCharts)}</div>
                <button class="copy-msg-btn no-print text-[10px] text-slate-400 hover:text-indigo-500 self-start px-1" data-idx="${idx}">📋 کپی پاسخ</button>
              </div>`;
          }).join('') + '<div class="h-[68vh] shrink-0"></div>'}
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
          <textarea id="chatInput" rows="1" placeholder="پیام خود را بنویسید..." class="flex-1 bg-white dark:bg-[#141b29] border border-slate-300 dark:border-slate-700 rounded-2xl px-3 py-2.5 text-sm leading-[22px] resize-none focus:outline-none">${String(chatDraft).replace(/</g, '&lt;')}</textarea>
          ${isSending
            ? `<button id="btnStop" class="px-4 py-2.5 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold shrink-0">⏹ توقف</button>`
            : `<button id="btnSend" class="px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium shrink-0">ارسال</button>`}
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
                  <div class="text-[10px] text-slate-400 mt-0.5">سطح ${item.planName}${item.tag ? ` • ${item.tag}` : ''}</div>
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
        <p class="text-xs text-slate-400 leading-relaxed">طرح و مبلغ اعتبار دلاری مورد نظر را انتخاب کنید (امکان افزایش مبلغ بیشتر از حداقل هر طرح وجود دارد):</p>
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
        ${state.pendingActivation ? `<div class="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-500 dark:text-amber-400 text-xs text-center">⏳ درخواست ارسال شده است؛ در انتظار تایید خودکار...</div>` : ''}
        <button id="btnRequestActivation" ${!amountValid ? 'disabled' : ''} class="w-full py-2.5 rounded-xl ${amountValid ? 'bg-indigo-600 hover:bg-indigo-500' : 'bg-slate-500 cursor-not-allowed'} text-white text-sm font-medium">📩 ارسال درخواست ($${Number(selectedReqAmount || 0).toFixed(2)})</button>
      </div>
    </div>

    <!-- Drawer: Settings -->
    <div id="modalSettings" class="modal-overlay fixed inset-0 z-50 bg-black/50 hidden">
      <div class="fixed inset-y-0 left-0 w-[82%] max-w-sm bg-white dark:bg-[#111827] border-r border-slate-200 dark:border-slate-800 h-full flex flex-col shadow-2xl">
        <div class="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <span class="font-bold text-base">EADchat</span>
          <button id="btnCloseSettings" class="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>

        <div class="p-3 space-y-2 border-b border-slate-200 dark:border-slate-800">
          <input id="chatSearchInp" type="search" value="${String(chatSearchQuery).replace(/"/g, '&quot;')}" placeholder="🔍 جستجو در تمام گفتگوها و پروژه‌ها..." class="w-full bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs focus:outline-none" />

          <button id="btnSettingsNewChat" class="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium">
            <span>✏️</span>
            <span>گفتگوی جدید</span>
          </button>

          <button id="btnSettingsProjects" class="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-900 hover:bg-slate-200 dark:hover:bg-slate-800 text-sm font-medium">
            <span class="flex items-center gap-2.5"><span>📁</span><span>پروژه‌ها</span></span>
            <span class="text-xs text-slate-400">${showProjectsSection ? '▴' : '▾'}</span>
          </button>

          ${showProjectsSection ? `
            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2 max-h-64 overflow-y-auto scrollbar-thin">
              <div class="flex gap-1.5">
                <input id="newProjectInp" type="text" placeholder="نام پروژه جدید..." class="flex-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none" />
                <button id="btnAddProject" class="px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs">+</button>
              </div>
              <div class="space-y-1.5">
                ${state.projects.length === 0 ? '<div class="text-[11px] text-slate-400 text-center py-2">هنوز پروژه‌ای ساخته نشده</div>' :
                  state.projects.map(p => {
                    const isOpen = activeProjectFilter === p.id;
                    const projChats = nonEmptyChats.filter(c => c.projectId === p.id && !c.archived);
                    return `
                      <div class="rounded-lg border ${isOpen ? 'border-indigo-500/50 bg-indigo-500/5' : 'border-transparent'}">
                        <div class="flex items-center gap-1">
                          <button data-proj-id="${p.id}" class="proj-filter-btn flex-1 min-w-0 text-right px-2.5 py-2 rounded-lg text-xs flex items-center justify-between ${isOpen ? 'text-indigo-500 dark:text-indigo-400 font-bold' : 'hover:bg-slate-200 dark:hover:bg-slate-800'}">
                            <span class="truncate">📁 ${String(p.name).replace(/</g, '&lt;')}</span>
                            <span class="text-[10px] opacity-70 shrink-0">${projChats.length} ${isOpen ? '▴' : '▾'}</span>
                          </button>
                          <button data-del-proj-id="${p.id}" class="del-proj-btn px-2 py-1.5 rounded-lg text-rose-500 hover:bg-rose-500/15 text-xs shrink-0" title="حذف پروژه">🗑</button>
                        </div>
                        ${isOpen ? `
                          <div class="px-2 pb-2 space-y-1.5">
                            <button data-new-proj-id="${p.id}" class="new-chat-in-proj-btn w-full py-1.5 px-2 rounded-lg bg-indigo-600 text-white text-[11px] font-medium">+ گفتگوی جدید</button>
                            <div class="space-y-1 border-r-2 border-indigo-500/30 pr-1.5">
                              ${projChats.length === 0 ? '<div class="text-[10px] text-slate-400 py-1 px-1">گفتگویی در این پروژه نیست</div>' :
                                projChats.map(c => renderChatRowHtml(c, chat.id, false)).join('')}
                            </div>
                          </div>` : ''}
                      </div>`;
                  }).join('')}
              </div>
            </div>` : ''}
        </div>

        <div class="px-4 pt-3 pb-1 flex items-center justify-between text-[11px] font-medium text-slate-400">
          <span>${isSearching ? 'نتایج جستجو' : (showArchivedChats ? 'آرشیو گفتگوها' : 'همه گفتگوها')}</span>
          <button id="btnToggleArchiveView" class="text-[10px] text-indigo-500 dark:text-indigo-400 hover:underline">${showArchivedChats ? 'بازگشت به گفتگوها' : '📦 آرشیو'}</button>
        </div>

        <div id="settingsChatList" class="flex-1 overflow-y-auto px-3 pb-6 space-y-1 scrollbar-thin">
          ${listedChats.length === 0 ? '<div class="text-center text-xs text-slate-400 py-8">گفتگویی یافت نشد</div>' : `
            ${pinnedListed.length > 0 ? `<div class="px-2 py-1 text-[10px] text-slate-400">پین‌شده</div>${pinnedListed.map(c => renderChatRowHtml(c, chat.id, isSearching)).join('')}` : ''}
            ${regularListed.length > 0 ? `${pinnedListed.length > 0 ? '<div class="px-2 pt-2 py-1 text-[10px] text-slate-400">گفتگوها</div>' : ''}${regularListed.map(c => renderChatRowHtml(c, chat.id, isSearching)).join('')}` : ''}
          `}
        </div>
      </div>
    </div>

    ${renderFloatingChatMenuHtml()}

    <!-- Modal: Date-Filtered Consumption Logs -->
    <div id="modalLogs" class="modal-overlay fixed inset-0 z-50 bg-black/60 hidden items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full max-h-[88vh] overflow-y-auto p-5 space-y-3 scrollbar-thin">
        <div class="flex justify-between items-center"><h3 class="font-bold text-sm">لاگ مصرف توکن‌ها</h3><button id="btnCloseLogs">✕</button></div>
        <div class="grid grid-cols-2 gap-2 text-xs">
          <div><label class="block text-[10px] text-slate-400 mb-1">از تاریخ:</label><input id="logStartInp" type="date" value="${logStartDate}" class="w-full ltr bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs" /></div>
          <div><label class="block text-[10px] text-slate-400 mb-1">تا تاریخ:</label><input id="logEndInp" type="date" value="${logEndDate}" class="w-full ltr bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs" /></div>
        </div>
        <div class="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-900 flex items-center justify-between text-xs">
          <span class="text-slate-500 dark:text-slate-400">جمع هزینه در بازه انتخابی:</span>
          <span class="font-mono font-bold text-emerald-600 dark:text-emerald-400 ltr">$${filteredLogs.reduce((acc, l) => acc + Number(l.costUsd || 0), 0).toFixed(4)}</span>
        </div>
        <div class="max-h-64 overflow-y-auto space-y-1.5 scrollbar-thin text-[11px]">
          ${filteredLogs.length === 0 ? '<p class="text-slate-400 text-center py-4">در این بازه زمانی درخواستی ثبت نشده است.</p>' :
            filteredLogs.map(l => `
              <div class="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-900 flex items-center justify-between gap-2">
                <div class="truncate"><span class="font-mono text-indigo-500 dark:text-indigo-400">${l.model}</span><div class="text-[10px] text-slate-400">${l.date} • ${l.time}</div></div>
                <div class="font-mono text-[11px] font-bold text-emerald-600 dark:text-emerald-400 ltr shrink-0">$${Number(l.costUsd || 0).toFixed(4)}</div>
              </div>`).join('')}
        </div>
      </div>
    </div>

    <!-- Modal: Confirm Delete Project -->
    <div id="modalConfirmDeleteProj" class="modal-overlay fixed inset-0 z-[10001] bg-black/60 ${pendingDeleteProjectId ? 'flex' : 'hidden'} items-center justify-center p-4">
      <div class="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl">
        <div class="flex justify-between items-center">
          <h3 class="font-bold text-sm text-rose-500">حذف پروژه</h3>
          <button id="btnCancelDeleteProj" class="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <p class="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          آیا از حذف پروژه «<strong>${String(state.projects.find(x => x.id === pendingDeleteProjectId)?.name || '').replace(/</g, '&lt;')}</strong>» مطمئن هستید؟
          <br/><span class="text-[11px] text-slate-400">گفتگوهای این پروژه حذف نمی‌شوند و به بخش «همه گفتگوها» منتقل می‌گردند.</span>
        </p>
        <div class="flex gap-2 justify-end">
          <button id="btnCancelDeleteProj2" class="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium">انصراف</button>
          <button id="btnConfirmDeleteProj" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold">بله، حذف شود</button>
        </div>
      </div>
    </div>

    <div id="eadToast" class="fixed bottom-20 left-1/2 -translate-x-1/2 z-[10000] px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium shadow-lg pointer-events-none opacity-0 transition-opacity duration-200"></div>`;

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
  if (scrollToLastUserPrompt || keepUserPromptAtTop) {
    const userEls = msgList.querySelectorAll('[data-user-msg-idx]');
    const lastUserEl = userEls[userEls.length - 1];
    if (lastUserEl) {
      msgList.scrollTop = Math.max(0, lastUserEl.offsetTop - 16);
    }
    scrollToLastUserPrompt = false;
  } else {
    msgList.scrollTop = msgList.scrollHeight;
  }

  const chatInputEl = document.getElementById('chatInput');
  autoResizeChatInput(chatInputEl);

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
        if (overlay.id === 'modalConfirmDeleteProj') pendingDeleteProjectId = '';
        closeModal(overlay.id);
      }
    };
  });

  const menuBackdrop = document.getElementById('floatingChatMenuBackdrop');
  if (menuBackdrop) {
    menuBackdrop.onclick = () => {
      openChatMenuId = '';
      render();
      openModal('modalSettings');
    };
  }

  document.getElementById('btnThemeSidebar').onclick = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; saveState(); render(); };

  document.getElementById('btnToggleSearch').onclick = () => {
    const order = ['auto', 'on', 'off'];
    state.webSearchMode = order[(order.indexOf(state.webSearchMode) + 1) % order.length];
    saveState(); render();
  };

  document.querySelectorAll('.save-audio-btn').forEach(btn => {
    btn.onclick = () => {
      const srcUrl = btn.dataset.audioSrc;
      if (srcUrl) saveBinaryDataUrl(srcUrl, `EADchat-audio-${Date.now()}.mp3`, 'audio/mpeg');
    };
  });

  document.querySelectorAll('.copy-msg-btn').forEach(btn => {
    btn.onclick = () => {
      const m = chat.messages[Number(btn.dataset.idx)];
      if (m) copyToClipboard(m.content, 'متن کپی شد!');
    };
  });

  const startNewChat = (forceProject = '') => {
    closeSidebar();
    closeModal('modalSettings');
    keepUserPromptAtTop = false;
    if (chat && chat.messages.length === 0) {
      chat.projectId = forceProject;
      saveState(); render();
      document.getElementById('chatInput').focus();
      return;
    }
    const existingEmpty = state.chats.find(c => c.messages.length === 0);
    if (existingEmpty) {
      existingEmpty.projectId = forceProject;
      state.activeChatId = existingEmpty.id;
    } else {
      const nc = { id: 'c_' + Date.now(), title: 'گفتگوی جدید', messages: [], projectId: forceProject, pinned: false, archived: false };
      state.chats.unshift(nc); state.activeChatId = nc.id;
    }
    saveState(); render();
  };

  document.getElementById('btnHeaderNewChat').onclick = () => startNewChat('');
  document.getElementById('btnSettingsNewChat').onclick = () => startNewChat('');
  document.getElementById('btnExportPdf').onclick = () => exportLastResponseAsPdf(chat);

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
      saveState(); render(); openModal('modalSettings');
    };
  }
  document.querySelectorAll('.proj-filter-btn').forEach(btn => {
    btn.onclick = () => {
      const pid = btn.dataset.projId || '';
      activeProjectFilter = activeProjectFilter === pid ? '' : pid;
      render(); openModal('modalSettings');
    };
  });
  document.querySelectorAll('.new-chat-in-proj-btn').forEach(btn => {
    btn.onclick = () => startNewChat(btn.dataset.newProjId || '');
  });
  document.querySelectorAll('.del-proj-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      pendingDeleteProjectId = btn.dataset.delProjId || '';
      render();
      openModal('modalSettings');
    };
  });
  const cancelDelProj = () => {
    pendingDeleteProjectId = '';
    render();
    openModal('modalSettings');
  };
  const btnCancel1 = document.getElementById('btnCancelDeleteProj');
  const btnCancel2 = document.getElementById('btnCancelDeleteProj2');
  if (btnCancel1) btnCancel1.onclick = cancelDelProj;
  if (btnCancel2) btnCancel2.onclick = cancelDelProj;
  const btnConfirmDel = document.getElementById('btnConfirmDeleteProj');
  if (btnConfirmDel) {
    btnConfirmDel.onclick = () => {
      if (!pendingDeleteProjectId) return;
      state.projects = state.projects.filter(p => p.id !== pendingDeleteProjectId);
      state.chats.forEach(c => {
        if (c.projectId === pendingDeleteProjectId) c.projectId = '';
      });
      if (activeProjectFilter === pendingDeleteProjectId) activeProjectFilter = '';
      pendingDeleteProjectId = '';
      saveState();
      showToast('پروژه حذف شد و گفتگوها به بخش اصلی منتقل شدند.');
      render();
      openModal('modalSettings');
    };
  }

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
      keepUserPromptAtTop = false;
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
      if (openChatMenuId === cid) {
        openChatMenuId = '';
      } else {
        const rect = btn.getBoundingClientRect();
        openChatMenuId = cid;
        openChatMenuPos = { top: rect.bottom + 4, left: rect.left };
      }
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
        target.projectId = btn.dataset.projId || '';
        showToast('گفتگو به پروژه منتقل شد');
      } else if (actType === 'unproj') {
        target.projectId = '';
        showToast('گفتگو به بخش گفتگوهای اصلی منتقل شد');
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
    const keyboard = {
      inline_keyboard: [
        [
          { text: `✅ تایید ${reqPlan.name} ($${amt.toFixed(2)})`, callback_data: `ACT:${deviceId}:${selectedReqPlan}:${amt.toFixed(2)}` },
        ],
        [
          { text: 'پلاس $1', callback_data: `ACT:${deviceId}:plus:1.00` },
          { text: 'پرو $2', callback_data: `ACT:${deviceId}:pro:2.00` },
          { text: 'اولترا $4', callback_data: `ACT:${deviceId}:ultra:4.00` },
        ],
        [
          { text: '❌ رد درخواست', callback_data: `ACT:${deviceId}:REJECT:0` },
        ],
      ],
    };
    setStatus('در حال ارسال درخواست فعال‌سازی...');
    const ok = await sendTelegramMessage(
      `🔔 درخواست فعال‌سازی جدید\nID: ${deviceId}\nطرح درخواستی: ${reqPlan.name}\nمبلغ درخواستی: $${amt.toFixed(2)}`,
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

  if (chatInputEl) {
    chatInputEl.oninput = (e) => {
      chatDraft = e.target.value;
      autoResizeChatInput(e.target);
    };
    chatInputEl.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!isSending) document.getElementById('btnSend')?.click();
      }
    };
  }

  const handleStop = () => {
    if (!isSending) return;
    if (currentAbortController) {
      currentAbortController.abort();
    }
    isSending = false;
    setStatus('', 0);
  };
  const btnStop = document.getElementById('btnStop');
  if (btnStop) btnStop.onclick = handleStop;

  const btnSend = document.getElementById('btnSend');
  if (btnSend) btnSend.onclick = async () => {
    if (isSending) return;
    checkPlanState();
    if (!state.isActivated && (state.baseRequestsUsed || 0) >= MAX_BASE_REQUESTS) {
      showToast('سهمیه ۳ درخواست رایگان به پایان رسید! لطفاً طرح خود را ارتقا دهید.');
      openModal('modalAct');
      return;
    }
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
    const text = (document.getElementById('chatInput')?.value || '').trim();
    if (!text && pendingAttachments.length === 0) return;

    const usedAttachments = [...pendingAttachments];
    pendingAttachments = [];
    chatDraft = '';
    if (chat.messages.length === 0) chat.title = (text || usedAttachments[0]?.name || 'گفتگو').slice(0, 28);
    chat.messages.push({ role: 'user', content: text, attachments: usedAttachments });
    isSending = true;
    scrollToLastUserPrompt = true;
    keepUserPromptAtTop = true;
    currentAbortController = new AbortController();
    saveState(); render();

    const sig = currentAbortController.signal;

    try {
      // ۱. مدل تبدیل متن به صوت جمنای در طرح پرو
      if (isGeminiTtsModel(state.selectedModel)) {
        setStatus('🎙 در حال تبدیل متن به صوت با جمنای...');
        let audioDataUrl = '';
        const ttsCandidates = [state.selectedModel, 'gemini-3.8-flash-tts'].filter((v, i, a) => a.indexOf(v) === i);

        // مسیر ۱: استاندارد OpenAI /v1/audio/speech
        for (const tm of ttsCandidates) {
          if (audioDataUrl || sig.aborted) break;
          try {
            const r = await fetchWithTimeoutAndRetry('https://api.gapgpt.app/v1/audio/speech', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
              body: JSON.stringify({ model: tm, input: text || 'سلام', voice: 'Kore', response_format: 'mp3' }),
            }, sig);
            if (r.ok) {
              const ct = (r.headers.get('content-type') || '').toLowerCase();
              if (ct.includes('application/json')) {
                const j = await r.json();
                const b64 = j?.data || j?.audio?.data || j?.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData?.data;
                if (b64) audioDataUrl = normalizeAudioToPlayableDataUrl(base64ToUint8(b64), 'audio/L16;rate=24000');
                else if (j?.url) audioDataUrl = j.url;
              } else if (!ct.includes('text/html')) {
                const buf = new Uint8Array(await r.arrayBuffer());
                if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
                if (buf.length > 200 && !isHtmlOrJsonBytes(buf)) {
                  audioDataUrl = normalizeAudioToPlayableDataUrl(buf, ct);
                }
              }
            }
          } catch (e) {
            if (sig.aborted || e?.name === 'AbortError') throw e;
          }
        }

        // مسیر ۲: مسیر بومی Gemini v1beta با تبدیل خودکار PCM به WAV قابل پخش
        for (const tm of ttsCandidates) {
          if (audioDataUrl || sig.aborted) break;
          try {
            const nativeRes = await fetchWithTimeoutAndRetry(`https://api.gapgpt.app/v1beta/models/${tm}:generateContent`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
                'x-goog-api-key': apiKey,
              },
              body: JSON.stringify({
                contents: [{ parts: [{ text: text || 'سلام' }] }],
                generationConfig: {
                  responseModalities: ['AUDIO'],
                  speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
                },
              }),
            }, sig);
            if (nativeRes.ok) {
              const nativeJson = await nativeRes.json();
              const inlineData = nativeJson?.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData;
              if (inlineData?.data) {
                audioDataUrl = normalizeAudioToPlayableDataUrl(base64ToUint8(inlineData.data), inlineData.mimeType || 'audio/L16;rate=24000');
              }
            }
          } catch (e) {
            if (sig.aborted || e?.name === 'AbortError') throw e;
          }
        }

        // مسیر ۳: مسیر chat/completions با خروجی صوتی
        if (!audioDataUrl && !sig.aborted) {
          const chatAudioRes = await fetchWithTimeoutAndRetry('https://api.gapgpt.app/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
            body: JSON.stringify({
              model: state.selectedModel,
              modalities: ['text', 'audio'],
              audio: { voice: 'Kore', format: 'mp3' },
              messages: [{ role: 'user', content: text || 'سلام' }],
            }),
          }, sig);
          if (chatAudioRes.ok) {
            const cj = await chatAudioRes.json();
            const aObj = cj?.choices?.[0]?.message?.audio;
            if (aObj?.data) audioDataUrl = normalizeAudioToPlayableDataUrl(base64ToUint8(aObj.data), 'audio/L16;rate=24000');
            else if (aObj?.url) audioDataUrl = aObj.url;
          } else {
            throw new Error(`مدل صوتی جمنای در این مسیر پاسخ نداد (HTTP ${chatAudioRes.status})`);
          }
        }
        if (!audioDataUrl) throw new Error('فایل صوتی از سرور دریافت نشد.');

        if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
        const costUsd = estimateBilledCostUsd(state.selectedModel, 0, 0, 'audio', state.activePlan);
        state.totalSpentUsd = (state.totalSpentUsd || 0) + costUsd;
        state.creditRemainingUsd = Math.max(0, (state.creditRemainingUsd ?? 0) - costUsd);
        state.tokenLogs.unshift({ model: state.selectedModel, in: text.length, out: 0, costUsd, ts: Date.now(), date: todayStr(0), time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }) });
        chat.messages.push({ role: 'assistant', content: 'فایل صوتی جمنای آماده شد:', audio: audioDataUrl, model: state.selectedModel });
        setStatus('صوت آماده شد', 2000);
      }
      // ۲. مدل تولید تصویر در طرح اولترا (dall-e-3)
      else if (state.selectedModel === 'dall-e-3') {
        setStatus('🎨 در حال تولید تصویر...');
        const r = await fetchWithTimeoutAndRetry('https://api.gapgpt.app/v1/images/generations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
          body: JSON.stringify({ model: 'dall-e-3', prompt: text || 'A clean artistic illustration', n: 1, size: '1024x1024' }),
        }, sig);
        const rawText = await r.text();
        if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
        let data = {};
        try { data = JSON.parse(rawText); } catch (e) { throw new Error(`پاسخ نامعتبر (${r.status}): ${rawText.slice(0, 120)}`); }
        if (!r.ok) throw new Error(data.error?.message || `HTTP ${r.status}`);
        const item = data.data?.[0] || {};
        const imgUrl = item.url || (item.b64_json ? `data:image/png;base64,${item.b64_json}` : '');
        const costUsd = estimateBilledCostUsd(state.selectedModel, 0, 0, 'image', state.activePlan);
        state.totalSpentUsd = (state.totalSpentUsd || 0) + costUsd;
        state.creditRemainingUsd = Math.max(0, (state.creditRemainingUsd ?? 0) - costUsd);
        state.tokenLogs.unshift({ model: state.selectedModel, in: text.length, out: 0, costUsd, ts: Date.now(), date: todayStr(0), time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }) });
        chat.messages.push({ role: 'assistant', content: imgUrl ? 'تصویر تولید شد:' : 'تصویری دریافت نشد.', images: imgUrl ? [imgUrl] : [], model: state.selectedModel });
        setStatus('تصویر آماده شد', 2000);
      }
      // ۳. مدل‌های متنی و چندوجهی
      else {
        const doWebSearch = state.webSearchMode === 'on' || (state.webSearchMode === 'auto' && shouldAutoWebSearch(text));
        let liveSearchContext = '';
        if (doWebSearch && text) {
          setStatus('🌐 در حال جستجوی وب...');
          liveSearchContext = await fetchLiveWebSearch(text, sig);
        }

        if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
        setStatus('در حال دریافت پاسخ...');

        const sysPrompt = {
          role: 'system',
          content: 'همیشه فرمول‌ها و معادلات ریاضی را با LaTeX ($...$ و $$...$$) بنویس. هر وقت نمودار یا مقایسه عددی لازم بود، یک بلوک کد با زبان chartjs و JSON معتبر Chart.js (شامل type, data.labels, data.datasets با رنگ‌های واضح روی پس‌زمینه سفید) بنویس تا گرافیکی نمایش داده شود.' +
            (liveSearchContext ? `\n\nنتایج جستجوی زنده وب برای پاسخ دقیق و به‌روز:\n${liveSearchContext}` : ''),
        };

        const apiMessages = [sysPrompt, ...chat.messages.filter(m => !m.stopped).map((m) => {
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

        const makeRequest = async (withSearch) => {
          const body = { model: state.selectedModel, messages: apiMessages };
          if (withSearch && !liveSearchContext) body.web_search_options = { search_context_size: 'medium' };
          return fetchWithTimeoutAndRetry('https://api.gapgpt.app/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
            body: JSON.stringify(body),
          }, sig);
        };

        let r = await makeRequest(doWebSearch);
        if (!r.ok && doWebSearch && !sig.aborted) r = await makeRequest(false);

        const rawText = await r.text();
        if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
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
          ts: Date.now(),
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
      }

      if (!state.isActivated) {
        state.baseRequestsUsed = (state.baseRequestsUsed || 0) + 1;
      }
    } catch (err) {
      if (err?.name === 'AbortError' || sig.aborted) {
        chat.messages.push({ role: 'assistant', content: 'متوقف شد', stopped: true, model: state.selectedModel });
        setStatus('', 0);
      } else {
        chat.messages.push({ role: 'assistant', content: friendlyErrorMessage(err), model: state.selectedModel });
        setStatus('خطا در دریافت پاسخ', 3000);
      }
    }
    isSending = false;
    currentAbortController = null;
    saveState(); render();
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
