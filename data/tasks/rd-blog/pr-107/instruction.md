# 2FA setup: a read-only page, a POST to start, recovery codes shown once

Opening the 2FA setup page creates a secret, so a GET request writes to the database. Make
the page read-only and move creation to a POST.

**The page**: `GET /register/setup-two-factor` (`register.setup-two-factor`, component
`auth/SetupTwoFactor`) never writes. Its `step` prop says what to show:

- `begin`: no usable pending secret. Send no `qrCode`, `secretKey` or `recoveryCodes`. A
  secret or recovery codes that are missing or can't be decrypted count as not usable, and
  stay as they are.
- `scan`: a pending secret. Send `qrCode` and `secretKey`, the same on each visit, but not
  `recoveryCodes`.
- `recovery`: only on the first load after confirming. Send `recoveryCodes` and
  `continueUrl`, but not the secret or QR code. The next visit redirects.

A prop that isn't sent is left out of the page's props altogether, not sent as `null`.

Someone who has already confirmed 2FA is still redirected, as now.

**Starting**: `POST /register/setup-two-factor`, named `register.setup-two-factor.start`,
for logged-in users.

- Creates the secret and 8 recovery codes, clears an old confirmation, and redirects to
  the setup page. It replaces unusable values, but never a usable pending secret.
- Someone who has already confirmed is redirected home, and nothing changes.
- 6 a minute for each user, counted separately from confirmation attempts.

**Confirming**: a valid code now redirects to the setup page, which shows the recovery
step. `continueUrl` is a full URL: the page the user originally asked for, or else the URL
of the `dashboard` route for admins and of `home` for members.

**Browser history**: Inertia keeps page props in the browser's history. Encrypt the history
entries of the `scan` and `recovery` steps, and clear the history key on the next page the
user visits after the recovery step, whichever page that is, not on the recovery step
itself.

**The Vue page**

- `begin` has a button `Begin Setup` that posts to `/register/setup-two-factor`, with the
  URL as the only argument. Create that form with `useForm` before the confirmation form.
- `scan` keeps the current QR code and code entry screens and their wording. Confirming
  still posts to `/two-factor-challenge/confirm` with the error bag
  `confirmTwoFactorAuthentication`.
- `recovery` keeps its button `I've Saved My Recovery Codes`, which calls `router.visit`
  with `continueUrl` (or `/` if there is none) as the only argument.

**Test data**: `UserFactory::withTwoFactor()` should store a real secret and recovery
codes, encrypted the way Fortify does. No other GET route may write to the database or
fail with a server error, apart from the existing view counting and last-active tracking.

**Existing tests**: some check behavior that this changes, and will fail once it's done.
Leave those, and don't change the app's code to make them pass. Any other test that starts
failing is a real problem to fix.
