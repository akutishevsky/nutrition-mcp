// Variables used by Scriptable.
// icon-color: green; icon-glyph: leaf;
// NutriBar v9 · On target at 95–105%, amber above 105%, red from 120%.
// NutriBar for Scriptable · Run once in the app to connect. Never paste a key into the source.
// Widget parameter: leave blank to follow iOS, or enter "light" / "dark".
// Optional wallpaper visibility from 0% to 100%, e.g. "dark 40%" or "73%".
// Add "solid" for an opaque card, e.g. "dark solid".
/* global args SFSymbol, DrawContext, Point, Path, Rect, Device, config, Keychain, Alert, Safari, Color, Font, Size, ListWidget, URLScheme, Script */
const BASE = "https://nutrition-mcp.com";
// The Mac build also reads this catalog. Keep the widget self-contained.
const catalog = JSON.parse(`
{
  "en": {
    "invalid": "Invalid or expired key",
    "denied": "Read access denied",
    "retry": "Try again later",
    "offline": "Sync unavailable",
    "cancel": "Cancel",
    "connect": "Connect NutriBar",
    "setup": "Create a key under API → API keys in the dashboard, then paste it below.",
    "paste": "Paste API key",
    "verify": "Connect",
    "dashboard": "Open dashboard",
    "vault": "Check your key and keychain access.",
    "empty": "No data",
    "average": "Avg",
    "today": "Today",
    "title": "Today’s nutrition",
    "cached": "Cached",
    "disconnected": "Not connected",
    "tap": "Open NutriBar to connect",
    "kcal": "kcal",
    "goal": "Goal",
    "noGoal": "No goal",
    "over": "Over by",
    "left": "Remaining",
    "credit": "Before activity credit",
    "protein": "Protein",
    "carbs": "Carbs",
    "fat": "Fat",
    "water": "Water",
    "activity": "Active energy",
    "weight": "Weight",
    "caloriesWeek": "Calories · 7 days",
    "weightWeek": "Weight · 7 days",
    "updated": "Updated",
    "medium": "Medium preview",
    "small": "Small preview",
    "large": "Large preview",
    "change": "Change API key",
    "disconnect": "Disconnect",
    "confirm": "Disconnect?",
    "clearHelp": "Clear the key and cache. Revoke the key from the dashboard to stop access.",
    "clear": "Clear",
    "demo": "Demo",
    "loading": "Waiting for data",
    "refresh": "Refresh",
    "back": "Back",
    "settings": "Connection settings",
    "storage": "The key is saved in Keychain. Refreshes on open and every 15 minutes. Successful reads renew access for seven days.",
    "remove": "Remove local key",
    "quit": "Quit",
    "consumed": "kcal consumed",
    "edit": "Edit",
    "pasteAction": "Paste",
    "selectAll": "Select All",
    "name": "Nutrition"
  },
  "zh": {
    "invalid": "密钥无效或已过期",
    "denied": "缺少读取权限",
    "retry": "请稍后重试",
    "offline": "暂时无法同步",
    "cancel": "取消",
    "connect": "连接 NutriBar",
    "setup": "打开营养面板，在「API → API 密钥」创建密钥并粘贴到下方。",
    "paste": "粘贴 API 密钥",
    "verify": "连接",
    "dashboard": "打开营养面板",
    "vault": "请检查密钥和钥匙串访问权限。",
    "empty": "未记录",
    "average": "均值",
    "today": "今天",
    "title": "今日营养",
    "cached": "缓存",
    "disconnected": "尚未连接",
    "tap": "打开 NutriBar 连接账号",
    "kcal": "千卡",
    "goal": "目标",
    "noGoal": "未设目标",
    "over": "超出目标",
    "left": "剩余热量",
    "credit": "未计运动抵扣",
    "protein": "蛋白质",
    "carbs": "碳水",
    "fat": "脂肪",
    "water": "饮水",
    "activity": "活动消耗",
    "weight": "体重",
    "caloriesWeek": "近 7 天热量",
    "weightWeek": "近 7 天体重",
    "updated": "更新于",
    "medium": "预览中号",
    "small": "预览小号",
    "large": "预览大号",
    "change": "更换密钥",
    "disconnect": "断开连接",
    "confirm": "断开连接？",
    "clearHelp": "清除密钥和缓存。要撤销密钥，请到营养面板操作。",
    "clear": "清除",
    "demo": "示例",
    "loading": "等待同步",
    "refresh": "刷新",
    "back": "返回",
    "settings": "连接设置",
    "storage": "密钥保存在钥匙串。打开时及每隔 15 分钟自动刷新，每次成功读取后续期 7 天。",
    "remove": "清除本机密钥",
    "quit": "退出",
    "consumed": "已摄入 · 千卡",
    "edit": "编辑",
    "pasteAction": "粘贴",
    "selectAll": "全选",
    "name": "营养"
  },
  "de": {
    "invalid": "Schlüssel ungültig oder abgelaufen",
    "denied": "Kein Lesezugriff",
    "retry": "Später erneut versuchen",
    "offline": "Sync nicht verfügbar",
    "cancel": "Abbrechen",
    "connect": "NutriBar verbinden",
    "setup": "Erstelle im Dashboard unter API → API-Schlüssel einen Schlüssel und füge ihn unten ein.",
    "paste": "API-Schlüssel einfügen",
    "verify": "Verbinden",
    "dashboard": "Dashboard öffnen",
    "vault": "Prüfe Schlüssel und Schlüsselbundzugriff.",
    "empty": "Keine Daten",
    "average": "Ø",
    "today": "Heute",
    "title": "Ernährung heute",
    "cached": "Gespeichert",
    "disconnected": "Nicht verbunden",
    "tap": "NutriBar zum Verbinden öffnen",
    "kcal": "kcal",
    "goal": "Ziel",
    "noGoal": "Kein Ziel",
    "over": "Darüber",
    "left": "Übrig",
    "credit": "Ohne Aktivitätsbonus",
    "protein": "Eiweiß",
    "carbs": "Kohlenhydrate",
    "fat": "Fett",
    "water": "Wasser",
    "activity": "Aktivenergie",
    "weight": "Gewicht",
    "caloriesWeek": "Kalorien · 7 Tage",
    "weightWeek": "Gewicht · 7 Tage",
    "updated": "Stand",
    "medium": "Vorschau mittel",
    "small": "Vorschau klein",
    "large": "Vorschau groß",
    "change": "Schlüssel ändern",
    "disconnect": "Trennen",
    "confirm": "Verbindung trennen?",
    "clearHelp": "Schlüssel und Cache löschen. Widerrufe den Schlüssel im Dashboard, um den Zugriff zu beenden.",
    "clear": "Löschen",
    "demo": "Demo",
    "loading": "Warte auf Daten",
    "refresh": "Aktualisieren",
    "back": "Zurück",
    "settings": "Verbindung",
    "storage": "Der Schlüssel liegt im Schlüsselbund. Aktualisierung beim Öffnen und alle 15 Minuten. Jeder erfolgreiche Abruf verlängert den Zugriff auf sieben Tage.",
    "remove": "Schlüssel entfernen",
    "quit": "Beenden",
    "consumed": "kcal verzehrt",
    "edit": "Bearbeiten",
    "pasteAction": "Einsetzen",
    "selectAll": "Alles auswählen",
    "name": "Ernährung"
  },
  "es": {
    "invalid": "Clave no válida o caducada",
    "denied": "Sin permiso de lectura",
    "retry": "Inténtalo más tarde",
    "offline": "Sin sincronización",
    "cancel": "Cancelar",
    "connect": "Conectar NutriBar",
    "setup": "Crea una clave en API → Claves de API en el panel y pégala aquí.",
    "paste": "Pegar clave de API",
    "verify": "Conectar",
    "dashboard": "Abrir panel",
    "vault": "Comprueba la clave y el acceso al llavero.",
    "empty": "Sin datos",
    "average": "Media",
    "today": "Hoy",
    "title": "Nutrición de hoy",
    "cached": "En caché",
    "disconnected": "Sin conexión",
    "tap": "Abre NutriBar para conectar",
    "kcal": "kcal",
    "goal": "Objetivo",
    "noGoal": "Sin objetivo",
    "over": "Exceso",
    "left": "Restantes",
    "credit": "Sin ajuste por actividad",
    "protein": "Proteína",
    "carbs": "Carbohidratos",
    "fat": "Grasa",
    "water": "Agua",
    "activity": "Energía activa",
    "weight": "Peso",
    "caloriesWeek": "Calorías · 7 días",
    "weightWeek": "Peso · 7 días",
    "updated": "Actualizado",
    "medium": "Vista mediana",
    "small": "Vista pequeña",
    "large": "Vista grande",
    "change": "Cambiar clave",
    "disconnect": "Desconectar",
    "confirm": "¿Desconectar?",
    "clearHelp": "Se borrarán la clave y la caché. Revoca la clave en el panel para quitar el acceso.",
    "clear": "Borrar",
    "demo": "Demo",
    "loading": "Esperando datos",
    "refresh": "Actualizar",
    "back": "Volver",
    "settings": "Conexión",
    "storage": "La clave se guarda en el llavero. Se actualiza al abrir y cada 15 minutos. Cada lectura correcta renueva el acceso por siete días.",
    "remove": "Borrar clave local",
    "quit": "Salir",
    "consumed": "kcal ingeridas",
    "edit": "Editar",
    "pasteAction": "Pegar",
    "selectAll": "Seleccionar todo",
    "name": "Nutrición"
  },
  "fr": {
    "invalid": "Clé invalide ou expirée",
    "denied": "Lecture refusée",
    "retry": "Réessaie plus tard",
    "offline": "Synchronisation indisponible",
    "cancel": "Annuler",
    "connect": "Connecter NutriBar",
    "setup": "Crée une clé dans API → Clés API du tableau de bord, puis colle-la ici.",
    "paste": "Coller la clé API",
    "verify": "Connecter",
    "dashboard": "Tableau de bord",
    "vault": "Vérifie ta clé et l’accès au trousseau.",
    "empty": "Aucune donnée",
    "average": "Moy.",
    "today": "Aujourd’hui",
    "title": "Nutrition du jour",
    "cached": "En cache",
    "disconnected": "Non connecté",
    "tap": "Ouvre NutriBar pour te connecter",
    "kcal": "kcal",
    "goal": "Objectif",
    "noGoal": "Sans objectif",
    "over": "Dépassement",
    "left": "Restant",
    "credit": "Sans bonus d’activité",
    "protein": "Protéines",
    "carbs": "Glucides",
    "fat": "Lipides",
    "water": "Eau",
    "activity": "Énergie active",
    "weight": "Poids",
    "caloriesWeek": "Calories · 7 jours",
    "weightWeek": "Poids · 7 jours",
    "updated": "Mise à jour",
    "medium": "Aperçu moyen",
    "small": "Petit aperçu",
    "large": "Grand aperçu",
    "change": "Changer de clé",
    "disconnect": "Déconnecter",
    "confirm": "Déconnecter ?",
    "clearHelp": "Efface la clé et le cache. Révoque la clé dans le tableau de bord pour couper l’accès.",
    "clear": "Effacer",
    "demo": "Démo",
    "loading": "En attente",
    "refresh": "Actualiser",
    "back": "Retour",
    "settings": "Connexion",
    "storage": "Clé enregistrée dans le trousseau. Actualisation à l’ouverture et toutes les 15 minutes. Chaque lecture réussie renouvelle l’accès pour sept jours.",
    "remove": "Retirer la clé",
    "quit": "Quitter",
    "consumed": "kcal ingérées",
    "edit": "Édition",
    "pasteAction": "Coller",
    "selectAll": "Tout sélectionner",
    "name": "Nutrition"
  },
  "nl": {
    "invalid": "Ongeldige of verlopen sleutel",
    "denied": "Geen leestoegang",
    "retry": "Probeer later opnieuw",
    "offline": "Synchronisatie mislukt",
    "cancel": "Annuleren",
    "connect": "NutriBar verbinden",
    "setup": "Maak op het dashboard een sleutel via API → API-sleutels en plak die hieronder.",
    "paste": "API-sleutel plakken",
    "verify": "Verbinden",
    "dashboard": "Dashboard openen",
    "vault": "Controleer je sleutel en toegang tot de sleutelhanger.",
    "empty": "Geen gegevens",
    "average": "Gem.",
    "today": "Vandaag",
    "title": "Voeding vandaag",
    "cached": "Opgeslagen",
    "disconnected": "Niet verbonden",
    "tap": "Open NutriBar om te verbinden",
    "kcal": "kcal",
    "goal": "Doel",
    "noGoal": "Geen doel",
    "over": "Boven doel",
    "left": "Resterend",
    "credit": "Zonder activiteitsbonus",
    "protein": "Eiwit",
    "carbs": "Koolhydraten",
    "fat": "Vet",
    "water": "Water",
    "activity": "Actieve energie",
    "weight": "Gewicht",
    "caloriesWeek": "Calorieën · 7 dagen",
    "weightWeek": "Gewicht · 7 dagen",
    "updated": "Bijgewerkt",
    "medium": "Middelgroot voorbeeld",
    "small": "Klein voorbeeld",
    "large": "Groot voorbeeld",
    "change": "Sleutel wijzigen",
    "disconnect": "Loskoppelen",
    "confirm": "Loskoppelen?",
    "clearHelp": "Verwijder de sleutel en cache. Trek de sleutel in op het dashboard om toegang te stoppen.",
    "clear": "Wissen",
    "demo": "Demo",
    "loading": "Wachten op gegevens",
    "refresh": "Vernieuwen",
    "back": "Terug",
    "settings": "Verbinding",
    "storage": "De sleutel staat in de sleutelhanger. Vernieuwt bij openen en elke 15 minuten. Na elke geslaagde lezing blijft de sleutel zeven dagen geldig.",
    "remove": "Sleutel wissen",
    "quit": "Stop",
    "consumed": "kcal gegeten",
    "edit": "Wijzig",
    "pasteAction": "Plak",
    "selectAll": "Selecteer alles",
    "name": "Voeding"
  },
  "pl": {
    "invalid": "Klucz nieprawidłowy lub wygasł",
    "denied": "Brak uprawnień do odczytu",
    "retry": "Spróbuj później",
    "offline": "Błąd synchronizacji",
    "cancel": "Anuluj",
    "connect": "Połącz NutriBar",
    "setup": "W panelu wybierz API → Klucze API. Utwórz klucz i wklej go poniżej.",
    "paste": "Wklej klucz API",
    "verify": "Połącz",
    "dashboard": "Otwórz panel",
    "vault": "Sprawdź klucz i dostęp do pęku kluczy.",
    "empty": "Brak danych",
    "average": "Śr.",
    "today": "Dzisiaj",
    "title": "Dzisiejsze spożycie",
    "cached": "Z pamięci",
    "disconnected": "Brak połączenia",
    "tap": "Otwórz NutriBar, aby połączyć",
    "kcal": "kcal",
    "goal": "Cel",
    "noGoal": "Brak celu",
    "over": "Powyżej celu",
    "left": "Pozostało",
    "credit": "Bez korekty za ruch",
    "protein": "Białko",
    "carbs": "Węglowodany",
    "fat": "Tłuszcz",
    "water": "Woda",
    "activity": "Energia aktywna",
    "weight": "Masa ciała",
    "caloriesWeek": "Kalorie · 7 dni",
    "weightWeek": "Masa ciała · 7 dni",
    "updated": "Aktualizacja",
    "medium": "Średni podgląd",
    "small": "Mały podgląd",
    "large": "Duży podgląd",
    "change": "Zmień klucz",
    "disconnect": "Rozłącz",
    "confirm": "Rozłączyć?",
    "clearHelp": "Usuń klucz i pamięć podręczną. Aby cofnąć dostęp, unieważnij klucz w panelu.",
    "clear": "Usuń",
    "demo": "Demo",
    "loading": "Czekam na dane",
    "refresh": "Odśwież",
    "back": "Wstecz",
    "settings": "Połączenie",
    "storage": "Klucz jest w pęku kluczy. Odświeżanie przy otwarciu i co 15 minut. Każdy udany odczyt przedłuża dostęp na siedem dni.",
    "remove": "Usuń klucz",
    "quit": "Zakończ",
    "consumed": "spożyte kcal",
    "edit": "Edycja",
    "pasteAction": "Wklej",
    "selectAll": "Zaznacz wszystko",
    "name": "Żywienie"
  },
  "it": {
    "invalid": "Chiave non valida o scaduta",
    "denied": "Lettura negata",
    "retry": "Riprova più tardi",
    "offline": "Sincronizzazione non riuscita",
    "cancel": "Annulla",
    "connect": "Collega NutriBar",
    "setup": "Nella dashboard scegli API → Chiavi API, crea una chiave e incollala qui.",
    "paste": "Incolla chiave API",
    "verify": "Collega",
    "dashboard": "Apri dashboard",
    "vault": "Verifica la chiave e l’accesso al portachiavi.",
    "empty": "Nessun dato",
    "average": "Media",
    "today": "Oggi",
    "title": "Nutrizione di oggi",
    "cached": "In cache",
    "disconnected": "Non connesso",
    "tap": "Apri NutriBar per connetterti",
    "kcal": "kcal",
    "goal": "Obiettivo",
    "noGoal": "Nessun obiettivo",
    "over": "In eccesso",
    "left": "Rimanenti",
    "credit": "Senza bonus attività",
    "protein": "Proteine",
    "carbs": "Carboidrati",
    "fat": "Grassi",
    "water": "Acqua",
    "activity": "Energia attiva",
    "weight": "Peso",
    "caloriesWeek": "Calorie · 7 giorni",
    "weightWeek": "Peso · 7 giorni",
    "updated": "Aggiornato",
    "medium": "Anteprima media",
    "small": "Anteprima piccola",
    "large": "Anteprima grande",
    "change": "Cambia chiave",
    "disconnect": "Disconnetti",
    "confirm": "Disconnettere?",
    "clearHelp": "Elimina la chiave e la cache. Revoca la chiave nella dashboard per bloccare l’accesso.",
    "clear": "Elimina",
    "demo": "Demo",
    "loading": "In attesa dei dati",
    "refresh": "Aggiorna",
    "back": "Indietro",
    "settings": "Connessione",
    "storage": "Chiave salvata nel portachiavi. Aggiornamento all’apertura e ogni 15 minuti. Ogni lettura riuscita rinnova l’accesso per sette giorni.",
    "remove": "Elimina chiave",
    "quit": "Esci",
    "consumed": "kcal assunte",
    "edit": "Modifica",
    "pasteAction": "Incolla",
    "selectAll": "Seleziona tutto",
    "name": "Nutrizione"
  },
  "uk": {
    "invalid": "Ключ недійсний або прострочений",
    "denied": "Немає прав на читання",
    "retry": "Спробуй пізніше",
    "offline": "Не вдалося оновити",
    "cancel": "Скасувати",
    "connect": "Під’єднати NutriBar",
    "setup": "На панелі вибери API → Ключі API, створи ключ і встав його нижче.",
    "paste": "Встав ключ API",
    "verify": "Під’єднати",
    "dashboard": "Відкрити панель",
    "vault": "Перевір ключ і доступ до в’язки ключів.",
    "empty": "Немає даних",
    "average": "Сер.",
    "today": "Сьогодні",
    "title": "Харчування за день",
    "cached": "З кешу",
    "disconnected": "Не під’єднано",
    "tap": "Відкрий NutriBar для підключення",
    "kcal": "ккал",
    "goal": "Ціль",
    "noGoal": "Без цілі",
    "over": "Понад ціль",
    "left": "Залишок",
    "credit": "Без поправки на рух",
    "protein": "Білки",
    "carbs": "Вуглеводи",
    "fat": "Жири",
    "water": "Вода",
    "activity": "Активна енергія",
    "weight": "Вага",
    "caloriesWeek": "Калорії · 7 днів",
    "weightWeek": "Вага · 7 днів",
    "updated": "Оновлено",
    "medium": "Середній віджет",
    "small": "Малий віджет",
    "large": "Великий віджет",
    "change": "Змінити ключ",
    "disconnect": "Від’єднати",
    "confirm": "Від’єднати?",
    "clearHelp": "Видалити ключ і кеш. Щоб закрити доступ, відклич ключ на панелі.",
    "clear": "Видалити",
    "demo": "Демо",
    "loading": "Очікування даних",
    "refresh": "Оновити",
    "back": "Назад",
    "settings": "Підключення",
    "storage": "Ключ збережено у в’язці ключів. Оновлення при відкритті та кожні 15 хвилин. Успішне читання поновлює доступ на сім днів.",
    "remove": "Видалити ключ",
    "quit": "Вийти",
    "consumed": "спожито ккал",
    "edit": "Редагування",
    "pasteAction": "Вставити",
    "selectAll": "Вибрати все",
    "name": "Харчування"
  },
  "ja": {
    "invalid": "キーが無効または期限切れです",
    "denied": "読み取り権限がありません",
    "retry": "後でお試しください",
    "offline": "同期できません",
    "cancel": "キャンセル",
    "connect": "NutriBar に接続",
    "setup": "ダッシュボードの「API → API キー」でキーを作成し、下に貼り付けてください。",
    "paste": "API キーを貼り付け",
    "verify": "接続",
    "dashboard": "ダッシュボードを開く",
    "vault": "キーとキーチェーンのアクセス権を確認してください。",
    "empty": "記録なし",
    "average": "平均",
    "today": "今日",
    "title": "今日の栄養",
    "cached": "保存済み",
    "disconnected": "未接続",
    "tap": "NutriBar を開いて接続",
    "kcal": "kcal",
    "goal": "目標",
    "noGoal": "目標なし",
    "over": "超過",
    "left": "残り",
    "credit": "運動分を含まず",
    "protein": "たんぱく質",
    "carbs": "炭水化物",
    "fat": "脂質",
    "water": "水分",
    "activity": "活動消費",
    "weight": "体重",
    "caloriesWeek": "カロリー · 7日間",
    "weightWeek": "体重 · 7日間",
    "updated": "更新",
    "medium": "中サイズを表示",
    "small": "小サイズを表示",
    "large": "大サイズを表示",
    "change": "キーを変更",
    "disconnect": "接続を解除",
    "confirm": "接続を解除しますか？",
    "clearHelp": "キーとキャッシュを削除します。アクセスを止めるにはダッシュボードでキーを失効させてください。",
    "clear": "削除",
    "demo": "デモ",
    "loading": "データ待ち",
    "refresh": "更新",
    "back": "戻る",
    "settings": "接続設定",
    "storage": "キーはキーチェーンに保存されます。開いたときと15分ごとに更新し、読み取りに成功すると有効期限が7日後に延長されます。",
    "remove": "キーを削除",
    "quit": "終了",
    "consumed": "摂取 kcal",
    "edit": "編集",
    "pasteAction": "ペースト",
    "selectAll": "すべてを選択",
    "name": "栄養"
  },
  "tr": {
    "invalid": "Anahtar geçersiz veya süresi dolmuş",
    "denied": "Okuma izni yok",
    "retry": "Daha sonra tekrar dene",
    "offline": "Eşitleme başarısız",
    "cancel": "Vazgeç",
    "connect": "NutriBar’a bağlan",
    "setup": "Panelde API → API anahtarları bölümünden anahtar oluşturup aşağıya yapıştır.",
    "paste": "API anahtarını yapıştır",
    "verify": "Bağlan",
    "dashboard": "Paneli aç",
    "vault": "Anahtarı ve anahtar zinciri erişimini kontrol et.",
    "empty": "Kayıt yok",
    "average": "Ort.",
    "today": "Bugün",
    "title": "Bugünkü beslenme",
    "cached": "Önbellek",
    "disconnected": "Bağlı değil",
    "tap": "Bağlanmak için NutriBar’ı aç",
    "kcal": "kcal",
    "goal": "Hedef",
    "noGoal": "Hedef yok",
    "over": "Aşım",
    "left": "Kalan",
    "credit": "Aktivite payı hariç",
    "protein": "Protein",
    "carbs": "Karbonhidrat",
    "fat": "Yağ",
    "water": "Su",
    "activity": "Aktif enerji",
    "weight": "Kilo",
    "caloriesWeek": "Kalori · 7 gün",
    "weightWeek": "Kilo · 7 gün",
    "updated": "Güncellendi",
    "medium": "Orta önizleme",
    "small": "Küçük önizleme",
    "large": "Büyük önizleme",
    "change": "Anahtarı değiştir",
    "disconnect": "Bağlantıyı kes",
    "confirm": "Bağlantı kesilsin mi?",
    "clearHelp": "Anahtar ve önbellek silinir. Erişimi sonlandırmak için panelden anahtarı iptal et.",
    "clear": "Sil",
    "demo": "Demo",
    "loading": "Veriler bekleniyor",
    "refresh": "Yenile",
    "back": "Geri",
    "settings": "Bağlantı ayarları",
    "storage": "Anahtar, anahtar zincirinde saklanır. Açılışta ve 15 dakikada bir yenilenir. Başarılı her okuma erişimi yedi gün uzatır.",
    "remove": "Anahtarı sil",
    "quit": "Çık",
    "consumed": "alınan kcal",
    "edit": "Düzen",
    "pasteAction": "Yapıştır",
    "selectAll": "Tümünü seç",
    "name": "Beslenme"
  }
}
`);
const language = Device.language().toLowerCase().split(/[-_]/)[0];
const locale = Object.prototype.hasOwnProperty.call(catalog, language)
    ? language
    : "en";
