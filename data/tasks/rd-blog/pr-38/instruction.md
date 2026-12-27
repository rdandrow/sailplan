# The 2FA setup page must not lock out users who already have 2FA

`GET /register/setup-two-factor` (route `register.setup-two-factor`) creates a new secret
and new recovery codes on every visit, even for someone who has already confirmed 2FA.
Their authenticator app then no longer matches, so their next login locks them out.

Make the setup flow safe to repeat.

**The setup page**

- Someone who has already confirmed 2FA (they have a secret and a confirmation time) is
  redirected, and nothing stored about their 2FA changes. Admins and master admins go to the `dashboard` route, members to `home`.
- A secret that is waiting to be confirmed is shown again unchanged on every visit, so a
  refresh doesn't spoil a QR code that was already scanned.
- A new secret and 8 recovery codes are created only when there is no usable pending
  secret. A secret with no recovery codes, or values that can't be decrypted (some seed
  data is plain text), counts as unusable and is replaced. It must not cause an error.
- Creating a new secret also clears any old `two_factor_confirmed_at`. A user with a
  confirmation time but no secret isn't confirmed: they get the page.
- The page is still the Inertia component `auth/SetupTwoFactor`, with the props `qrCode`,
  `secretKey` and `recoveryCodes`.

**Confirming** (`POST /two-factor-challenge/confirm`, field `code`)

- A valid code confirms 2FA and sends the user to the page they originally asked for, or
  to their home as above.
- A wrong code leaves 2FA unconfirmed. Its error is on `code`, in the error bag
  `confirmTwoFactorAuthentication`.
- Someone who has already confirmed is redirected home, and their confirmation time stays
  as it was.
- Someone with no pending secret is redirected to `register.setup-two-factor`.
- Each user gets 6 attempts a minute, then a 429. One user's attempts don't count against
  another's.
