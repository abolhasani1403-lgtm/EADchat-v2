export const ADMIN_SECRET = 'EAD-2026-SECRET';

export const ENCRYPTED_KEY = [54,42,105,27,71,100,86,96,97,31,11,5,21,12,3,32,34,30,101,66,125,91,98,95,20,63,23,51,116,27,124,43,14,111,75,103,71,122,70,102,16,53,4,119,54,29,12,41,97,92,120];

export const TELEGRAM_BOT_TOKEN = '9268873402:AAHy-1sQUXoc2swoFuUnMSJJz-uDcTbHwN8';
export const TELEGRAM_CHAT_ID = '1547107347';

export const MODELS_LOCKED = true;
export const DEFAULT_MODEL = 'gpt-6-luna';
export const MAX_BASE_REQUESTS = 3;

// ضریب نهایی هزینه مصرف (3.5x مطابق AdminConfig.java)
export const COST_MARKUP = 3.5;

// ضرایب سطوح مطابق Plans.java (در رابط کاربری و تلگرام مخفی می‌ماند)
export const TIER_CHARGE_FACTORS = {
  base: 0.80,
  plus: 0.85,
  pro: 0.90,
  ultra: 0.95,
};

export const PLAN_ORDER = ['base', 'plus', 'pro', 'ultra'];

export const DEFAULT_PRICE_PER_1M = { input: 1.0, output: 1.0 };

// لیست مدل‌های استعلام‌شده از GapGPT (مدل متن به صوت جمنای جایگزین GPT TTS شده است)
export const MODEL_PRICING_PER_1M = {
  'gpt-6-luna': { input: 0.10, output: 0.50 },
  'claude-haiku-5-5': { input: 0.10, output: 0.50 },
  'gpt-5.4-nano': { input: 0.20, output: 1.25 },
  'gemini-3.8-flash': { input: 0.30, output: 1.50 },
  'deepseek-v4.1-flash': { input: 0.15, output: 0.75 },
  'gemini-4-hydrogen': { input: 1.50, output: 7.50 },
  'gpt-6.2-sol': { input: 1.25, output: 5.00 },
  'claude-sonnet-5-5': { input: 3.00, output: 15.00 },
  'gemini-2.5-flash-preview-tts': { input: 0.50, output: 10.00 },
  'claude-opus-5-5': { input: 4.00, output: 20.00 },
  'gpt-6-astra': { input: 5.00, output: 20.00 },
  'gemini-4-neon': { input: 3.50, output: 14.00 },
  'dall-e-3': { input: 0.00, output: 0.00 },
};

export const MODEL_TAGS = {
  'gemini-2.5-flash-preview-tts': '🎙 تبدیل متن به صوت جمنای',
  'dall-e-3': '🎨 تولید تصویر',
};

export function isGeminiTtsModel(modelName) {
  return String(modelName || '').toLowerCase().includes('tts');
}

export function lookupRate(modelName) {
  const key = String(modelName || '').toLowerCase().trim();
  if (MODEL_PRICING_PER_1M[key]) return MODEL_PRICING_PER_1M[key];
  if (key.includes('luna') || key.includes('haiku') || key.includes('small') || key.includes('nano') || key.includes('flash')) {
    return { input: 0.20, output: 1.00 };
  }
  if (key.includes('hydrogen') || key.includes('sol') || key.includes('terra') || key.includes('sonnet')) {
    return { input: 1.50, output: 7.50 };
  }
  if (key.includes('opus') || key.includes('astra') || key.includes('neon')) {
    return { input: 4.00, output: 20.00 };
  }
  return DEFAULT_PRICE_PER_1M;
}

export function estimateBilledCostUsd(modelName, promptTokens, completionTokens, kind = 'text', tier = 'base') {
  let base = 0;
  if (kind === 'image') {
    base = 0.04;
  } else if (kind === 'audio') {
    base = 0.015;
  } else {
    const rate = lookupRate(modelName);
    base = ((promptTokens * rate.input) + (completionTokens * rate.output)) / 1000000;
  }
  const baseCost = Math.max(0.0001, base * COST_MARKUP);
  const factor = TIER_CHARGE_FACTORS[tier] || TIER_CHARGE_FACTORS.base;
  return baseCost / factor;
}

export const PLANS = {
  base: {
    name: 'پایه (Base)',
    shortName: 'Base',
    minUsd: 0,
    creditUsd: 0.20,
    models: ['gpt-6-luna', 'claude-haiku-5-5'],
  },
  plus: {
    name: 'پلاس',
    shortName: 'Plus',
    minUsd: 1.00,
    creditUsd: 1.00,
    models: ['gpt-5.4-nano', 'gemini-3.8-flash', 'deepseek-v4.1-flash', 'claude-haiku-5-5'],
  },
  pro: {
    name: 'پرو',
    shortName: 'Pro',
    minUsd: 2.00,
    creditUsd: 2.00,
    models: ['gemini-4-hydrogen', 'gpt-6.2-sol', 'claude-sonnet-5-5', 'gemini-2.5-flash-preview-tts'],
  },
  ultra: {
    name: 'اولترا',
    shortName: 'Ultra',
    minUsd: 4.00,
    creditUsd: 4.00,
    models: ['claude-opus-5-5', 'gpt-6-astra', 'gemini-4-neon', 'dall-e-3'],
  },
};
