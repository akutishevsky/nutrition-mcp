# NutriBar

Two optional clients for the [personal read API](../../docs/personal-read-api.md). Both read from **nutrition-mcp.com**. Neither writes to your account or needs a server change.

- **iPhone and iPad** — a Scriptable widget for the Home Screen and Lock Screen. Small shows calories and protein. Medium adds macros, water, weight and active energy. Large adds seven-day calorie and weight charts.
- **Mac** — a native menu bar app for today's totals. It starts with clearly labelled sample data until you connect.

## Create a key

Sign in to the [dashboard](https://nutrition-mcp.com/dashboard), open **API → API keys** and create a separate key for each device. Copy it when shown and paste it only into the client's secure input. Anyone with the key can read your entire daily summary history. A successful read renews access for seven days, so automatic refresh can keep a key active.

## Scriptable

1. Install [Scriptable](https://scriptable.app/) and create a script named **NutriBar**. Copy the entire [NutriBar.js](scriptable/NutriBar.js) file into the editor, save it and run it in the app.
2. Paste the key, tap **Connect** and check the medium preview. Running the script again offers all three previews and connection settings.
3. Add a Scriptable widget to the Home Screen. Edit the widget, select **NutriBar** as its script and leave the parameter empty.
4. Tap **↻** to fetch fresh data in place on [supported Scriptable widgets](https://scriptable.app/docs/reference/widgetstack/#addrefreshbuttontitle) on iOS or iPadOS 17 or later. If the button is unavailable, tap the widget to run the script in Scriptable. The script requests its next automatic update after 15 minutes. The OS decides the actual timing.

For the Lock Screen, add a circular, rectangular or inline Scriptable widget and select the same script. The calorie summary uses symbols and text so the status stays readable in monochrome.

On the Home Screen, leave **Parameter** empty for automatic appearance. When Scriptable supports a transparent background, the widget lets 73% of the wallpaper through in light mode and 40% in dark mode. Use `light` or `dark` to fix the appearance, `60%` to set transparency, or `dark solid` for an opaque dark background. Check transparency on the Home Screen. In-app previews use a solid background.

Scriptable stores the key and the latest seven days of display data in its keychain. Only run scripts you trust in Scriptable. If a request fails, the widget can show a timestamped, cached result for the same account day. An authentication failure clears that cache.

## macOS

On macOS 14 or later with Xcode Command Line Tools and Swift 5.9 or newer, run from the repository root:

```sh
examples/nutribar/macos/build.sh
open examples/nutribar/macos/build/NutriBar.app
```

Click the leaf in the menu bar, choose **Connect NutriBar** and paste the key. The locally built app is ad hoc signed. It stores the key in macOS Keychain and keeps the summary in memory. It refreshes when you open the panel, when the Mac wakes and every 15 minutes while running. Use the refresh button for an immediate update.

Open the gear menu to adjust panel transparency. **Auto** follows the Mac appearance, with 56% transparency in light mode and 38% in dark mode. The panel stays opaque when Reduce Transparency is on.

## Reading the numbers

Both clients compare intake with each daily goal. Blue means below 95%, green covers 95% through 105%, yellow means above 105% but below 120%, and red starts at 120%. Bars fill up at 100%. Percentages keep counting above that.

Dates follow the account time zone. Remaining calories are the daily goal minus intake, before activity credit. Active energy is shown separately. Missing values are distinct from measured zeros. Chart averages include only recorded values. The widget shows the number of recorded days out of seven.

## Language and privacy

Both clients follow the device language for English, German, Spanish, French, Dutch, Polish, Italian, Ukrainian, Japanese, Turkish and Simplified Chinese. Other languages fall back to English. The Mac build extracts the shared JSON catalog from the standalone Scriptable file. Each client also has short labels for its own layout. Rebuild the Mac app after editing the translations.

The widget and menu bar can expose health data on a shared screen. To remove local credentials, choose **Disconnect** in Scriptable or **Remove local key** in the Mac settings. Revoke the key in the dashboard to stop further access from any copy of it.
