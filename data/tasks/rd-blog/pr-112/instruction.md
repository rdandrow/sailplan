# Handle posts that aren't live yet: drafts and scheduled posts

A post is live when it is published and its publish time has come. Several places only
look at `is_published`, so scheduled posts are treated as live.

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

- Show the date in the user's local time, and send the picked time as a UTC timestamp like
  `2026-07-15T19:00:00.000Z`, using the form's `transform`. Edit saves that upload an image
  use `router.post` with form data and need the same conversion.
- On the edit page, a date that wasn't touched is sent back exactly as it was received. A
  cleared box sends `null`.
- A value that isn't a real date (such as `12026-01-15T15:00`) is sent as it is, so the
  server can reject it. Years before 1000 must work.
- Show the server's `published_at` error on both pages.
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
