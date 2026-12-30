# Budslink Controller

A companion app for **Realme Buds Neo 3**: battery for each bud and the case, noise control
(noise cancellation / transparency / off), gaming mode, sound effects and **Find My Buds**.
It is a React + Vite web app that also builds into an Android APK with Capacitor.

> **Status: design demo.** The screens work, and your choices (noise mode, sound effect,
> toggles) are saved on the device, but the battery levels and signal strength are sample data.
> There is no Bluetooth link to the buds yet, because Realme has not published the buds'
> control protocol. The header shows a *Demo data* badge so this is clear in the app too.

## Run it on your computer

Needs Node.js 22 or newer.

```bash
npm ci
npm run dev        # opens on http://localhost:3000
```

Other scripts: `npm run lint` (TypeScript check), `npm run build` (production build in `dist/`),
`npm run preview`.

No API key is needed. (The project was started in Google AI Studio, which adds a Gemini key
setting, but the app never calls Gemini, so the key is no longer built into the page.)

## Android APK

The **Build Android APK** workflow builds a debug APK on every push to `main` and on pull
requests. Open the run in the *Actions* tab and download **Budslink-Android-APK**. Runs on `main`
(and manual runs) also put it on the `apk-downloads` branch, so on the phone you can open
`https://github.com/its-r-k/Bus-3-neo/raw/apk-downloads/Budslink-debug.apk`.

To build it yourself (JDK 21 and the Android SDK needed):

```bash
npm run build
npx cap add android     # first time only
npx cap sync android
cd android && ./gradlew assembleDebug
```

## Website (GitHub Pages)

The **Deploy to GitHub Pages** workflow publishes `dist/` on every push to `main`.
It needs Pages turned on once: *Settings → Pages → Source: GitHub Actions*.

## Project layout

| Path | What |
|---|---|
| `src/App.tsx` | The whole interface |
| `src/index.css` | Tailwind CSS v4 entry |
| `capacitor.config.ts` | Android app id `com.budslink.controller`, name *Budslink* |
| `.github/workflows/` | CI (type check + build), Android APK, GitHub Pages |