const t = catalog[locale];
const dashboard = BASE + (locale === "en" ? "" : "/" + locale) + "/dashboard";
const KEY = "NutriBar.days.v1";
const CACHE = KEY + ".summary";
const widget = config.runsInWidget;
const size = config.widgetFamily || "medium";
const get = (k) => (Keychain.contains(k) ? Keychain.get(k) : "");
const remove = (k) => {
    if (Keychain.contains(k)) Keychain.remove(k);
};
function dateIn(zone) {
    const d = new Date();
    if (zone) {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).formatToParts(d);
        return ["year", "month", "day"]
            .map((k) => parts.find((p) => p.type === k).value)
            .join("-");
    }
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
        .map((x) => String(x).padStart(2, "0"))
        .join("-");
}
function shift(day, n) {
    return new Date(Date.parse(day + "T00:00:00Z") + n * 86400000)
        .toISOString()
        .slice(0, 10);
}
function time(t) {
    const d = new Date(t);
    return [d.getHours(), d.getMinutes()]
        .map((x) => String(x).padStart(2, "0"))
        .join(":");
}
function readCache() {
    try {
        return JSON.parse(get(CACHE));
    } catch (_) {
        return null;
    }
}
async function fetchDays(token, zone) {
    if (!/^[!-~]+$/.test(token)) throw 401;
    let end = dateIn(zone);
    for (let i = 0; i < 2; i++) {
        const req = new Request(
            BASE + "/api/v1/days?start=" + shift(end, -6) + "&end=" + end,
        );
        req.headers = {
            Authorization: "Bearer " + token,
            Accept: "application/json",
        };
        req.timeoutInterval = 8;
        req.onRedirect = () => null;
        const body = await req.loadString();
        if (req.response.statusCode !== 200) throw req.response.statusCode;
        const r = JSON.parse(body);
        if (!r.timezone) throw 503;
        const today = dateIn(r.timezone);
        if (today !== end) {
            end = today;
            continue;
        }
        if (
            !Array.isArray(r.days) ||
            r.days.length !== 7 ||
            r.days.some((d, j) => d.date !== shift(end, j - 6) || !d.goals)
        )
            throw 503;
        // Cache only the fields used by the widget.
        const days = r.days.map((d) => ({
            date: d.date,
            c: d.calories_kcal,
            p: d.protein_g,
            b: d.carbs_g,
            f: d.fat_g,
            w: d.water_ml,
            a: d.active_calories_kcal,
            k: d.weight_kg,
            g: {
                c: d.goals.calories_kcal,
                p: d.goals.protein_g,
                b: d.goals.carbs_g,
                f: d.goals.fat_g,
                w: d.goals.water_ml,
            },
        }));
        return { days, zone: r.timezone, at: Date.now() };
    }
    throw 503;
}
function reason(e) {
    if (e === 401) return t.invalid;
    if (e === 403) return t.denied;
    if (e === 429) return t.retry;
    return t.offline;
}
async function choose(title, message, actions) {
    const a = new Alert();
    a.title = title;
    a.message = message;
    actions.forEach((v) => a.addAction(v));
    a.addCancelAction(t.cancel);
    return await a.presentAlert();
}
async function setup() {
    const a = new Alert();
    a.title = t.connect;
    a.message = t.setup;
    a.addSecureTextField(t.paste, "");
    a.addAction(t.verify);
    a.addAction(t.dashboard);
    a.addCancelAction(t.cancel);
    const i = await a.presentAlert();
    if (i === 1) Safari.open(dashboard);
    if (i !== 0) return null;
    try {
        const token = a.textFieldValue(0).trim();
        const fresh = await fetchDays(token);
        remove(CACHE);
        Keychain.set(KEY, token);
        Keychain.set(CACHE, JSON.stringify(fresh));
        return fresh;
    } catch (e) {
        await choose(reason(e), t.vault, []);
        return null;
    }
}
// The Home Screen may tint a widget independently. Keep the status in the text too.
const os = Device.systemVersion();
const [major, minor = 0] = (os.match(/\d+/g) || []).map(Number);
const supportsWallpaper = major > 27 || (major === 27 && minor >= 2);
const parameter =
    typeof args === "undefined"
        ? ""
        : String(args.widgetParameter || "")
              .trim()
              .toLowerCase();
