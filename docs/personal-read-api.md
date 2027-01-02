# Personal read API

Use a personal key with the `days:read` permission from a native app or a backend.
Keep each key in secure storage. Send it only in the Authorization header over
HTTPS. The service does not enable cross-origin browser access.

Try the [NutriBar examples](../examples/nutribar/README.md) for a Scriptable Home Screen widget or a macOS menu bar app.

## Create a key

Sign in to the dashboard, open **API → API keys**, enter a name and choose **Create key**.
Copy the key before closing the dialog. Only its last four characters are shown
afterwards. Use a separate key for each app so you can revoke access individually.

Anyone with a key can read daily totals across your entire history, including
weight and, if enabled, alcohol. The 31-day limit applies to each request.
To disconnect an app, open **API → API keys** and confirm **Revoke** for its key.
Revocation cannot remove data the app has already saved.

## Read daily totals

```http
GET /api/v1/days?start=2026-12-24&end=2026-12-25
Authorization: Bearer <personal-key>
```

Both dates are required exactly once. Use YYYY-MM-DD, including both endpoints,
up to 31 calendar days. Set both to the same date for a single day. The response
contains the account timezone (UTC by default) and one entry per local day,
oldest first. Today reflects records already in Nutrition MCP. Reading does not
trigger device sync.

- Calories are gross intake in kcal. Goals reflect history, weekday settings
  and any approved temporary calorie reduction for the date, before activity credit.
  Protein, carbs, fat and alcohol are in grams, water in ml.
- When alcohol tracking is off, both the intake and goal omit `alcohol_g`.
- A missing value is null. A measured zero stays zero. A nutrient total sums
  only known amounts and can be incomplete when some meals lack that nutrient.
- Weight is the last weigh-in in kg that day, ordered by logged time then ID.
  Weight does not carry over from an earlier day.
- Active calories are burned kcal, independent of the credit percentage.
  An Apple Health day total takes precedence over individual workouts.

Download the generated OpenAPI 3.1 description at `/api/v1/openapi.json`.
Its only operation is `listDays`.

## Key lifetime and errors

Up to five unexpired keys per account. A key expires seven days after creation
or its most recent successful read, whichever is later. Viewing the list does
not renew keys. Revocation takes effect without waiting for expiry.

Errors contain `ok: false`, a stable `error` code and a human-readable `message`.

| HTTP | Code                           | Client action                                                       |
| ---- | ------------------------------ | ------------------------------------------------------------------- |
| 400  | invalid_request, invalid_range | Correct the dates or remove extra parameters.                       |
| 401  | invalid_key, key_expired       | Stop retrying. Check the configuration or create a replacement key. |
| 403  | insufficient_scope             | Use a key with days:read.                                           |
| 429  | rate_limited                   | Wait for the Retry-After interval in seconds.                       |
| 503  | unavailable                    | Retain the key and retry later.                                     |

The limit is 30 authenticated requests per minute per user across keys on each
server instance. Failed lookups use separate per-IP and process-wide budgets.
A request without a well-formed key gets a 401 and uses neither. While a budget
is spent, keys this server instance has already accepted or created keep working.
Failures do not count toward MCP authentication bans.
