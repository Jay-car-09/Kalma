# Kalma — Monetization (Spec Section 6)

> Source of truth for Free vs Paid, limits, subscriptions and ads.
> Read with CLAUDE.md, docs/data-model.md (section 6: tier limits) and docs/accounts-security.md.
> Items marked **OWNER DECISION** have a recommended default; the owner confirms before Phase 3 is built.

---

## 1. The two tiers (fixed)

| | Free | Paid |
|---|---|---|
| Trackers stored | 10 total (active, done and archived all count) | Unlimited |
| Notified trackers | 5 | Unlimited |
| Dashboard, analytics, reminders, sync, export, app lock | Yes | Yes |
| Fixed banner ad | Yes | **Yes** (owner decision: the banner shows on every tier) |
| App open ad (the pop-up) | Yes, at most once every 12 hours | None |

- **One debt = one tracker**, whatever its direction or module.
- Limits come only from `getLimits(isPaid)` and are enforced in the data layer (already built).
- Nothing else differs between tiers. No feature is held back to push upgrades.

## 2. What "Paid" is

- **An auto-renewing subscription**, sold through the App Store and Google Play, managed with **RevenueCat**.
- One RevenueCat **entitlement** named `paid`. `isPaid` = "the `paid` entitlement is active". This replaces the dev "Pretend Paid" switch, which stays available in development builds only.
- **Products — OWNER DECISION:** recommended: one **monthly** and one **yearly** plan (yearly cheaper per month). Prices, any free trial, and an optional one-time "lifetime" purchase are the owner's call. Prices are set in the store consoles, not in code; the app shows the store's localized price.
- **Guests can buy Paid.** The purchase belongs to the phone's Apple ID / Google account. "Restore purchases" brings it back after reinstalling.
- **Signed-in users:** on sign-in, the app tells RevenueCat the Supabase user ID (`logIn`), so Paid follows the account to the user's other phones, including across iPhone and Android. On sign-out, call RevenueCat `logOut`.
- **Offline:** RevenueCat caches the last known status, so Paid users aren't downgraded by a bad connection. Store grace periods for failed renewals are respected automatically.
- **Upgrade screen:** opened from the limit prompts and the Account tab ("Kalma Paid"). It lists exactly three benefits — unlimited trackers, unlimited reminders, **no pop-up ads** — plus the plans, "Restore purchases", and links to the terms and privacy policy (store requirement). Calm, monochrome, no countdown timers, no fake urgency, no pre-selected upsell tricks.

## 3. Limits past the cap (already built; restated)

- **11th tracker on Free:** blocked with a calm prompt — "Free covers up to 10 trackers. Delete one, or upgrade for unlimited." Archiving does not free a slot.
- **6th Notify on Free:** blocked — "Free includes reminders for 5 trackers. Turn one off, or upgrade for unlimited."
- **Limits never delete data.**

## 4. Downgrade (Paid ends → Free)

When the subscription expires or is cancelled and the period ends:
1. **All data is kept.** Nothing is deleted or archived automatically.
2. **Over 10 trackers:** the user can view, edit, pay and delete everything, but can't add new trackers until they have fewer than 10. A calm notice explains this once.
3. **Over 5 notified:** the reminders engine notifies only the 5 with the earliest due dates (already built). A one-time screen **"Choose your 5 reminders"** lets the user pick which 5 stay on; the rest switch Notify off. If they skip it, the earliest-5 rule applies and they can change it any time.
4. The app open ad returns (the banner never left).
5. Re-subscribing restores everything instantly; Notify choices aren't changed back automatically.

## 5. Ads (Free only) — Google AdMob

### 5.1 Placements (exactly two; no other ad types, ever)
**A. Fixed banner**
- One **anchored adaptive banner**, directly above the tab bar, on every main screen (Home, Trackers, tracker detail, Settings, Account).
- The layout always **reserves its height**, so content never jumps when an ad loads or fails. While no ad is loaded, the reserved space shows the calm placeholder (neutral surface, hairline top border).
- **Not shown on:** the lock screen and privacy cover, the sign-in email/code screens, the upgrade screen, system permission prompts, and **while the keyboard is open** (prevents accidental taps).