const options = parameter.split(/[\s,，]+/);
const has = (...names) => names.some((name) => options.includes(name));
const theme = has("dark", "night", "黑夜", "深色", "夜间")
    ? "dark"
    : has("light", "day", "白天", "浅色", "日间")
      ? "light"
      : "auto";
const solid = has("solid", "不透明");
// This is the transparency of our content layer, independent of iOS glass tint.
const visibilityOption = options.find((s) =>
    /^(?:100|[0-9]{1,2})[%％]?$/.test(s),
);
const visibility =
    visibilityOption === undefined ? null : parseInt(visibilityOption, 10);
const dayAlpha = (100 - (visibility ?? 73)) / 100;
const nightAlpha = (100 - (visibility ?? 40)) / 100;
let needsShadow = false;

function requestWallpaper(view) {
    if (!supportsWallpaper) return false;
    try {
        // An unknown JS property may accept an assignment without affecting iOS.
        if (typeof view.backgroundStyle !== "string") return false;
        view.backgroundStyle = "transparent";
        return view.backgroundStyle === "transparent";
    } catch (_) {
        return false;
    }
}
function backgroundSupport() {
    const available = requestWallpaper(new ListWidget());
    const prefix = "V9 · iOS " + os + " · ";
    if (locale !== "zh")
        return prefix + "backgroundStyle " + (available ? "✓" : "—");
    if (available)
        return (
            prefix +
            "外观默认跟随系统\n桌面参数留空即可自动切换，也可填 light 73% 或 dark 40%"
        );
    if (major < 26) return prefix + "不支持主屏透明外观";
    if (!supportsWallpaper) return prefix + "请在主屏幕自定义中选择「透明」";
    return prefix + "当前 Scriptable 未提供透明背景，请检查更新";
}
// The Lock Screen supplies contrast and tint, independently of the Home Screen.
const lockScreen = (family) =>
    ["accessoryCircular", "accessoryRectangular", "accessoryInline"].includes(
        family,
    );
