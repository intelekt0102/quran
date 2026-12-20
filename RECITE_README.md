# Qiroat bilan ochish (Tarteel uslubida)

Oyatlar yopiq bo'lganda mikrofonga qiroat qilasiz.
To'g'ri o'qisangiz, oyat ochiladi va keyingi oyatga o'tadi.
Xato o'qisangiz, oyat yopiq qoladi va xato so'zlar ko'rsatiladi.

## Qanday ishlaydi

1. Ilova ovozingizni yozib oladi (bitta oyat).
2. Ovoz serverga (Hugging Face Space) yuboriladi.
3. Server Whisper modeli bilan ovozni matnga aylantiradi
   va oyat matni bilan so'zma-so'z solishtiradi.
4. Javob "to'g'ri" bo'lsa, oyat ochiladi.

Fayllar:

- `recite_check.js` — ilovadagi yangi funksiya (asl kodga tegmaydi).
- `recite-server/` — server kodi (Hugging Face Space uchun).

## 1-qadam: serverni ishga tushirish (bepul)

1. huggingface.co saytiga kiring.
2. Rasmingiz → **New Space**. Nomi: `quran-checker`. SDK: **Gradio**.
   Hardware: **CPU basic (free)**. **Create Space** ni bosing.
3. **Files** → **Add file** → **Upload files**.
   `recite-server` papkasidagi fayllarni yuklang:
   `app.py`, `checker.py`, `quran_text.py`, `requirements.txt`,
   `packages.txt`, `README.md`. **Commit** ni bosing.
4. Sahifada **Running** chiqquncha kuting (birinchi marta bir necha daqiqa).
5. Space manzilini oling: `https://FOYDALANUVCHI-quran-checker.hf.space`
   (Space sahifasida **⋮ → Embed this Space** ichida "Direct URL").
6. Tekshirish: brauzerda `https://FOYDALANUVCHI-quran-checker.hf.space/api/health`
   ni oching. `{"ok": true, ...}` chiqsa, server ishlayapti.
   Birinchi marta model yuklanadi, 1-2 daqiqa kutish mumkin.

## 2-qadam: manzilni ilovaga yozish

`recite_check.js` faylining boshida:

```js
const RECITE_API_URL = "https://FOYDALANUVCHI-quran-checker.hf.space";
```

Saqlang va GitHub'ga yuklang. (Sinab ko'rish uchun brauzer konsolida ham
yozish mumkin: `localStorage.setItem("reciteApiUrl", "https://...")`.)

## Foydalanish

- Pastki chap paneldagi 🎙✓ tugmasini bosing (yoki **Q**).
  Oyatlar o'zi yopiladi va mikrofon yoqiladi.
- Yashil chiziqli oyatni o'qing. Tugatgach 2 soniya jim turing,
  yoki **Enter** / «Тугатдим» ni bosing.
- Boshqa oyatni o'qimoqchi bo'lsangiz, o'sha oyat ustiga bosing.
- «Кейингиси» — oyatni ochmasdan keyingisiga o'tish.
- «Кўрсатма» — oyatni 3 soniya ko'rsatadi (to'g'ri hisoblanmaydi).
- Sahifa tugasa, keyingi sahifaga o'ting, davom etadi.
- **L** (yopish) bosilsa, ochilgan oyatlar yana yopiladi.
- Rejim yoqilganda qori ovozi o'ynamaydi (mikrofonga tushmasligi uchun).

## Bilish kerak

- Model faqat **so'zlarni** tekshiradi, tajvidni (madd, g'unna) emas.
- Model ba'zan adashadi. Yaxshiroq natija uchun kattaroq model va GPU kerak
  (Space **Settings → Variables** da `MODEL_ID`).
- Bepul server sekinroq: bitta oyatni tekshirish bir necha soniya oladi.
  Space 48 soat ishlatilmasa uxlaydi, keyin birinchi so'rov 1-2 daqiqa oladi.
- Ovoz faqat tekshirish uchun yuboriladi, serverda saqlanmaydi.
- Sozlamalar:
  - `recite_check.js` boshida `SILENCE_MS` — qancha jimlikdan keyin tekshiradi.
  - Space **Variables**: `PASS_ALLOW_CLOSE=0` — qattiqroq tekshirish
    (deyarli to'g'ri so'z ham xato hisoblanadi).
  - Space **Variables**: `ALLOWED_ORIGINS=https://saytingiz-manzili` —
    serverdan faqat sizning saytingiz foydalana oladi.