**B. App open ad (the pop-up) — Free only** *(owner chose Option A)*
- Uses AdMob's **app open ad** format — Google's format for the moment an app opens or returns to the foreground. AdMob does not allow its interstitial format on app launch, so the interstitial format is **not** used.
- Shown by Google's own full-screen layout; the user can close it at any time (no forced wait). It may contain video.
- **Timing:** preload the ad in the background; show it **while Kalma is opening or returning, before Home is interactive**. When the user closes it, they land on Home. If the ad isn't ready in time, skip it — never make the user wait for an ad, never show it late over content.
- **Frequency:** at most **once every 12 hours** per phone — enforced in the app *and* with an AdMob frequency cap on the ad unit.
- **Never shown:**
  - on the very first app launch (first impression stays ad-free);
  - when the app was opened by tapping a reminder (the user came to act);
  - while the app lock screen is showing (show it after a successful unlock, or skip);
  - during sign-in, onboarding, or any sheet or prompt;
  - to Paid users.
- **Banner interaction:** Google advises against showing app open ads on top of other ads, so the banner is **not rendered while the app open ad is on screen**; it appears once the ad is closed.

**Exactly these two ad placements. No other ad types, ever.**

### 5.2 Keeping ads calm and safe
- The ad creatives themselves are the advertisers' (they may be colourful). Kalma keeps the **frame** monochrome and the placements few, fixed and predictable.
- **Ad category blocking — OWNER DECISION (strongly recommended):** in AdMob's blocking controls, block gambling & betting, get-rich-quick, and loan / credit / online-lending categories, plus specific advertiser URLs of online lending apps as they appear. Kalma's users are managing debt; ads for more debt or gambling contradict the app's purpose.
- **Personalized ads — owner decision: ON, using Google's standard personalization only, with consent.**
  - Google's publisher policy forbids personalized ads based on negative financial status or detailed financial information such as a high debt load. Therefore **Kalma never sends any of its own data** (debts, amounts, types, balances, names) to the ad network — no custom targeting, no keywords, no user IDs.
  - Personalization comes only from Google's own signals and the phone's advertising ID, and only with the user's permission:
    - Use Google's consent tool (User Messaging Platform) for the consent message.
    - On iPhone, show Apple's App Tracking Transparency ("Allow tracking?") prompt, preceded by one calm Kalma explainer screen, at a calm moment — never on first launch, never during sign-in or while adding a tracker.
    - If the user declines either, serve **non-personalized ads**. Kalma works identically either way.
  - Settings → Privacy: a row to review and change ad consent at any time.
  - The owner's Terms of Service / Privacy Policy and the store privacy disclosures (App Store privacy details, Google Play Data safety) must describe this before release.
- **Tracker data never reaches the ad SDK** (accounts-security.md §7).
- **Test ads only** in development; real ad unit IDs only in release builds. Never tap your own live ads.

### 5.3 Paid and ads
- When `isPaid` is true: **no app open ads** (none are requested). The **banner stays** on every tier.
- All wording must match: the upgrade screen and store listing say **"No pop-up ads"** — never "ad-free" or "no ads".

## 6. Store requirements to remember
- Subscriptions must be bought through Apple / Google in-app purchase (no external payment links).
- Show prices, renewal period and "cancel anytime in your store settings" on the upgrade screen.
- The delete-account screen already tells Paid users that deleting the account doesn't cancel the subscription.

## 7. Future-module hooks
- Future modules' trackers count toward the same Free limits. [HOOK]
- If future modules ever add paid-only features, they get new RevenueCat entitlements; the `paid` entitlement keeps its current meaning. [HOOK]
