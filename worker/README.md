# היועץ: Cloudflare Worker

השרת הקטן שמחבר את צ׳אט היועץ באתר ל־Gemini. הוא קיים כדי שמפתח ה־API לא יהיה בקוד האתר.

## איך זה עובד
1. באתר, אחרי התחברות עם Google, היועץ שולח ל־Worker: את השאלה, את השיחה עד עכשיו, וסיכום מספרים של התקציב.
   **ההערות החופשיות** (שמות חנויות, אנשים וכו׳) **לא נשלחות**.
2. ה־Worker בודק שהבקשה הגיעה מהאתר (`budget-ad361.web.app`) ומטוקן התחברות אמיתי של Firebase,
   ואם הוגדר `ALLOWED_UIDS`, שהמשתמשת ברשימה.
3. ה־Worker מוסיף את הכללים הקבועים (מעשר לא נוגעים, לא מקצצים בהוצאות משתנות, לא משנים נתונים) ושולח ל־Gemini.
4. התשובה חוזרת לצ׳אט. היועץ לא כותב שום דבר לנתונים.

## הגדרה (פעם אחת)
1. **מפתח Gemini:** ב־https://aistudio.google.com ← Get API key ← Create API key. לא לשתף אותו בצ׳אט או בצילום מסך.
2. **Worker:** ב־https://dash.cloudflare.com ← Workers & Pages ← Create ← Worker, בשם `budget-advisor` ← Deploy.
   אחר כך Edit code, מחליפים את כל הקוד בתוכן של `advisor.js` ← Deploy.
3. **סודות ומשתנים:** ב־Worker ← Settings ← Variables and Secrets:
   - `GEMINI_KEY` מסוג **Secret**: המפתח מסעיף 1.
   - `ALLOWED_UIDS` מסוג Text (מומלץ): ה־User UID שלך מ־Firebase Console ← Authentication ← Users. כך רק את יכולה להשתמש ביועץ.
   - `GEMINI_MODEL` (לא חובה): ברירת המחדל `gemini-flash-latest`.
4. מעתיקים את כתובת ה־Worker (`https://budget-advisor.….workers.dev`) ושמים אותה ב־`ADVISOR_URL` ב־`public/index.html`.

עם wrangler: `cd worker && npx wrangler deploy && npx wrangler secret put GEMINI_KEY`.

## בדיקות
`node worker/advisor.test.mjs`: בודק טוקן (חתימה, פרויקט, תוקף), מקור הבקשה, `ALLOWED_UIDS` ושהכללים נשלחים, בלי רשת.

## פרטיות
במסלול החינמי של Gemini, Google רשאית להשתמש במה שנשלח כדי לשפר את המוצרים שלה.
לכן נשלחים רק סיכומי מספרים, ובפרויקט הזה משתמשים בנתונים סינתטיים בלבד.
