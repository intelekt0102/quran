# Qiroat bilan ochish (Tarteel uslubida)

Oyatlar yopiq bo'lganda mikrofonni bir marta yoqasiz va to'xtamasdan o'qiysiz.
Har bir oyat to'g'ri o'qilishi bilan o'zi ochiladi — hech narsa bosish shart emas.
Xato o'qilgan oyat yopiq qoladi (qizil), xato so'zlar panelda ko'rsatiladi.

Hammasi brauzerning o'zida ishlaydi. Server kerak emas, bepul.
Ovozingiz hech qayerga yuborilmaydi.

## Qanday ishlaydi

1. Ilova ovozingizni tinglaydi. Qisqa to'xtashda (vaqf) shu bo'lakni darrov
   tekshirishga yuboradi — siz keyingi so'zlarni o'qiyotganingizda.
2. `recite_worker.js` Whisper modeli bilan ovozni matnga aylantiradi
   (model: `omartariq612/whisper-tiny-ar-quran-onnx`, Qur'on qiroatiga o'rgatilgan).
   Og'ir qismi (encoder) videokartada (WebGPU), qolgani protsessorda ishlaydi.
3. `recite_core.js` matnni oyat bilan so'zma-so'z solishtiradi
   (harakatlarsiz, أ إ آ ٱ → ا, ة → ه, ى → ي).
4. Eshitilgan so'zlar joriy oyat va keyingi oyat bilan solishtiriladi. Joriy oyat
   tugashi bilan baholanadi: to'g'ri bo'lsa ochiladi, xato bo'lsa yopiq qoladi.
   Ortib qolgan so'zlar keyingi oyatga o'tadi, tinglash to'xtamaydi.

Oyat matni jsDelivr orqali olinadi (`fawazahmed0/quran-api`, "quran-simple")
va brauzerda saqlanadi.

## Fayllar

- `recite_check.js` — tugma, panel, mikrofon, oyatni ochish (asl kodga tegmaydi).
- `recite_core.js` — so'zma-so'z solishtirish.
- `recite_worker.js` — model (alohida oqimda, sahifa qotmasligi uchun).

## Foydalanish

- Pastki chap paneldagi 🎙✓ tugmasini bosing (yoki **Q**).
  Oyatlar o'zi yopiladi va mikrofon yoqiladi.
- Birinchi marta model yuklanadi (taxminan 120 MB, bir necha daqiqa).
  Keyin brauzer keshidan tez ochiladi.
- Yashil chiziqli oyatdan boshlab o'qiyvering. To'g'ri o'qilgan oyatlar
  ketma-ket o'zi ochiladi.
- Xato o'qilgan oyat qizil bo'lib yopiq qoladi. Uni bosib, qayta o'qish mumkin.
- To'xtab 2.5 soniya jim tursangiz, joriy oyat shu paytgacha o'qilgani bo'yicha
  baholanadi (yoki **Enter** ni bosing).
- Boshqa oyatni o'qimoqchi bo'lsangiz, o'sha oyat ustiga bosing.
- «Кейингиси» — oyatni ochmasdan keyingisiga o'tish.
- «Кўрсатма» — oyatni 3 soniya ko'rsatadi (to'g'ri hisoblanmaydi).
- Sahifa tugasa, keyingi sahifaga o'ting, davom etadi.
- **L** (yopish) bosilsa, ochilgan oyatlar yana yopiladi.
- Rejim yoqilganda qori ovozi o'ynamaydi (mikrofonga tushmasligi uchun).

## Bilish kerak

- Model faqat **so'zlarni** tekshiradi, tajvidni (madd, g'unna) emas.
- Model kichik (Whisper tiny), ba'zan adashadi.
- Tezlik videokartaga bog'liq. WebGPU bo'lmagan brauzerda (masalan, eski telefon)
  sekinroq bo'ladi.
- `recite_check.js` boshidagi sozlamalar:
  - `SILENCE_MS` — qancha jimlikdan keyin joriy oyat baholanadi;
  - `PAUSE_MS` — qancha to'xtashda bo'lak kesilib tekshiriladi;
  - `ALLOW_CLOSE` — `false` bo'lsa, "deyarli to'g'ri" so'z ham xato hisoblanadi.