// Use the existing white foreground on wallpaper. The wallpaper itself changes
// brightness with iOS. Opaque previews and unsupported hosts keep both palettes.
const onWallpaper =
    widget &&
    !solid &&
    ["small", "medium", "large"].includes(size) &&
    requestWallpaper(new ListWidget());
function appearance(light, dark, opacity = 1, darkOpacity = opacity) {
    const day = new Color(light, opacity);
    const night = new Color(dark, darkOpacity);
    if (theme === "light") return day;
    if (theme === "dark") return night;
    return Color.dynamic(day, night);
}
function color(light, dark, opacity = 1, darkOpacity = opacity) {
    return onWallpaper
        ? new Color(dark, darkOpacity)
        : appearance(light, dark, opacity, darkOpacity);
}
const ink = color("17191D", "FCFCFD");
const dim = color("000000", "FFFFFF", 0.86, 0.77);
const rail = color("1A2027", "FFFFFF", 0.13, 0.17);
const control = color("FFFFFF", "FFFFFF", 0.26, 0.09);
const blue = color("246CB2", "7BBFFE");
const green = color("048354", "57DB9D");
const amber = color("996000", "FFD05D");
const red = color("BC2637", "FF747B");
const macroFill = color("59616B", "D1D5DB");
// Compare the unrounded ratio, independently of the visual fill (which stops at 100%).
// The epsilon only absorbs floating-point drift at either inclusive boundary.
const limits = { low: 0.95, high: 1.05, red: 1.2 };
const epsilon = 1e-12;
function band(r) {
    if (!Number.isFinite(r)) return null;
    if (r < limits.low - epsilon) return "low";
    if (r > limits.high + epsilon) return "high";
    return "ok";
}
// Both upper ranges describe the same difference from the user's target.
function level(r) {
    return Number.isFinite(r) && r >= limits.red - epsilon ? "red" : band(r);
}
const onTarget = {
    zh: "刚好",
    en: "On target",
    fr: "Atteint",
    de: "Im Ziel",
    es: "En meta",
    it: "In linea",
    nl: "Op doel",
    pl: "W normie",
    uk: "У межах",
    ja: "適正",
    tr: "Hedefte",
}[locale];

