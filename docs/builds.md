# Kalma — Builds (EAS)

> From Phase 3, Kalma runs as **its own app** (a development build) instead of inside Expo Go.
> Builds are made on Expo's servers (EAS). Profiles are in `eas.json`; app identity is in `app.json`.

| Profile | What it is | Who uses it |
|---|---|---|
| `development` | Kalma with developer tools; loads code live from your computer | You, every day |
| `preview` | A normal-looking Kalma, installed directly (no store) | You and beta testers (Phase 4) |
| `production` | The store version | App Store / Google Play |

App identity: name **Kalma**, iOS bundle ID and Android package **org.teson.kalma**, link scheme `kalma://`.
The bundle ID / package can never change once the app is in a store.

---

## 1. One-time setup (computer)

1. Install the EAS tool: `npm install -g eas-cli`, then check it with `eas --version`.
2. Make a free Expo account at expo.dev if you don't have one. Turn on two-factor authentication (accounts-security §7.6).
3. Log in: `eas login`, then check with `eas whoami`.
4. In the Kalma folder, link the project: `eas init`. Say yes to creating the project. This adds `owner` and `extra.eas.projectId` to `app.json` — commit that change.

## 2. Android development build

1. In the Kalma folder: `eas build --profile development --platform android`
2. First time only: when asked to generate an Android keystore, say **yes**. EAS keeps it safe; never delete it from expo.dev (the store app must always be signed with the same key).
3. Wait. Free accounts queue, so expect roughly 10–30 minutes. The terminal (and expo.dev → Builds) ends with a **QR code and a link**.
4. On your Android phone, scan the QR code (or open the link) → **Install**. If Android asks, allow your browser to "install unknown apps". The app appears as **Kalma** with the K icon.

## 3. Daily work with the development build

1. Computer and phone on the same Wi-Fi. Run `npx expo start` as before.
2. Open **Kalma** (not Expo Go) on the phone. It lists your computer's server; tap it. Or scan the terminal's QR code with the phone camera.
   - The terminal now says it is using a *development build*. Press `s` to switch back to Expo Go if you ever need it.
   - Can't connect (office or public Wi-Fi)? Use `npx expo start --tunnel`.
3. Code changes still appear instantly. **Rebuild (section 2) only when** a library with native code is added or removed, `app.json` changes (name, icon, splash, plugins, permissions), or the Expo SDK is upgraded. Claude will say when a change needs a rebuild.
4. Kalma and Expo Go are **separate apps with separate data**. Guest data made in Expo Go does not appear in Kalma; sign in to get account data.
5. Expo Go stops working for Kalma once AdMob and RevenueCat are added (Phase 3B/3C).

## 4. iPhone development build (after the Apple Developer account is approved — not done yet)

1. Make sure the Apple Developer Program membership shows **Active** at developer.apple.com, and two-factor authentication is on.
2. Register your iPhone: `eas device:create` → choose **Website** → open the link/QR on the iPhone in **Safari** → download the profile → Settings → **Profile Downloaded** → Install. This tells Apple your iPhone may run test builds.
3. Build: `eas build --profile development --platform ios`. Log in with your Apple ID when asked and let EAS create and manage the certificate and provisioning profile (accept the defaults, including your registered iPhone).
4. When it finishes, open the link/QR on the iPhone → Install.
5. First open: iPhone asks for **Developer Mode**. Settings → Privacy & Security → Developer Mode → On, restart, confirm.
6. Daily work is the same as section 3.
7. Adding another iPhone later: run step 2 for it, then build again (the build only runs on iPhones registered before it was made).

## 5. Before preview and production builds

- **Cloud settings:** `.env` stays on your computer and is never uploaded, so EAS builds don't see it. Development builds are fine (code comes from your computer). Before the first `preview` build, add `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` to the project's EAS environment variables (expo.dev → Project → Environment variables, or `eas env:create`), for the `preview` and `production` environments.
- **Placeholder artwork:** icon, Android adaptive icon, notification icon and splash are placeholders (see `assets/images/README.md`). Replace them before the store.
- **Version numbers:** `version` in `app.json` is what users see (1.0.0). Build numbers are kept by EAS (`appVersionSource: remote`) and go up automatically for production builds.
