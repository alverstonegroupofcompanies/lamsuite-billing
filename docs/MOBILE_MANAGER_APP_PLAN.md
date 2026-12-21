# LamSuite Manager — Mobile App Plan

Status: **draft, awaiting approval** · 2026-12-17

A phone app (Android + iOS) for owners, admins and managers to watch their stores live,
approve counter requests remotely, and get reliable push alerts.

---

## 1. What exists today (from the code)

| Area | Today | Gap for mobile |
|---|---|---|
| Login | `POST /api/login` (Sanctum bearer, TOTP 2FA) | Reuse as-is; add device registration |
| Store scope | `users.store_id` + `allowed_store_ids`; empty = all stores (`User::accessibleStoreIds`, `canViewAllStores`) | Works. Admin panel needs an explicit **"All stores"** toggle so it is not implied by an empty list |
| Approvals | `ApprovalGrantController`: approver types PIN **at the counter**, or admin pre-issues a **one-time PIN** (`/api/admin/approvals/one-time-pins`) | No way to *request* approval from a manager who is not at the counter → new **remote approval request** flow |
| Live cart | Till autosaves the open cart to `document_drafts` every ~2 s (`draftAutosave.ts`, `DraftController`) with payload, items, total, customer | Read it from the admin side, per store/counter; announce changes in real time |
| Realtime | Reverb websockets, `StoreNotice` on `store.{id}` channel | Channel auth only checks the user's **primary** `store_id` → fix to `canAccessStore()` |
| Alerts | `notifications` table + `OperationalAlertService` (negative stock, large discount, offline payment) | Not pushed anywhere → send as push |
| Push | **None** | New: device tokens table, push service, queue job |

## 2. Tech choice

- **Expo (React Native + TypeScript)** in a new `mobile/` folder — one codebase for Android and iOS; Expo/EAS are already installed on this Mac.
- `expo-router` (file-based tabs), **NativeWind** (Tailwind, same tokens as the desktop redesign), **Lucide icons** (same family as desktop/admin panel), Reanimated for motion, `expo-haptics`.
- **Push: Expo Push Service** (wraps FCM for Android + APNs for iOS, one HTTPS call from Laravel, receipts for dead tokens). Requires an EAS **development build** (Expo Go no longer receives remote push).
- `expo-secure-store` for the token, `expo-local-authentication` for Face ID / fingerprint, Reverb via `pusher-js` for live screens.

## 3. App screens

Bottom tabs: **Home · Approvals · Live · Alerts · More**. Store switcher at the top of every screen (shows only assigned stores, plus "All stores" when the user may see all).

1. **Sign in** — username/email + password, TOTP step if enabled, then "unlock with Face ID / fingerprint" on later opens. Only roles `super_admin, store_owner, admin, manager` may sign in.
2. **Home** — today's sales, bill count, average bill, payment-mode split, sales by counter, open counters, pending approvals badge; pull to refresh. Reuses `AdminDashboardController`.
3. **Approvals** — inbox of requests from counters: counter, cashier, action (discount / price override / edit / cancel / return / sell beyond stock…), the reason text from the till, bill lines and the figures that tripped the rule. Big **Approve** (confirmed with biometric) / **Reject** (with reason). Expiry countdown. Second section: **Issue one-time PIN** for a counter + actions + minutes, shown large with copy/share.
4. **Live** — every counter in the store as a card: online/offline, cashier, items, running total, last change "3 s ago". Tap → live bill screen: lines updating as the cashier scans (highlight on change), discounts, customer, salesperson. Plus "Recent bills" feed of committed invoices.
5. **Alerts** — negative stock, large discount, offline payment exceptions, counter offline, approval handled by someone else. Tap opens the related item.
6. **More** — counters (lock / unlock / reset unlock PIN — existing endpoints), notification preferences (per store, per type, quiet hours), my devices, sign out.

Design: light + dark mode, large tap targets, skeleton loaders, haptic on approve, empty states with illustrations, INR lakh/crore formatting, DD-MM-YYYY.

