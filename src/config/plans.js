// رمز مشترک بین برنامه و پنل سازنده (در صورت تغییر، در پنل سازنده هم همین مقدار را وارد کنید)
export const ADMIN_SECRET = 'EAD-2026-SECRET';

// آرایه خروجی کلید GapGPT را از بخش ۲ پنل سازنده کپی و اینجا جایگزین کنید:
export const ENCRYPTED_KEY = [];

// پس از تکمیل لیست مدل‌ها، true بگذارید تا در APK نهایی هیچ کاربری نتواند مدل‌ها را تغییر دهد
export const MODELS_LOCKED = true;

export const PLANS = {
  free: {
    name: 'رایگان',
    limit: 15,
    windowHours: 24,
    models: ['gpt-6-luna', 'claude-haiku-5-5'],
  },
  plus: {
    name: 'پلاس',
    limit: 25,
    windowHours: 6,
    models: ['gpt-5.4-nano'],
  },
  pro: {
    name: 'پرو',
    limit: 50,
    windowHours: 6,
    models: ['gemini-4-hydrogen'],
  },
  ultra: {
    name: 'اولترا',
    limit: 100,
    windowHours: 6,
    models: ['claude-opus-5-5'],
  },
};
