<!-- DRAFT. Rewrite as a request: the behavior wanted, and any name or message the
tests depend on. Remove how it was done and what was tested. Then set
"instruction: ready" in task.yaml. -->
# Posts: enforce who can create, view, and edit them in the policy

## Summary
Roadmap: Phase 1 / `BlogPostPolicy::create`, admin `show` authorization, and the dead `/dashboard` links.

`BlogPostPolicy` let any user create posts and view any draft, and the admin show page had no check, so any admin could read another admin's drafts.

- **Create** (form, store, image upload): admins and master admins only.
- **View:** until a post is live, only its author and master admins. A scheduled post isn't live until its publish time (`BlogPost::isLive()`).
- **Edit:** the author, or any master admin. Admins publish without approval, so unpublishing is how a master admin takes a post down. **Delete** stays author-only.
- **Drafts list:** every author's for master admins ("All Drafts"), your own otherwise. The published list stays own-only. Edit and Delete show only where the policy allows them.
- **Stale saves are rejected.** Two people can now edit one post, so the form sends the version it loaded. A rejected save keeps the auto-saved draft.
- Admin post pages send only the author's id and name, not their email, 2FA, and activity dates.
- Breadcrumbs on the five admin post pages use the Wayfinder `dashboard()` route.

## Done when
- [x] Only admins and master admins can create posts, with the test rewritten first
- [x] Only master admins can view or edit another admin's drafts, and the lists match
- [x] No admin post page links to `/dashboard`

## Test plan
- [x] Test-first: the new tests were run and seen failing before each change
- [x] `composer test`: 1043 passed. `npm run test:run`: 1808 passed, 1 skipped
- [x] `types`, `lint:check`, `format:check`, `pint --test`
- [x] Browser: drafts, show, and edit pages as admin and master admin (desktop and phone, light and dark), plus a real save and a real conflict. The last commit (draft kept on rejection, double submit) came after that and is covered by unit tests only
- [x] `/code-review` (high), twice. Fixed: stale overwrite, demoted authors passing the policy, author details exposed, draft lost on a rejected save, false conflict on double submit, and copy, type, and test nits

Accepted, not fixed: two saves in the same second or at the same instant can still overwrite each other (timestamps are whole seconds, and there is no lock). Auto-saves from before this change carry no version; nothing is deployed yet.

## Test review (`review-tests`)
- Mutation: `pest --mutate` on `BlogPostPolicy` scored 100% on the first commit; no authorization mutant survived in the controller or store request. 10 hand-picked mutations on the second commit were all killed
- Flakiness: 3 shuffled runs of the affected suites, all green
- Coverage: see below

## Screenshots
| Master admin: All Drafts | Regular admin: My Drafts |
|---|---|
| ![all-drafts-desktop-light](https://gist.githubusercontent.com/rdandrow/f7ea9ee778649670832cc9a800d9c2b3/raw/1b01b91aa3b1a79fd847eca185ef6b2b25070667/all-drafts-desktop-light.jpg) | ![my-drafts-desktop-dark](https://gist.githubusercontent.com/rdandrow/f7ea9ee778649670832cc9a800d9c2b3/raw/1b01b91aa3b1a79fd847eca185ef6b2b25070667/my-drafts-desktop-dark.jpg) |

| All Drafts (phone, dark) | Rejected stale save (phone) |
|---|---|
| ![all-drafts-phone-dark](https://gist.githubusercontent.com/rdandrow/f7ea9ee778649670832cc9a800d9c2b3/raw/1b01b91aa3b1a79fd847eca185ef6b2b25070667/all-drafts-phone-dark.jpg) | ![edit-conflict-phone-light](https://gist.githubusercontent.com/rdandrow/f7ea9ee778649670832cc9a800d9c2b3/raw/1b01b91aa3b1a79fd847eca185ef6b2b25070667/edit-conflict-phone-light.jpg) |

## Changed existing tests
- `BlogPostPolicyTest`: the "all users can" tests for `create`, `view`, and `viewAny`, and "denies master admins from updating", asserted the old rules and are rewritten. The "authorization matrix" test and the roleless non-author cases are removed; the per-method role tests cover them.
- `RoleBasedAccessTest`: "master admin can edit only their own posts" is reversed.
- `StoreBlogPostRequestTest`: "authorizes authenticated users" is now per role.
- `UpdateBlogPostRequestTest`: the author and non-author are now admins.
- Create and Edit page tests expected `/dashboard`.

## Lessons recorded
Profile: `pest --mutate --everything` ignores `--class`.

## Left for the user
Logged in the roadmap. Two need a decision:
- **Where should master admins reach other authors' live posts?** They can edit them, but nothing links there.
- **Retitling a live post changes its URL** with no redirect.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
