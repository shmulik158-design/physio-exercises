# בניית חבילת ביקורת חיצונית

מריצים מתוך תיקיית הפרויקט (הפלט נכתב לשולחן העבודה, בתיקייה "חבילת ביקורת - מאגר תרגילים"):

```
node tools/review-package/audit.js . > audit.json
node tools/review-package/build-package.js . audit.json "חבילת ביקורת - מאגר תרגילים"
python tools/review-package/make_sheets.py .
```

`audit.js` = בדיקה מכנית (סכמה, מינונים, ציוד מול טקסט, שמות, כפילויות, אגדים, כיסוי). `build-package.js` = הפרומפט, ההקשר, ה-CSV והדוח. `make_sheets.py` = גיליונות תמונות עם מזהים. אחרי שינוי במאגר — להריץ מחדש, ולמחוק את audit.json.
