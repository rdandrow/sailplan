# Three user-related fixes: home redirect, seeded 2FA, stale author names

**1. One place decides where a user lands**

Add `User::homeUrl(): string`. It returns the `dashboard` route's URL for admins and
master admins, and the `home` route's URL for members. Use it in `LoginResponse`,
`RegisterResponse` and `RegisterController` in place of their own copies of that rule.
Both responses send a user with confirmed 2FA to the URL they originally asked for, if
there is one, and otherwise to `homeUrl()`. Login already honors the intended URL;
registration doesn't yet.

**2. Seeded 2FA data must be real**

`DashboardSeeder` marks some users as having confirmed 2FA, but stores plain-text values
that Fortify can't decrypt, so those accounts can never pass their 2FA challenge.

- Every seeded user with confirmed 2FA needs a valid secret and 8 recovery codes,
  encrypted the way Fortify stores them.
- The login accounts the README lists (ryan, sarah, mike, emily, james, priya and alex
  `@example.com`) must never be given 2FA by a seeder, even when they are most of the
  users. `DashboardSeeder` still gives 2FA to at least one other user when there is one.

**3. Renaming or deleting a user leaves old data in the caches**

The blog cache and the dashboard metrics cache both hold author names and post counts.
Deleting a user removes their posts through a database cascade, which fires no `BlogPost`
events.

- Changing a user's name, or deleting a user, takes effect in both caches at once, with
  cache stores that support tags and those that don't.
- Saving a user without changing their name must not clear the caches. It happens every
  few minutes for each active user.
