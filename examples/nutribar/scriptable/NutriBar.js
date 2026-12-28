// Variables used by Scriptable.
// icon-color: green; icon-glyph: leaf;
// NutriBar for Scriptable · Run once in the app to connect. Never paste a key into the source.
/* global SFSymbol, DrawContext, Point, Path, Rect, Device, config, Keychain, Alert, Safari, Color, Font, Size, ListWidget, URLScheme, Script */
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
const color = (light, dark) => Color.dynamic(new Color(light), new Color(dark));
const ink = color("141416", "FAFAFC"),
    dim = color("66666C", "ADADB5");
const green = color("007A56", "49DB9E"),
    blue = color("246DD2", "77B6FF");
const orange = color("B65A08", "FFB360"),
    purple = color("7950AE", "C3A2FF");
function label(s, value, n = 12, tint = ink, bold = false) {
    const t = s.addText(String(value));
    t.font = bold ? Font.boldSystemFont(n) : Font.mediumSystemFont(n);
    t.textColor = tint;
    t.lineLimit = 1;
    t.minimumScaleFactor = 0.65;
    return t;
}
function row(s) {
    const r = s.addStack();
    r.layoutHorizontally();
    r.centerAlignContent();
    return r;
}
function col(s) {
    const r = s.addStack();
    r.layoutVertically();
    return r;
}
function fmt(x, p = 0) {
    return Number.isFinite(x)
        ? Number(x.toFixed(p)).toLocaleString(locale, {
              useGrouping: false,
              maximumFractionDigits: p,
          })
        : "—";
}
function bar(s, value, goal, width, tint) {
    if (!(goal > 0) || value == null) return;
    const track = row(s);
    track.size = new Size(width, 5);
    track.cornerRadius = 2.5;
    track.backgroundColor = color("E9E9ED", "38383C");
    const n = width * Math.min(1, Math.max(0, value / goal));
    if (n > 0) {
        const fill = row(track);
        fill.size = new Size(n, 5);
        fill.cornerRadius = 2.5;
        fill.backgroundColor = tint;
    }
    track.addSpacer();
}
function chart(s, days, key, title, unit, tint) {
    const values = days.map((d) => d[key]).filter(Number.isFinite);
    const head = row(s);
    label(head, title, 12, ink, true);
    head.addSpacer();
    if (!values.length) {
        label(head, t.empty, 11, dim);
        return;
    }
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    label(
        head,
        t.average +
            " " +
            fmt(avg, key === "k" ? 1 : 0) +
            " " +
            unit +
            " · " +
            values.length +
            "/7",
        11,
        dim,
    );
    s.addSpacer(4);
    const lo = key === "k" ? Math.min(...values) - 0.5 : 0;
    const hi = Math.max(...values, lo + 1);
    const r = row(s);
    days.forEach((d, i) => {
        if (i) r.addSpacer();
        const cell = col(r);
        cell.size = new Size(34, 48);
        cell.addSpacer();
        label(
            cell,
            fmt(d[key], key === "k" ? 1 : 0),
            10,
            d[key] == null ? dim : ink,
        );
        cell.addSpacer(2);
        if (d[key] != null) {
            const stick = row(cell);
            stick.size = new Size(
                27,
                Math.max(2, Math.round(((d[key] - lo) / (hi - lo)) * 19)),
            );
            stick.backgroundColor = tint;
            stick.cornerRadius = 2;
        }
        cell.addSpacer(1);
        label(
            cell,
            i === 6 ? t.today : d.date.slice(5).replace("-", "/"),
            9,
            dim,
        );
    });
}
function header(w, small, data, notice) {
    const h = row(w);
    label(h, small ? t.today : t.title, 13, green, true);
    h.addSpacer();
    if (data)
        label(
            h,
            notice ? t.cached + " " + time(data.at) : time(data.at),
            10,
            dim,
        );
    if (data || notice) refreshButton(h);
}
function symbol(parent, name, points, tint) {
    const icon = SFSymbol.named(name);
    if (!icon) return;
    icon.applyFont(Font.mediumSystemFont(points));
    const view = parent.addImage(icon.image);
    view.imageSize = new Size(points, points);
    view.tintColor = tint;
}

function energyRing(value, goal, over) {
    const ctx = new DrawContext();
    ctx.size = new Size(48, 48);
    ctx.opaque = false;
    ctx.respectScreenScale = true;
    const paint = new Color(over ? "FF9F0A" : "29CA83");
    ctx.setStrokeColor(new Color(over ? "FF9F0A" : "29CA83", 0.2));
    ctx.setLineWidth(5);
    ctx.strokeEllipse(new Rect(3, 3, 42, 42));
    const part =
        goal > 0 && value != null ? Math.min(1, Math.max(0, value / goal)) : 0;
    if (part > 0) {
        const line = new Path();
        const points = [];
        const steps = Math.ceil(120 * part);
        for (let i = 0; i <= steps; i++) {
            const a = 2 * Math.PI * ((part * i) / steps - 0.25);
            points.push(
                new Point(24 + 21 * Math.cos(a), 24 + 21 * Math.sin(a)),
            );
        }
        line.addLines(points);
        ctx.addPath(line);
        ctx.setStrokeColor(paint);
        ctx.strokePath();
        ctx.setFillColor(paint);
        for (const p of [points[0], points[steps]])
            ctx.fillEllipse(new Rect(p.x - 2.5, p.y - 2.5, 5, 5));
    }
    return ctx.getImage();
}