// Scriptable exposes screen size, not the widget's frame. Keep room between
// columns and let flexible spacers absorb any remaining width.
function metrics() {
    const screen = Device.screenSize();
    const short = Math.min(screen.width, screen.height);
    const long = Math.max(screen.width, screen.height);
    if (short >= 600 || short < 350)
        return { column: 74, pitch: 33, compact: 96, inset: 11, tight: true };
    if (short >= 414 && long >= 850)
        return { column: 98, pitch: 46, compact: 136, inset: 16, tight: false };
    if (short >= 390)
        return { column: 91, pitch: 43, compact: 124, inset: 16, tight: false };
    return { column: 85, pitch: 41, compact: 118, inset: 14, tight: true };
}
const layout = metrics();
function label(s, value, n = 12, tint = ink, bold = false) {
    const text = s.addText(String(value));
    text.font = bold ? Font.boldSystemFont(n) : Font.mediumSystemFont(n);
    text.textColor = tint;
    if (needsShadow) {
        text.shadowColor = appearance("000000", "000000", 0.26, 0.08);
        text.shadowRadius = 2;
        text.shadowOffset = new Point(0, 1);
    }
    text.lineLimit = 1;
    text.minimumScaleFactor = 0.86;
    return text;
}
// Rounded display figures and standard system labels. Keep time tabular.
function digits(s, value, n, tint = ink, bold = true) {
    const text = label(s, value, n, tint, bold);
    if (typeof value === "string" && /^\d\d:\d\d$/.test(value)) {
        text.font = Font.mediumMonospacedSystemFont(n);
    } else {
        text.font = bold
            ? Font.boldRoundedSystemFont(n)
            : Font.semiboldRoundedSystemFont(n);
    }
    return text;
}
function bottomRow(s) {
    const line = row(s);
    line.bottomAlignContent();
    return line;
}
function baselineLabel(s, value, n, primary, tint, bold = false) {
    const box = col(s);
    label(box, value, n, tint, bold);
    const offset = Math.round((primary - n) * 0.22);
    if (offset > 0) box.addSpacer(offset);
}
function stateSymbol(r) {
    return (
        {
            low: "arrow.down",
            ok: "checkmark",
            high: "arrow.up",
            red: "chevron.up.2",
        }[level(r)] || "flame.fill"
    );
}
function row(s) {
    const r = s.addStack();
    r.layoutHorizontally();
    r.centerAlignContent();
    r.spacing = 0;
    return r;
}
function col(s) {
    const r = s.addStack();
    r.layoutVertically();
    r.spacing = 0;
    return r;
}
function fmt(x, p = 0) {
    return Number.isFinite(x)
        ? x.toLocaleString(locale, {
              useGrouping: false,
              maximumFractionDigits: p,
          })
        : "—";
}
function ratio(value, goal) {
    return Number.isFinite(value) && Number.isFinite(goal) && goal > 0
        ? Math.max(0, value / goal)
        : null;
}
function nearestThreshold(r) {
    if (band(r) === "low") return limits.low;
    if (band(r) === "ok") return 1;
    return r > (limits.high + limits.red) / 2 ? limits.red : limits.high;
}
function percent(r) {
    if (r == null) return "";
    const format = (x, digits = 0) =>
        x.toLocaleString(locale, {
            style: "percent",
            useGrouping: false,
            maximumFractionDigits: digits,
        });
    if (r > 0 && r < 0.005) return "<" + format(0.01);
    // Keep the label consistent when rounding would cross a threshold.
    const edge = nearestThreshold(r);
    if (Math.abs(r - edge) > epsilon && format(r) === format(edge)) {
        for (const digits of [1, 2]) {
            const fine = format(r, digits);
            if (fine !== format(edge)) return fine;
        }
        return (r > edge ? ">" : "<") + format(edge);
    }
    return format(r);
}
function energyColor(r) {
    return { low: blue, ok: green, high: amber, red }[level(r)] || dim;
}
function bar(s, r, width, tint, height = 4) {
    if (r == null) return;
    // A full bar is a single capsule. No child or spacer can leave a grey tail.
    const track = row(s);
    track.size = new Size(width, height);
    track.cornerRadius = height / 2;
    track.backgroundColor = r >= 1 ? tint : rail;
    if (r <= 0 || r >= 1) return;
    const n = Math.max(1, Math.min(width - 1, width * r));
    const fill = row(track);
    fill.size = new Size(n, height);
    fill.cornerRadius = Math.min(height, n) / 2;
    fill.backgroundColor = tint;
    track.addSpacer(width - n);
}
function canvas(width, height) {
    const ctx = new DrawContext();
    ctx.size = new Size(width, height);
    ctx.opaque = false;
    ctx.respectScreenScale = true;
    return ctx;
}
function energyRing(r, size, monochrome = false) {
    const ctx = canvas(size, size);
    const stroke = monochrome ? 7 : 4;
    const half = stroke / 2;
    const insetEdge = half + 0.5;
    const mid = size / 2,
        radius = mid - insetEdge;
    const circle = new Rect(insetEdge, insetEdge, radius * 2, radius * 2);
    // DrawContext rasterizes once. Use a mid-tone stroke for automatic appearance.
    const strokeColors = {
        auto: { low: "3C93DE", ok: "1DA873", high: "EFAD22", red: "F55459" },
        light: { low: "267BC4", ok: "07895C", high: "D68D00", red: "D73543" },
        dark: { low: "7BBFFE", ok: "57DB9D", high: "FFD05D", red: "FF747B" },
    };
    const hex = monochrome ? "FFFFFF" : strokeColors[theme][level(r)];
    ctx.setLineWidth(stroke);
    ctx.setStrokeColor(new Color(hex, r >= 1 ? 1 : 0.22));
    ctx.strokeEllipse(circle);
    if (r <= 0 || r >= 1) return ctx.getImage();

    // Include both round caps in the arc length. Keep a visible gap until 100%.
    const cap = Math.asin(half / radius);
    const sweep = Math.min(2 * Math.PI * r, 2 * Math.PI - 1.5 / radius);
    const inset = Math.min(cap, sweep / 2);
    const paint = new Color(hex);
    ctx.setStrokeColor(paint);
    ctx.setFillColor(paint);
    const points = [];
    const steps = Math.ceil(120 * r);
    for (let i = 0; i <= steps; i++) {
        const angle = inset + ((sweep - 2 * inset) * i) / steps;
        points.push(
            new Point(
                mid + radius * Math.sin(angle),
                mid - radius * Math.cos(angle),
            ),
        );
    }
    if (sweep > 2 * cap) {
        const line = new Path();
        line.addLines(points);
        ctx.addPath(line);
        ctx.strokePath();
    }
    for (const p of [points[0], points[steps]])
        ctx.fillEllipse(new Rect(p.x - half, p.y - half, stroke, stroke));
    return ctx.getImage();
}
function symbol(parent, name, points, tint) {
    const icon = SFSymbol.named(name);
    if (!icon) return;
    icon.applyFont(Font.mediumSystemFont(points));
    const view = parent.addImage(icon.image);
    view.imageSize = new Size(points, points);
    view.tintColor = tint;
}
function refreshButton(h, timestamp = "") {
    const interactive = widget && major >= 17;
    const custom = interactive && typeof h.setAction === "function";
    if (!custom && timestamp) digits(h, timestamp, 11, dim, false);
    if (!interactive) return;
    const tiny = layout.column < 80;
    if (custom) {
        h.addSpacer(tiny ? 5 : 9);
        const button = row(h);
        const side = tiny || size === "small" ? 30 : 34;
        button.size = new Size(timestamp ? 76 : side, side);
        button.cornerRadius = side / 2;
        button.backgroundColor = control;
        button.addSpacer();
        if (timestamp) {
            digits(
                button,
                timestamp,
                11,
                color("17191F", "FFFFFF", 0.81, 0.87),
                false,
            );
            button.addSpacer(6);
        }
        symbol(button, "arrow.clockwise", 14, ink);
        button.addSpacer();
        // Every widget render, including this action, fetches a fresh summary.
        button.setAction(t.refresh, { id: "refresh" });
    } else if (typeof h.addRefreshButton === "function") {
        h.addSpacer(6);
        h.addRefreshButton("↻");
    }
}
function energy(d) {
    const r = ratio(d.c, d.g.c);
    const tint = energyColor(r);
    const zh = locale === "zh";
    if (r == null) {
        const missing = d.c == null;
        const sub =
            d.g.c > 0 ? t.goal + " " + fmt(d.g.c) + " " + t.kcal : t.noGoal;
        return {
            r,
            tint: ink,
            title: "",
            number: missing ? t.empty : fmt(d.c),
            unit: missing ? "" : t.kcal,
            sub,
        };
    }
    const over = zh ? "超出" : t.over;
    const left = zh ? "还差" : t.left;
    const delta = Math.abs(d.g.c - d.c);
    const sub =
        (zh && layout.column >= 85 ? "已摄入 " : "") +
        fmt(d.c) +
        " / " +
        fmt(d.g.c) +
        " " +
        t.kcal;
    if (band(r) === "ok")
        return { r, tint, title: onTarget, number: percent(r), unit: "", sub };
    return {
        r,
        tint,
        title: band(r) === "high" ? over : left,
        number: delta < 0.5 ? "<1" : fmt(delta),
        unit: t.kcal,
        sub,
    };
}
function heroSize({ title, number, unit }, small, narrow) {
    const shortNumber = number.length <= 3 || (!unit && number.length <= 4);
    if (!narrow && title.length <= 4 && shortNumber) return small ? 26 : 29;
    return title.length > 6 || number.length > 5 ? 18 : 22;
}
function hero(parent, info, small) {
    const { title, number, unit, tint, sub } = info;
    const narrow = layout.column < 85;
    const separate =
        small &&
        (title.length > 6 ||
            (title.length > 3 && (narrow || number.length > 3)));
    if (separate) label(parent, title, 11, dim);
    const total = bottomRow(parent);
    const points = heroSize(info, small, narrow);
    if (title && !separate) {
        baselineLabel(
            total,
            title,
            small || layout.tight ? 13 : 14,
            points,
            ink,
            false,
        );
        total.addSpacer(5);
    }
    if (info.r == null && !unit) label(total, number, 15, tint, true);
    else digits(total, number, points, ink, false);
    if (unit) {
        total.addSpacer(4);
        baselineLabel(
            total,
            unit,
            small || layout.tight ? 11 : 12,
            points,
            dim,
        );
    }
    parent.addSpacer(1);
    label(parent, sub, small || layout.tight ? 11 : 12, dim);
}
function overview(w, d, at, notice) {
    const info = energy(d);
    const top = row(w);
    const side = layout.column < 80 ? 32 : layout.tight ? 40 : 44;
    if (info.r != null && !(layout.tight && info.title.length > 7)) {
        const badge = row(top);
        badge.size = new Size(side, side);
        badge.backgroundImage = energyRing(info.r, side);
        badge.addSpacer();
        symbol(badge, stateSymbol(info.r), Math.round(side * 0.42), info.tint);
        badge.addSpacer();
        top.addSpacer(layout.tight ? 7 : 11);
    }
    hero(col(top), info, false);
    top.addSpacer();
    if (notice || layout.tight) {
        const updated = col(top);
        if (notice) label(updated, t.cached, 11, dim);
        digits(updated, time(at), 11, dim, false);
        refreshButton(top);
    } else {
        refreshButton(top, time(at));
    }
}
function macroLabels(width) {
    const shortCarbs = {
        de: "KH",
        es: "Carb.",
        nl: "Koolh.",
        pl: "Węgl.",
        it: "Carb.",
        tr: "Karb.",
        uk: "Вугл.",
    };
    if (width < 98) shortCarbs.fr = "Gluc.";
    return [
        [
            "p",
            (width < 91 &&
                { fr: "Prot.", ja: "蛋白質", es: "Prot." }[locale]) ||
                t.protein,
        ],
        ["b", shortCarbs[locale] || t.carbs],
        ["f", t.fat],
    ];
}
function macroColumn(items, d, key, name, width, n) {
    const item = col(items);
    item.size = new Size(width, 0);
    const target = d.g[key];
    const r = ratio(d[key], target);
    const head = row(item);
    label(head, name, 11, dim);
    head.addSpacer(3);
    head.addSpacer();
    if (r != null) {
        const progress = percent(r).replace(/\s/g, "");
        symbol(head, stateSymbol(r), 10, energyColor(r));
        head.addSpacer(2);
        const badge = label(head, progress, 11, dim);
        badge.font = Font.mediumRoundedSystemFont(11);
        badge.minimumScaleFactor = 0.8;
    }
    item.addSpacer(width < 80 ? 1 : 3);
    const grams = fmt(d[key], 1);
    const goal = target > 0 ? fmt(target, 1) : "";
    const separator = grams.length + goal.length > 8 ? "/" : " / ";
    const amount = goal
        ? grams + separator + goal + " g"
        : d[key] == null
          ? "—"
          : grams + " g";
    const line = row(item);
    line.size = new Size(width, n + 4);
    const text = label(line, amount, n, ink, true);
    text.font = Font.semiboldRoundedSystemFont(n);
    text.minimumScaleFactor = 0.76;
    item.addSpacer(5);
    if (r != null) bar(item, r, width, macroFill, 3);
    else item.addSpacer(3);
}
function nutrition(w, d) {
    const items = row(w);
    items.topAlignContent();
    const width = layout.column;
    // One native text run per amount: no nested numeric frames or flexible
    // spacers. The same point size and row height apply to all three columns.
    const n = width >= 98 ? 14 : width >= 91 ? 13 : width >= 85 ? 12 : 11;
    for (const [key, name] of macroLabels(width)) {
        if (key !== "p") items.addSpacer();
        macroColumn(items, d, key, name, width, n);
    }
}
function readings(w, d) {
    const foot = row(w);
    for (const [key, icon, unit] of [
        ["w", "drop.fill", "ml"],
        ["a", "figure.run", t.kcal],
        ["k", "scalemass.fill", "kg"],
    ]) {
        if (key !== "w") foot.addSpacer();
        const cell = row(foot);
        cell.size = new Size(layout.column, 0);
        symbol(cell, icon, 12, dim);
        cell.addSpacer(5);
        label(cell, fmt(d[key], key === "k" ? 1 : 0), 11, dim);
        if (d[key] != null) {
            cell.addSpacer(3);
            label(cell, unit, 11, dim);
        }
        cell.addSpacer();
    }
}
function compact(w, d, at, notice) {
    const info = energy(d);
    const { r, tint } = info;
    const head = row(w);
    if (!notice && (t.today.length > 5 || layout.column < 80))
        symbol(head, stateSymbol(r), 16, tint);
    else {
        if (!notice && layout.column >= 91 && t.today.length <= 3) {
            symbol(head, stateSymbol(r), 13, tint);
            head.addSpacer(4);
        }
        label(head, notice ? t.cached : t.today, 11, notice ? dim : ink, true);
    }
    head.addSpacer(4);
    head.addSpacer();
    digits(head, time(at), 11, dim, false);
    refreshButton(head);
    w.addSpacer();
    hero(w, info, true);
    if (r != null && layout.column >= 80) {
        w.addSpacer(6);
        bar(w, r, layout.compact, tint);
    }
    w.addSpacer();
    const protein = row(w);
    label(protein, t.protein, 11, dim);
    const proteinRatio = ratio(d.p, d.g.p);
    if (proteinRatio != null) {
        protein.addSpacer(3);
        symbol(
            protein,
            stateSymbol(proteinRatio),
            10,
            energyColor(proteinRatio),
        );
    }
    protein.addSpacer(3);
    protein.addSpacer();
    digits(protein, fmt(d.p, 1), 12);
    if (d.p != null) {
        protein.addSpacer(3);
        label(protein, "g", 12, ink);
    }
}

