<!-- DRAFT. Rewrite as a request: the behavior wanted, and any name or message the
tests depend on. Remove how it was done and what was tested. Then set
"instruction: ready" in task.yaml. -->
# Fix post links, rate limits, and profile websites, and paginate /blog

## Summary

Roadmap: Phase 1 / rate limits, post links, `/blog` pagination, and profile websites.

- **Post links.** A post's link follows its title until the post goes live, then never changes, even if it's unpublished and retitled. Unpublishing clears `published_at`, so a new `blog_posts.slug_locked` column records that the post was live. Titles with no usable characters (emoji, for example) get `post` instead of an empty link.
- **`/blog` pagination.** 10, 25, or 50 posts per page, with the choice and filters kept in the URL, and without loading each post's content. The newest four featured posts lead page 1 only; any others join the list (a fifth used to appear nowhere). A page past the end redirects to the last page, and malformed filters are ignored (`?author=abc` was a 500).
- **Rate limits.** Numeric throttles without a prefix share one count per user, so six likes could block a password change. Social actions, saving posts, image uploads, creating users, and password changes now count separately.
- **Profile websites.** Only http(s), and no `@` before the site name. Author pages show the site name the browser resolves, so look-alike characters can't disguise it.

## Decisions

Made by the owner on 2026-12-10: keep the original link rather than redirect, and show featured posts on page 1 only.

## Test plan

- [x] `composer test`: 1127 passed
- [x] `npm run test:run`: 1848 passed, 1 skipped
- [x] `npm run types`, `lint:check`, `format:check`, `pint --test`
- [x] Migration run up, down, and up again on the dev database
- [x] `/blog` paging, per-page choice, search, and Back in Chromium at desktop and phone width, light and dark. This ran before the review fixes; the author page was checked after them.
- [x] CI on 6ee2127: [`quality`](https://github.com/rdandrow/rd-blog/actions/runs/48568607698) and [`ci`](https://github.com/rdandrow/rd-blog/actions/runs/48568607778) passed

## Screenshots

Seeded data.

**Page 1, desktop**

![blog-page1-desktop-light](https://gist.githubusercontent.com/rdandrow/29f3a250e066e38cc978107413a8efcc/raw/f469ad9961351082077b5ca15b15741793425383/blog-page1-desktop-light.jpg)

**Page 2, desktop**

![blog-page2-desktop-light](https://gist.githubusercontent.com/rdandrow/29f3a250e066e38cc978107413a8efcc/raw/f469ad9961351082077b5ca15b15741793425383/blog-page2-desktop-light.jpg)

**Page 1, phone**

![blog-page1-phone-dark](https://gist.githubusercontent.com/rdandrow/29f3a250e066e38cc978107413a8efcc/raw/f469ad9961351082077b5ca15b15741793425383/blog-page1-phone-dark.jpg)

**No results**

![blog-no-results-desktop-dark](https://gist.githubusercontent.com/rdandrow/29f3a250e066e38cc978107413a8efcc/raw/f469ad9961351082077b5ca15b15741793425383/blog-no-results-desktop-dark.jpg)

## Changed existing tests

- `PublicBlogPostViewingTest`: `posts` is now a paginator (`posts.data`). "does not limit regular posts" is removed because the page is now limited on purpose; `BlogPaginationTest` covers the new behavior.
- `RateLimitingTest`: the like and follow tests only asserted that at least one request succeeded, so they passed with no limit. Replaced with exact limits.
- `PostgreSQLQueryOptimizationTest`: uses the renamed `getPublishedPosts`, and allows three queries instead of two (the count is new).

## Test review (`review-tests`)

- Mutation: 59 mutations by hand. Two survived at first: the tie-break order now has an exact assertion, and the other showed code that did nothing, which was removed. All mutations of the current code are killed.
- Flakiness: the four new or changed backend test files passed 5 shuffled runs, and the new frontend tests passed 3. Tests added by the review fixes ran in the full suite only.

## Review

`/code-review` ran twice, the second time on the first round of fixes. The last commit, which fixes the second round, wasn't reviewed again. Not changed:

- Posts unpublished before this migration can't be told from drafts, so they stay unlocked. Nothing is deployed yet.
- Websites saved earlier aren't migrated; the author page now shows where they really go.
- The caching guide's example still passes unvalidated filters. Phase 2 removes that guide.

## Lessons recorded

Testing and browser-check traps, in `.claude/project-profile.md`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
