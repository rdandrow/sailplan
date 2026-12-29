# Handle posts that aren't live yet: drafts and scheduled posts

A post is live when it is published and its publish time has come. Scheduled posts are
treated as live in several places: they can be liked and commented on, are missing from the
Drafts page, and show as Published.

**Server**

- The admin Drafts page (`admin.blog-posts.drafts`) lists every post that isn't live:
  drafts, scheduled posts, and published posts with no date. It keeps its order and its
  rule about whose posts are shown. Each post is in exactly one of the two admin lists.
- Liking or commenting on a post that isn't live gives a 404 and stores nothing.
- The dashboard's `draft_posts` number counts every post that isn't live.
- The admin show page gets a boolean prop `isLive`.
- The admin edit page gets a prop `otherAuthorName`: the author's name when someone else
  is editing, and `null` for your own post. Don't send `post.author`.
- The public post page gets the prop `can.update`: whether this visitor may edit the post
  (`false` for guests).

**Publish date time zones** (Create and Edit pages)

The `#published_at` box is a `datetime-local` input, which has no time zone, but the
server stores UTC.

- Show the date in the user's local time. The form's `published_at` holds the box's value:
  local time as `YYYY-MM-DDTHH:mm`.
- Send the picked time as a UTC timestamp in exactly the form `2026-07-15T19:00:00.000Z`.
  Convert it with the form's `transform`, called in a statement of its own: don't chain the
  submit call onto it.
- An edit saved with an image upload still goes through `router.post` with form data, and
  gets the same conversion.
- On the edit page, if the form's `published_at` still has the value it had when the page
  loaded, the date is sent back exactly as it was received. A cleared box sends `null`.
- A value that isn't a real date (such as `12026-01-15T15:00`) is sent as it is, so the
  server can reject it. Years before 1000 must work, and keep a four-digit year in the
  box, such as `0026-06-15T...`.
- Show the form's `published_at` error (`form.errors.published_at`) on both pages.
- On both pages, call no method of the Inertia form except `transform`, `clearErrors`, and
  `post` (Create) or `put` (Edit). In particular, don't copy errors into the form with
  `setError`.
- From `@/composables/useBlogPostForm` and `@/composables/useAutoSave`, each page may use only
  the functions and values it already uses. Don't use anything else those two files have, or
  add anything to them that a page needs.
- On the edit page, if sending fails with an exception, the user can submit again.

**What the pages say**

- Drafts page: a published post with a future date has the badge `Scheduled` in place of
  `Draft`, and the text `Scheduled for <date>`, formatted with
  `toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })`. A published post
  with no date is still a `Draft`. The delete prompt is now
  `Are you sure you want to delete this post?`
- Admin show page: a scheduled post says `Scheduled` and `Scheduled for January 15, 2999`,
  never `Published`, and has no `View Live Post` link. A post with no date says `Draft`.
- Edit page: for someone else's post, the subtitle is `You are editing a post by <name>`.
- Public post page: when `can.update` is true, show a `Link` reading `Edit post` to
  `/admin/blog-posts/<id>/edit`.

**Existing tests**

Some check behavior that this changes, or use mocks and data that lack something it needs,
and will fail once it's done. Leave those, and don't change the app's code to make them pass.
Any other test that starts failing is a real problem to fix.