// A missing weigh-in breaks the line. Keep a minimum scale of one kg
// so a tiny change doesn't swing from the top to the bottom of the chart.
function weights(days, values, pitch, height) {
    const ctx = canvas(pitch * 7, height);
    const min = Math.min(...values),
        max = Math.max(...values);
    const scale = (height - 7) / Math.max(1, max - min);
    const paint = new Color(
        { light: "454953", dark: "D6DAE2" }[theme] || "898991",
        0.98,
    );
    ctx.setLineWidth(2);
    ctx.setStrokeColor(paint);
    ctx.setFillColor(paint);
    let prev = null;
    days.forEach((d, i) => {
        if (!Number.isFinite(d.k)) {
            prev = null;
            return;
        }
        const p = new Point(
            (i + 0.5) * pitch,
            height / 2 + ((max + min) / 2 - d.k) * scale,
        );
        if (prev) {
            const line = new Path();
            line.addLines([prev, p]);
            ctx.addPath(line);
            ctx.strokePath();
        }
        const radius = i === 6 ? 3.25 : 2.5;
        ctx.fillEllipse(
            new Rect(p.x - radius, p.y - radius, 2 * radius, 2 * radius),
        );
        prev = p;
    });
    return ctx.getImage();
}
function chart(w, days, key, title, unit) {
    const values = days.map((d) => d[key]).filter(Number.isFinite);
    const head = row(w);
    label(head, title, 12, ink, true);
    head.addSpacer();
    if (!values.length) {
        label(head, t.empty, 11, dim);
        return;
    }
    const weight = key === "k";
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    label(
        head,
        t.average +
            " " +
            fmt(avg, weight ? 1 : 0) +
            " " +
            unit +
            " · " +
            values.length +
            "/7",
        11,
        dim,
    );
    const pitch = layout.pitch;
    const height = pitch < 40 ? 30 : layout.tight ? 34 : 38;
    const hi = Math.max(1, ...values);
    const weekday = new Intl.DateTimeFormat(locale, {
        weekday: "short",
        timeZone: "UTC",
    });
    w.addSpacer(pitch < 40 ? 2 : 5);
    const wrapper = row(w);
    wrapper.addSpacer();
    const plot = col(wrapper);

    plot.addSpacer(2);
    const graph = row(plot);
    graph.size = new Size(7 * pitch, height);
    if (weight) {
        const plotLine = graph.addImage(weights(days, values, pitch, height));
        plotLine.imageSize = new Size(7 * pitch, height);
        plotLine.tintColor = color("323B46", "D6DAE2", 0.91);
    }
    plot.addSpacer(2);
    const dates =
        weight || !days.some((day) => Number.isFinite(day.k))
            ? row(plot)
            : null;
    days.forEach((d, i) => {
        const today = i === 6;
        if (!weight) {
            const cell = col(graph);
            cell.size = new Size(pitch, height);
            cell.addSpacer();
            if (d.c > 0) {
                const base = row(cell);
                base.addSpacer();
                const stick = row(base);
                stick.size = new Size(
                    Math.round(pitch * 0.5),
                    Math.max(1, (height * d.c) / hi),
                );
                stick.backgroundColor = today
                    ? energyColor(ratio(d.c, d.g.c))
                    : color("19191D", "FFFFFF", 0.45);
                stick.cornerRadius = Math.min(5, stick.size.height / 2);
                base.addSpacer();
            }
        }
        if (!dates) return;
        const day = row(dates);
        day.size = new Size(pitch, 0);
        day.addSpacer();
        const shortName = weekday.format(new Date(d.date + "T00:00:00Z"));
        label(
            day,
            today && t.today.length <= 5 ? t.today : shortName,
            11,
            today ? ink : dim,
            today,
        );
        day.addSpacer();
    });
    wrapper.addSpacer();
}
// Lock Screen text is short and explicit because the OS may remove all color.
const lockCopy = {
    en: ["Lock Screen", "Left", "Over", "Goal", "Intake"],
    zh: ["锁屏", "还差", "超出", "刚好", "摄入"],
    de: ["Sperrbildschirm", "Übrig", "Mehr", "Ziel", "Essen"],
    fr: ["Écran verrouillé", "Reste", "Excès", "But", "Total"],
    es: ["Pantalla bloqueada", "Falta", "Extra", "Meta", "Total"],
    nl: ["Toegangsscherm", "Over", "Te veel", "Doel", "Totaal"],
    pl: ["Ekran blokady", "Zostało", "Ponad", "Cel", "Suma"],
    it: ["Blocco schermo", "Resta", "Oltre", "Meta", "Totale"],
    uk: ["Замкнений екран", "Ще", "Понад", "Ціль", "Разом"],
    ja: ["ロック画面", "残り", "超過", "達成", "摂取"],
    tr: ["Kilit ekranı", "Kalan", "Aşım", "Hedef", "Alınan"],
}[locale];
function lockWord(state) {
    if (state == null) return lockCopy[4];
    if (state === "high") return lockCopy[2];
    return state === "ok" ? lockCopy[3] : lockCopy[1];
}
function accessory(w, family, data, notice) {
    const white = new Color("FFFFFF");
    const soft = new Color("FFFFFF", 0.82);
    const d = data?.days?.[6];
    const info = d && Number.isFinite(d.c) ? energy(d) : null;
    const state = band(info?.r);
    const word = info ? lockWord(state) : "";
    const message = !data
        ? notice || t.disconnected
        : !info
          ? t.empty
          : [info.title || word, info.number, info.unit]
                .filter(Boolean)
                .join(" ");
    const summary = { data, notice, info, state, word, message, white, soft };
    w.spacing = 0;
    w.setPadding(0, 0, 0, 0);
    if (family === "accessoryInline") {
        // Only one text element is supported in this family.
        label(
            w,
            data && notice ? t.cached + " · " + message : message,
            13,
            white,
        );
    } else if (family === "accessoryCircular") {
        circularAccessory(w, summary);
    } else {
        rectangularAccessory(w, summary);
    }
    return w;
}
function circularValue(info, state) {
    if (!info) return "—";
    const plus = state === "high" && !info.number.startsWith("<");
    return plus ? "+" + info.number : info.number;
}
function circularAccessory(
    w,
    { data, notice, info, state, word, white, soft },
) {
    const value = circularValue(info, state);
    w.addAccessoryWidgetBackground = true;
    const center = () => {
        const line = row(w);
        line.addSpacer();
        return line;
    };
    w.addSpacer();
    const top = center();
    if (info && word.length <= 5) label(top, word, 11, white, true);
    else symbol(top, info ? stateSymbol(info.r) : "flame.fill", 12, white);
    top.addSpacer();
    const amount = center();
    digits(amount, value, value.length >= 5 ? 14 : 17, white);
    amount.addSpacer();
    const foot = center();
    if (data && notice) symbol(foot, "clock", 11, soft);
    else if (state === "ok") symbol(foot, "checkmark", 11, white);
    else if (info) label(foot, t.kcal, 11, soft);
    else symbol(foot, data ? "minus" : "link", 11, soft);
    foot.addSpacer();
    w.addSpacer();
}
function accessoryDial(line, r, white) {
    const side = 56;
    const dial = row(line);
    dial.size = new Size(side, side);
    if (r != null) dial.backgroundImage = energyRing(r, side, true);
    dial.addSpacer();
    if (r == null) symbol(dial, "flame.fill", 22, white);
    else {
        const pct = percent(r).replace(/\s/g, "");
        const readout = digits(dial, pct, pct.length <= 4 ? 12 : 11, white);
        readout.minimumScaleFactor = 0.76;
    }
    dial.addSpacer();
}
function rectangularAccessory(
    w,
    { data, notice, info, state, word, message, white, soft },
) {
    w.addSpacer();
    if (!info) {
        label(w, message, 12, white, true).lineLimit = 2;
        w.addSpacer();
        return;
    }
    // One graphic and two lines, like the compact Lock Screen summaries.
    const line = row(w);
    accessoryDial(line, info.r, white);
    line.addSpacer(8);
    const copy = col(line);
    const heading =
        locale === "zh"
            ? "今日热量"
            : locale === "fr"
              ? "Énergie · kcal"
              : locale === "uk"
                ? "За день · ккал"
                : t.today + " · " + t.kcal;
    label(
        copy,
        notice ? t.cached + " " + time(data.at) : heading,
        locale === "zh" ? 14 : 12,
        soft,
    );
    copy.addSpacer(1);
    const detail =
        state === "ok"
            ? "✓ " + onTarget
            : [word, info.number, locale === "zh" || notice ? info.unit : ""]
                  .filter(Boolean)
                  .join(" ");
    const result = label(copy, detail, 15, white, true);
    result.minimumScaleFactor = 0.76;
    w.addSpacer();
}
function homePanel(root, family) {
    const v = layout.tight ? layout.inset : 16;
    const home = ["small", "medium", "large"].includes(family);
    const glass = widget && home && !solid && requestWallpaper(root);
    root.spacing = 0;
    let w = root;
    if (glass) {
        // iOS discards root backgrounds in transparent mode. A single flexible
        // content stack provides contrast, clipped by the system's own corners.
        root.setPadding(0, 0, 0, 0);
        w = col(root);
        // Darken the wallpaper without mixing in white or a gray surface.
        w.backgroundColor = appearance(
            "000000",
            "000000",
            dayAlpha,
            nightAlpha,
        );
        needsShadow = visibility == null ? theme !== "dark" : visibility > 52;
    } else {
        root.backgroundColor = color("FAFAFC", "1C1C1E");
    }
    w.setPadding(v, layout.inset, v, layout.inset);
    w.spacing = 0;
    return w;
}
function board(data, family, notice = "") {
    needsShadow = false;
    const root = new ListWidget();
    root.refreshAfterDate = new Date(Date.now() + 15 * 60000);
    root.url = URLScheme.forRunningScript();
    if (lockScreen(family)) return accessory(root, family, data, notice);
    const small = family === "small";
    const w = homePanel(root, family);
    if (!data) {
        const head = row(w);
        label(head, small ? t.today : t.title, 13, ink, true);
        head.addSpacer();
        if (notice) refreshButton(head);
        w.addSpacer();
        label(w, notice || t.disconnected, 15, ink, true).lineLimit = 2;
        w.addSpacer(5);
        label(w, t.tap, 12, dim).lineLimit = 2;
        w.addSpacer();
        return root;
    }
    const d = data.days[6];
    if (small) {
        compact(w, d, data.at, notice);
        return root;
    }
    overview(w, d, data.at, notice);
    w.addSpacer();
    nutrition(w, d);
    w.addSpacer();
    readings(w, d);
    if (family === "large") {
        w.addSpacer();
        chart(w, data.days, "c", t.caloriesWeek, t.kcal);
        w.addSpacer();
        chart(w, data.days, "k", t.weightWeek, "kg");
        if (notice && !layout.tight) {
            w.addSpacer(4);
            label(w, notice, 11, ink);
        }
    }
    return root;
}
async function main() {
    const token = get(KEY);
    if (!token && !widget) {
        const saved = await setup();
        if (saved) await board(saved, "medium").presentMedium();
        return;
    }
    let data = token ? readCache() : null,
        notice = "";
    if (token) {
        try {
            data = await fetchDays(token, data?.zone);
            Keychain.set(CACHE, JSON.stringify(data));
        } catch (e) {
            notice = reason(e);
            if (
                e === 401 ||
                e === 403 ||
                data?.days?.[6]?.date !== dateIn(data?.zone)
            ) {
                data = null;
                remove(CACHE);
            }
        }
    }
    if (widget) {
        Script.setWidget(board(data, size, notice));
        return;
    }
    await menu(data, notice);
}
function lockPreviews(actions, data, notice) {
    const extra = [];
    if (major >= 16) {
        const probe = new ListWidget();
        for (const [index, family] of [
            "Circular",
            "Rectangular",
            "Inline",
        ].entries()) {
            const method = "presentAccessory" + family;
            if (typeof probe[method] !== "function") continue;
            const type =
                locale === "zh" ? ["一格", "双格", "单行"] : ["○", "▭", "—"];
            actions.push(lockCopy[0] + " · " + type[index]);
            extra.push(() => {
                const view = board(data, "accessory" + family, notice);
                return view[method]();
            });
        }
    }
    return extra;
}
async function menu(data, notice) {
    const actions = [
        t.medium,
        t.small,
        t.large,
        t.dashboard,
        t.change,
        t.disconnect,
    ];
    const extra = lockPreviews(actions, data, notice);
    const i = await choose(
        "NutriBar",
        (notice || (data ? t.updated + " " + time(data.at) : t.disconnected)) +
            "\n" +
            backgroundSupport(),
        actions,
    );
    if (i >= 6) return await extra[i - 6]();
    if (i === 0) await board(data, "medium", notice).presentMedium();
    if (i === 1) await board(data, "small", notice).presentSmall();
    if (i === 2) await board(data, "large", notice).presentLarge();
    if (i === 3) Safari.open(dashboard);
    if (i === 4) await setup();
    if (i === 5 && (await choose(t.confirm, t.clearHelp, [t.clear])) === 0) {
        remove(CACHE);
        remove(KEY);
    }
}
try {
    await main();
} catch (_) {
    if (widget) Script.setWidget(board(null, size, t.tap));
    else await choose(t.offline, t.vault, []);
}
Script.complete();
