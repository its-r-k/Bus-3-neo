# Budslink Controller

A universal companion app for Bluetooth earbuds, headphones and speakers on Android.
It connects for real over Bluetooth and shows what each device can do:

| Device | What works | How |
|---|---|---|
| **realme Buds Air 7 / Air 7 Pro** | Left, right and case battery with charging, noise control (Off, Transparency, ANC Mild / Moderate / Max, Smart ANC), game mode, the 4 sound presets, Find my buds, firmware version | realme Link protocol over RFCOMM |
| Other **realme, OnePlus, OPPO** buds | Battery per bud and case, Off / Transparency / ANC, game mode, Find my buds; any other mode the buds report shows up as "Mode slot N" | same protocol, generic profile |
| **Anker Soundcore** headphones and buds | Battery; noise control is experimental (models differ) | Soundcore protocol over RFCOMM |
| **JBL, boAt**, soundbars, anything else | Name, connection and the battery level Android itself reads (HFP), plus the BLE Battery Service where the device has one | Android |

> **Not tested on real hardware yet.** The protocols come from published open-source work (see
> [NOTICE.md](NOTICE.md)) and the parser passes tests with captured packets, but it has not been tried
> on a phone with these exact buds. If a control does nothing, the **Lab** tab's log shows why.

## The Lab tab (for devices nobody has decoded yet)

JBL and boAt have not published their control protocols and no open project has decoded them. The Lab
helps capture what your own device says, so support can be added:

- **Read services**: the device's SDP service list, with known services named.
- **Auto-probe links**: opens each vendor service and Serial Port, sends only the read-only "hello",
  "battery" and "state" queries of the known protocols, and reports which one answers.
- **Try channels 1–30**: opens raw RFCOMM channels without a service record (can briefly drop call audio).
- **BLE scan / BLE services**: lists BLE devices, then reads every readable characteristic and listens to
  every notifying one.
- **Console**: open a link and send bytes (raw, or wrapped as a realme or Soundcore frame).
- **Copy** the log to share it.

Safety: Budslink has no firmware-update code, never writes to firmware-update (DFU/OTA) BLE services,
and the probes only ask questions. Bytes you type in the Console are sent as they are.

## If it won't connect

1. The buds must be connected to the phone for audio first (pair them in Android's Bluetooth settings).
2. Only one app can hold the control link. Force-stop **realme Link**, **HeyMelody** or **Soundcore**
   (the app shows a button for this), then open the device again.

## Run it on your computer

Needs Node.js 22 or newer.

```bash
npm ci
npm run dev        # web preview with sample data, http://localhost:3000
npm test           # protocol tests
npm run lint       # TypeScript check
```

## Android APK

The **Build Android APK** workflow builds a debug APK. Manual runs and pushes to `main` put it on the
`apk-downloads` branch: `https://github.com/its-r-k/Bus-3-neo/raw/apk-downloads/Budslink-debug.apk`.
Each CI run signs with a new debug key, so uninstall the old Budslink before installing a new APK.

Build it yourself (JDK 21 and the Android SDK):

```bash
npm run build
npx cap add android
node scripts/patch-android.mjs   # adds the native Bluetooth bridge
npx cap sync android
cd android && ./gradlew assembleDebug
```

## Project layout

| Path | What |
|---|---|
| `src/App.tsx` | The interface: Devices, Controls, Lab |
| `src/bt/oppo.ts` | realme / OnePlus / OPPO protocol and model table |
| `src/bt/soundcore.ts` | Soundcore protocol |
| `src/bt/controller.ts` | Connects one device and keeps its state |
| `src/bt/probe.ts` | Lab probes |
| `src/bt/bridge.ts` | TypeScript side of the native plugin |
| `native/android/BudsBridgePlugin.java` | Native Bluetooth bridge (RFCOMM, BLE, bonded devices) |
| `scripts/patch-android.mjs` | Adds the bridge and permissions to the generated Android project |
