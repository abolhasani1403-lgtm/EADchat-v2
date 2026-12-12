export const ADMIN_SECRET = 'EAD-2026-SECRET';

export const ENCRYPTED_KEY = [54,42,105,27,71,100,86,96,97,31,11,5,21,12,3,32,34,30,101,66,125,91,98,95,20,63,23,51,116,27,124,43,14,111,75,103,71,122,70,102,16,53,4,119,54,29,12,41,97,92,120];

export const TELEGRAM_BOT_TOKEN = '9268873402:AAHy-1sQUXoc2swoFuUnMSJJz-uDcTbHwN8';
export const TELEGRAM_CHAT_ID = '1547107347';

export const MODELS_LOCKED = true;

export const PLAN_ORDER = ['free', 'plus', 'pro', 'ultra'];

export const DEFAULT_PRICE_PER_1M = { input: 1.0, output: 1.0 };

export const MODEL_PRICING_PER_1M = {
  'gpt-6-luna': { input: 0.10, output: 0.50 },
  'claude-haiku-5-5': { input: 0.10, output: 0.50 },
  'gpt-5.4-nano': { input: 0.20, output: 1.25 },
  'gemini-4-hydrogen': { input: 1.50, output: 7.50 },
  'claude-opus-5-5': { input: 4.00, output: 20.00 },
};

// اعتبار کل هر طرح بر مبنای دلار (رایگان ۰.۲ دلار و هر سطح ۲ برابر)
export const PLANS = {
  free: {
    name: 'رایگان',
    creditUsd: 0.20,
    models: ['gpt-6-luna', 'claude-haiku-5-5'],
  },
  plus: {
    name: 'پلاس',
    creditUsd: 0.40,
    models: ['gpt-5.4-nano'],
  },
  pro: {
    name: 'پرو',
    creditUsd: 0.80,
    models: ['gemini-4-hydrogen'],
  },
  ultra: {
    name: 'اولترا',
    creditUsd: 1.60,
    models: ['claude-opus-5-5'],
  },
};