function refreshButton(h) {
    if (
        widget &&
        typeof h.addRefreshButton === "function" &&
        parseInt(Device.systemVersion(), 10) >= 17
    ) {
        h.addSpacer(6);
        h.addRefreshButton("↻");
    }
}
function overview(w, d, at, notice) {
    const g = d.g.c;
    const remaining = g > 0 && d.c != null ? g - d.c : null;
    const accent = remaining < 0 ? orange : green;
    const top = row(w);
    const badge = row(top);
    badge.size = new Size(48, 48);
    if (g > 0 && d.c != null)
        badge.backgroundImage = energyRing(d.c, g, remaining < 0);
    badge.addSpacer();
    symbol(badge, "flame.fill", 22, accent);
    badge.addSpacer();
    top.addSpacer(10);
    const main = col(top);
    label(main, t.title + " · " + time(at), 11, dim);
    main.addSpacer(1);
    const total = row(main);
    label(total, fmt(d.c), 26, ink, true);
    total.addSpacer(4);
    label(total, t.kcal, 12, dim);
    top.addSpacer();
    const right = col(top);
    label(
        right,
        remaining == null ? t.goal : remaining < 0 ? t.over : t.left,
        11,
        dim,
    );
    right.addSpacer(3);
    label(
        right,
        remaining == null
            ? g > 0
                ? fmt(g) + " " + t.kcal
                : t.noGoal
            : fmt(Math.abs(remaining)) + " " + t.kcal,
        17,
        accent,
        true,
    );
    refreshButton(top);
    if (notice) {
        w.addSpacer(3);
        label(w, t.cached + " · " + notice, 10, orange);
    }
}
function nutrition(w, d) {
    const items = row(w);
    for (const [key, name, tint] of [
        ["p", t.protein, blue],
        ["b", t.carbs, orange],
        ["f", t.fat, purple],
    ]) {
        if (key !== "p") items.addSpacer();
        const item = col(items);
        item.size = new Size(85, 0);
        label(item, name, 11, dim);
        item.addSpacer(2);
        const value = row(item);
        label(value, fmt(d[key], 1), 15, ink, true);
        value.addSpacer(2);
        const target = d.g[key];
        label(value, target > 0 ? "/ " + fmt(target, 1) + " g" : "g", 11, dim);
        item.addSpacer(5);
        bar(item, d[key], target, 85, tint);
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
        symbol(foot, icon, 13, dim);
        foot.addSpacer(4);
        label(
            foot,
            d[key] == null
                ? t.empty
                : fmt(d[key], key === "k" ? 1 : 0) + " " + unit,
            11,
            dim,
        );
    }
}

function compact(w, d, notice) {
    const g = d.g.c;
    const remain = d.c != null && g > 0 ? g - d.c : null;
    label(w, d.c == null ? t.empty : fmt(d.c) + " " + t.kcal, 21, ink, true);
    w.addSpacer(5);
    bar(w, d.c, g, 110, remain < 0 ? orange : green);
    w.addSpacer(5);
    label(
        w,
        remain == null
            ? g > 0
                ? t.goal + " " + fmt(g) + " " + t.kcal
                : t.noGoal
            : (remain < 0 ? t.over : t.left) +
                  " " +
                  fmt(Math.abs(remain)) +
                  " " +
                  t.kcal,
        12,
        remain < 0 ? orange : green,
        true,
    );
    w.addSpacer();
    label(
        w,
        notice || t.protein + " " + fmt(d.p, 1) + " g",
        11,
        notice ? orange : dim,
    );
}
function board(data, family, notice = "") {
    const w = new ListWidget();
    w.backgroundColor = color("FFFFFF", "1C1C1E");
    w.setPadding(13, 16, 13, 16);
    w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
    w.url = URLScheme.forRunningScript();
    const small = family === "small",
        large = family === "large";
    if (small || !data) {
        header(w, small, data, notice);
        w.addSpacer();
    }
    if (!data) {
        label(w, notice || t.disconnected, 15, ink, true);
        w.addSpacer(5);
        label(w, t.tap, 11, dim);
        w.addSpacer();
        return w;
    }
    const d = data.days[6];
    if (small) {
        compact(w, d, notice);
        return w;
    }
    overview(w, d, data.at, notice);
    w.addSpacer();
    nutrition(w, d);
    w.addSpacer();
    readings(w, d);
    if (large) {
        w.addSpacer();
        chart(w, data.days, "c", t.caloriesWeek, t.kcal, green);
        w.addSpacer();
        chart(w, data.days, "k", t.weightWeek, "kg", blue);
    }
    return w;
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
async function menu(data, notice) {
    const i = await choose(
        "NutriBar",
        notice || (data ? t.updated + " " + time(data.at) : t.disconnected),
        [t.medium, t.small, t.large, t.dashboard, t.change, t.disconnect],
    );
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