## 4. Backend changes (Laravel)

1. **`push_devices`** table + `POST/DELETE /api/mobile/devices` (user, expo token, platform, app version, last seen). Removed on logout and when Expo reports `DeviceNotRegistered`.
2. **`PushService`** + queued `SendPushJob` (retry/backoff, batches of 100, receipt check). Audience = users whose `canAccessStore(store)` is true, role in approver roles, and preferences allow that type.
3. **Remote approval requests** — table `approval_requests` (store, counter, document external id, actions, reasons, bill snapshot, requested by, status `pending/approved/rejected/expired/cancelled`, decided by, expires_at ≈ 5 min).
   - Till: `POST /api/approvals/requests`, `GET /api/approvals/requests/{id}` (poll fallback), `POST …/{id}/cancel`.
   - Mobile: `GET /api/mobile/approvals?status=pending`, `POST …/{id}/approve`, `POST …/{id}/reject`.
   - Approve = row-locked "first one wins", then mints the grant via the existing `ApprovalService::issue()` (`mode = remote`), so settling inside the save is unchanged. The token goes back to the till over Reverb (counter channel) + poll. Other managers get "handled by X".
   - Everything audited in `AuditLog`.
4. **Live bills** — `GET /api/mobile/live?store_id=` (open drafts per counter + presence) and `GET /api/mobile/live/{draftId}`; new `StoreNotice` kind `draft.changed` (throttled to ≤1/s per draft, no business fields — the app re-fetches).
5. **Fix** `routes/channels.php` `store.{storeId}` to use `canAccessStore()`; add `counter.{id}` channel for the till.
6. **Alerts → push** from `OperationalAlertService` and counter offline events.
7. **Notification preferences** — `user_preferences` key `mobile.notifications`.
8. Tests run on MySQL (per our known SQLite blind spots).

## 5. Desktop till changes

`ApprovalDialog` gets a third option **"Ask a manager"** next to Approver PIN / One-time PIN: sends the request, shows a waiting state with the countdown and who was notified, auto-resumes the same save with the token when approved, shows the rejection reason otherwise. Existing PIN paths stay as they are (they also work offline from the phone).

## 6. Admin panel changes

User form: explicit **Stores: [All stores] / [Selected stores…]** and a **"Can use mobile app"** switch; a "Mobile devices" list per user with revoke.

## 7. Delivery phases

| # | Phase | Result you can check |
|---|---|---|
| 1 | Backend foundation: push devices, push service, approval requests, live endpoints, channel fix, tests | API tests green on MySQL |
| 2 | Mobile scaffold: Expo app, design system, icons, sign-in + biometric, store switcher, Home | Runs on iOS simulator / Android emulator |
| 3 | Approvals end to end: inbox, approve/reject, one-time PIN, push, till "Ask a manager" | Till asks → phone buzzes → approve → bill saves |
| 4 | Live bills + counters + alerts | Scan on till, see the line appear on phone |
| 5 | Polish + release: app icon, splash, dark mode, EAS builds (APK/AAB + TestFlight), docs | Installable builds |

Work happens on a **new branch from `main`** (`feat/mobile-manager-app`) in its own worktree, so it does not mix with the uncommitted UI-redesign work on `feat/ui-redesign`.

## 8. What I need from you

1. **Approve the stack**: Expo React Native + Expo Push (recommended).
2. **Accounts for real push** (needed by phase 3; I build everything before that): an **Expo account** (EAS project), a **Firebase project** (`google-services.json` for Android), and an **Apple Developer account** for iOS push/TestFlight. You do the sign-ins; I wire them up.
3. **App name / icon**: "LamSuite Manager" with the existing app icon, unless you prefer something else.
4. **Approval security**: require Face ID / fingerprint (or app PIN) on every Approve — recommended yes.
5. **Push content**: show amount and discount in the notification text on the lock screen (useful) or only "Approval needed at Counter 2" (more private)?
